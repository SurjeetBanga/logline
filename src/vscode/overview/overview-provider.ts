import * as vscode from 'vscode';
import {
  FIX_ACTIONS,
  OVERVIEW_COMMANDS,
  type FixAction,
  type OverviewCommand,
  type OverviewRequest,
  type OverviewView,
} from '../../protocol/overview';
import { webviewHtml } from '../webview-html';

/** What the overview reads and runs, from the running window. */
export interface OverviewHost {
  view(): OverviewView;
  /** Hears that something the overview shows may have changed. */
  onChange(listener: () => void): { dispose(): void };
  run(request: OverviewRequest): Promise<unknown>;
  /** The overview came into view. */
  opened?(): void;
}

/** The least time between two updates of the overview while logs arrive. */
export const OVERVIEW_REFRESH_MS = 1000;
/** How often a visible overview reads again what changes without a notification, such as the receiver. */
export const OVERVIEW_POLL_MS = 5000;

const ID_MAX = 1024;
const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= ID_MAX;

/** A request the overview posted, or nothing when it is not one. */
export function overviewRequest(message: unknown): OverviewRequest | undefined {
  if (!message || typeof message !== 'object') return undefined;
  const request = message as Record<string, unknown>;
  switch (request.type) {
    case 'ready':
      return { type: 'ready' };
    case 'command':
      return OVERVIEW_COMMANDS.includes(request.command as OverviewCommand)
        ? { type: 'command', command: request.command as OverviewCommand }
        : undefined;
    case 'showSource':
    case 'stopSource':
    case 'showSession':
    case 'runRunnable':
    case 'rerun':
    case 'openUrl':
      return id(request.id) ? { type: request.type, id: request.id } : undefined;
    case 'showError':
    case 'investigateError':
      return id(request.key) ? { type: request.type, key: request.key } : undefined;
    case 'fix':
      return id(request.id) && FIX_ACTIONS.includes(request.action as FixAction)
        ? { type: 'fix', id: request.id, action: request.action as FixAction }
        : undefined;
    case 'showRequest':
      return id(request.operation)
        ? { type: 'showRequest', operation: request.operation, ...(request.trace === true ? { trace: true } : {}) }
        : undefined;
    case 'runStatus':
      return id(request.area) ? { type: 'runStatus', area: request.area } : undefined;
    default:
      return undefined;
  }
}

/**
 * The Logline overview in the side bar: what is captured, from where, AI usage and agent sessions, and agent sharing.
 * It is sent whole, at most once a second and only while it is on screen, and not at all when nothing changed.
 */
export class OverviewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view?: vscode.WebviewView;
  private sent?: string;
  private last = Number.NEGATIVE_INFINITY;
  private timer?: ReturnType<typeof setTimeout>;
  private poll?: ReturnType<typeof setInterval>;

  constructor(
    private readonly context: Pick<vscode.ExtensionContext, 'extensionUri'>,
    private readonly host: OverviewHost,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Whether the overview is on screen. */
  get visible(): boolean {
    return this.view?.visible ?? false;
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.sent = undefined;
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    const changes = this.host.onChange(() => this.schedule());
    const messages = view.webview.onDidReceiveMessage((message: unknown) => {
      const request = overviewRequest(message);
      if (!request) return;
      if (request.type === 'ready') {
        // A page that loaded again, as a hidden view does when shown, has nothing on it yet.
        this.sent = undefined;
        this.refresh();
        return;
      }
      void this.host
        .run(request)
        .then(() => this.schedule())
        .catch((error: unknown) => {
          void vscode.window.showErrorMessage(`Logline: ${error instanceof Error ? error.message : String(error)}`);
        });
    });
    const visibility = view.onDidChangeVisibility(() => this.shown());
    view.onDidDispose(() => {
      if (this.view === view) {
        this.view = undefined;
        this.stop();
      }
      changes.dispose();
      messages.dispose();
      visibility.dispose();
    });
    view.webview.html = webviewHtml(view.webview, media, {
      html: 'overview.html',
      style: 'overview.css',
      script: 'overview.js',
    });
    this.shown();
  }

  dispose(): void {
    this.stop();
  }

  private shown(): void {
    this.stop();
    if (!this.view?.visible) return;
    this.host.opened?.();
    this.refresh();
    this.poll = setInterval(() => this.refresh(), OVERVIEW_POLL_MS);
    this.poll.unref?.();
  }

  private stop(): void {
    clearInterval(this.poll);
    clearTimeout(this.timer);
    this.poll = this.timer = undefined;
  }

  private schedule(): void {
    if (!this.view?.visible || this.timer) return;
    const wait = Math.max(0, this.last + OVERVIEW_REFRESH_MS - this.now());
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.refresh();
    }, wait);
    this.timer.unref?.();
  }

  private refresh(): void {
    const view = this.view;
    if (!view?.visible) return;
    this.last = this.now();
    const message = this.host.view();
    const text = JSON.stringify(message);
    if (text === this.sent) return;
    this.sent = text;
    void view.webview.postMessage(message);
  }
}
