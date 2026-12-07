import * as vscode from 'vscode';
import type { LogsController } from './logs-controller';
import type { LogsSurfaces, SurfaceId } from './logs-surfaces';
import { webviewHtml } from './webview-html';

/** A webview that shows the Logs: a view in the panel or side bar, or an editor tab. */
export interface LogsWebview {
  readonly webview: vscode.Webview;
  readonly visible: boolean;
  onDidChangeVisibility(listener: () => void): vscode.Disposable;
  onDidDispose(listener: () => void): vscode.Disposable | void;
  reveal(): void;
}

/** Fill a webview with the Logs and connect it to the controller, until it is disposed. */
export function attachLogs(
  host: LogsWebview,
  extensionUri: vscode.Uri,
  controller: LogsController,
  surfaces?: LogsSurfaces,
  id: SurfaceId = 'panel',
): void {
  const { webview } = host;
  const subscription = controller.notifications.subscribe((message) => {
    void webview.postMessage(message);
  });
  const surface = surfaces?.add({
    id,
    get visible() {
      return host.visible;
    },
    reveal: () => host.reveal(),
  });
  const media = vscode.Uri.joinPath(extensionUri, 'media');
  webview.options = { enableScripts: true, localResourceRoots: [media] };
  // How long the panel takes to show its first logs, from opening.
  let opened: number | undefined = performance.now();
  const messages = webview.onDidReceiveMessage((message) => {
    void controller
      .handleMessage(
        (reply) => {
          if (opened !== undefined && (reply as { type?: string }).type === 'snapshot') {
            controller.usage?.record('perf', { op: 'first_render', ms: performance.now() - opened });
            opened = undefined;
          }
          void webview.postMessage(reply);
        },
        message,
        id,
      )
      .catch((error) => {
        controller.usage?.record('error', { area: 'panel', code: 'message_failed' });
        void vscode.window.showErrorMessage(`Logline: ${String(error)}`);
      });
  });
  const shown = () => {
    if (!host.visible) return;
    surfaces?.shown(id);
    controller.usage?.panelOpened();
  };
  shown();
  const visibility = host.onDidChangeVisibility(shown);
  host.onDidDispose(() => {
    subscription.dispose();
    messages.dispose();
    visibility.dispose();
    surface?.dispose();
  });
  webview.html = webviewHtml(
    webview,
    media,
    { html: 'viewer.html', style: 'viewer.css', script: 'viewer.js' },
    {
      GUIDE_UNREAD: String(controller.guideStatus().unread),
      FIRST_RUN: String(controller.firstRun()),
    },
  );
  void webview.postMessage({ type: 'guideStatus', ...controller.guideStatus() });
  // Hiding or disposing the view does not stop the server or retain a UI queue.
}

/** A Logs view: in the panel, or in the secondary side bar. */
export class LogsProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  /** Whether this Logs view is on screen. */
  get visible(): boolean {
    return this.view?.visible ?? false;
  }
  constructor(
    private readonly context: Pick<vscode.ExtensionContext, 'extensionUri'>,
    private readonly controller: LogsController,
    private readonly surfaces?: LogsSurfaces,
    private readonly id: SurfaceId = 'panel',
  ) {}
  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.onDidDispose(() => {
      if (this.view === view) this.view = undefined;
    });
    attachLogs(
      {
        webview: view.webview,
        get visible() {
          return view.visible;
        },
        onDidChangeVisibility: (listener) => view.onDidChangeVisibility(listener),
        onDidDispose: (listener) => view.onDidDispose(listener),
        reveal: () => view.show(false),
      },
      this.context.extensionUri,
      this.controller,
      this.surfaces,
      this.id,
    );
  }
}

export const LOGS_EDITOR = 'logline.logsEditor';

/** The Logs in an editor tab: one at a time, restored when the window reloads. */
export class LogsEditor implements vscode.WebviewPanelSerializer {
  private panel?: vscode.WebviewPanel;
  constructor(
    private readonly context: Pick<vscode.ExtensionContext, 'extensionUri'>,
    private readonly controller: LogsController,
    private readonly surfaces?: LogsSurfaces,
  ) {}

  open(): void {
    if (this.panel) return this.panel.reveal();
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    this.attach(
      vscode.window.createWebviewPanel(LOGS_EDITOR, 'Logs', vscode.ViewColumn.Active, {
        enableScripts: true,
        localResourceRoots: [media],
      }),
    );
  }

  deserializeWebviewPanel(panel: vscode.WebviewPanel): Thenable<void> {
    // A second tab restored at once is closed: requests go to one editor tab.
    if (this.panel) panel.dispose();
    else this.attach(panel);
    return Promise.resolve();
  }

  private attach(panel: vscode.WebviewPanel): void {
    this.panel = panel;
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'logs.svg');
    panel.onDidDispose(() => {
      if (this.panel === panel) this.panel = undefined;
    });
    attachLogs(
      {
        webview: panel.webview,
        get visible() {
          return panel.visible;
        },
        onDidChangeVisibility: (listener) => panel.onDidChangeViewState(listener),
        onDidDispose: (listener) => panel.onDidDispose(listener),
        reveal: () => panel.reveal(),
      },
      this.context.extensionUri,
      this.controller,
      this.surfaces,
      'editor',
    );
  }
}
