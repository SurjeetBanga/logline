import * as vscode from 'vscode';
import type { OverviewRequest, OverviewView } from '../../protocol/overview';
import { AgentsPanel, type OverviewState } from './agents-panel';
import { attentionRows, ROW_ACTIONS, runRows, type OverviewRow } from './overview-items';

/** What the views read and run, from the running window. */
export interface OverviewHost {
  view(): OverviewView;
  /** Hears that something the views show may have changed. */
  onChange(listener: () => void): { dispose(): void };
  run(request: OverviewRequest): Promise<unknown>;
  /** A view came into view. */
  opened?(): void;
  /** The Agents view's chips or sort changed. */
  filtered?(): void;
}

/** The least time between two updates of the views while logs arrive. */
export const OVERVIEW_REFRESH_MS = 1000;
/** How often a visible view reads again what changes without a notification, such as the receiver. */
export const OVERVIEW_POLL_MS = 5000;

/** The three views of the Logline container, top to bottom. */
export const OVERVIEW_VIEWS = {
  run: 'logline.run',
  attention: 'logline.attention',
  agents: 'logline.agents',
} as const;
/** The two views drawn as the editor's own trees; Agents is a page of its own. */
type Part = 'run' | 'attention';

/** Set while logs are shared, so the Agents view's title shows Stop sharing in place of Share. */
export const SHARING_CONTEXT = 'logline.sharing';
/** The command that runs what choosing a row runs. */
export const CHOOSE_COMMAND = 'logline.overview.choose';
const PARTS: Record<Part, (view: OverviewView) => OverviewRow[]> = {
  run: runRows,
  attention: attentionRows,
};

/** Its actions as the tokens `view/item/context` menus match, such as `a:stop a:rerun`. */
export function contextValue(row: OverviewRow): string | undefined {
  const names = ROW_ACTIONS.filter((name) => row.actions?.[name]);
  return names.length > 0 ? names.map((name) => `a:${name}`).join(' ') : undefined;
}

class RowsProvider implements vscode.TreeDataProvider<OverviewRow> {
  rows: OverviewRow[] = [];
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;

  constructor(private readonly now: () => number) {}

  /** Keep the newest rows, which tooltips read; redraw only when `redraw`, as what is shown changed. */
  set(rows: OverviewRow[], redraw = true): void {
    this.rows = rows;
    if (redraw) this.changed.fire();
  }

  getChildren(element?: OverviewRow): OverviewRow[] {
    return element ? [] : this.rows;
  }

  getTreeItem(row: OverviewRow): vscode.TreeItem {
    const item = new vscode.TreeItem(row.label, vscode.TreeItemCollapsibleState.None);
    item.id = row.id;
    if (row.description) item.description = row.description;
    if (row.icon)
      item.iconPath = new vscode.ThemeIcon(
        row.icon.id,
        row.icon.color ? new vscode.ThemeColor(row.icon.color) : undefined,
      );
    const context = contextValue(row);
    if (context) item.contextValue = context;
    if (row.request) item.command = { command: CHOOSE_COMMAND, title: row.label, arguments: [row] };
    return item;
  }

  // Tooltips are made as they are shown, from the newest row with that id, so ages and counts are read then.
  resolveTreeItem(item: vscode.TreeItem, row: OverviewRow): vscode.TreeItem {
    const tooltip = (this.rows.find((current) => current.id === row.id) ?? row).tooltip;
    if (tooltip) item.tooltip = new vscode.MarkdownString(tooltip(this.now()));
    return item;
  }

  dispose(): void {
    this.changed.dispose();
  }
}

/**
 * The Logline views in the side bar: Run and Needs attention as trees, and Agents as a page. What they show is
 * read again at most once a second and only while a view is on screen, and a view is redrawn only when it changed.
 */
export class OverviewTrees implements vscode.Disposable {
  private readonly providers: Record<Part, RowsProvider>;
  private readonly views: Record<Part, vscode.TreeView<OverviewRow>>;
  private readonly sent: Partial<Record<Part, string>> = {};
  private readonly subscriptions: vscode.Disposable[] = [];
  private last = Number.NEGATIVE_INFINITY;
  private timer?: ReturnType<typeof setTimeout>;
  private poll?: ReturnType<typeof setInterval>;
  private sharing?: boolean;
  private readonly agents?: AgentsPanel;
  private readonly now: () => number;

  constructor(
    private readonly host: OverviewHost,
    options: {
      /** Where the extension's media is: without it, as in tests, there is no Agents page. */
      extensionUri?: vscode.Uri;
      state?: OverviewState;
      now?: () => number;
    } = {},
  ) {
    const now = (this.now = options.now ?? (() => Date.now()));
    const make = (part: Part) => {
      const provider = new RowsProvider(now);
      const view = vscode.window.createTreeView(OVERVIEW_VIEWS[part], { treeDataProvider: provider });
      this.subscriptions.push(
        provider,
        view,
        view.onDidChangeVisibility(() => this.shown()),
      );
      return { provider, view };
    };
    const run = make('run');
    const attention = make('attention');
    this.providers = { run: run.provider, attention: attention.provider };
    this.views = { run: run.view, attention: attention.view };
    if (options.extensionUri) {
      this.agents = new AgentsPanel(
        options.extensionUri,
        (request) => this.run(request),
        () => this.shown(),
        options.state,
        now,
        () => host.filtered?.(),
      );
      this.subscriptions.push(vscode.window.registerWebviewViewProvider(OVERVIEW_VIEWS.agents, this.agents));
    }
    const changes = host.onChange(() => this.schedule());
    this.subscriptions.push(
      { dispose: () => changes.dispose() },
      vscode.commands.registerCommand(CHOOSE_COMMAND, (row?: OverviewRow) => this.run(row?.request)),
      ...ROW_ACTIONS.map((name) =>
        vscode.commands.registerCommand(`logline.overview.${name}`, (row?: OverviewRow) =>
          this.run(
            row?.actions?.[name] ?? (name === 'share' || name === 'stopSharing' ? sharingRequest(name) : undefined),
          ),
        ),
      ),
      // The title buttons of Run and Needs attention.
      vscode.commands.registerCommand('logline.overview.run', () =>
        this.run({ type: 'command', command: 'pickRunnable' }),
      ),
      vscode.commands.registerCommand('logline.overview.showErrors', () =>
        this.run({ type: 'command', command: 'showErrors' }),
      ),
    );
    this.shown();
  }

  /** Whether any of the views is on screen. */
  get visible(): boolean {
    return Object.values(this.views).some((view) => view.visible) || (this.agents?.visible ?? false);
  }

  dispose(): void {
    this.stop();
    for (const subscription of this.subscriptions) subscription.dispose();
  }

  private run(request: OverviewRequest | undefined): Promise<void> {
    if (!request) return Promise.resolve();
    return this.host
      .run(request)
      .then(() => this.schedule())
      .catch((error: unknown) => {
        void vscode.window.showErrorMessage(`Logline: ${error instanceof Error ? error.message : String(error)}`);
      });
  }

  private shown(): void {
    this.stop();
    if (!this.visible) return;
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
    if (!this.visible || this.timer) return;
    const wait = Math.max(0, this.last + OVERVIEW_REFRESH_MS - this.now());
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.refresh();
    }, wait);
    this.timer.unref?.();
  }

  private refresh(): void {
    if (!this.visible) return;
    this.last = this.now();
    const view = this.host.view();
    for (const part of Object.keys(PARTS) as Part[]) {
      const rows = PARTS[part](view);
      // Tooltips are functions, so the rows are compared by what they show and run.
      const text = JSON.stringify(rows);
      this.providers[part].set(rows, text !== this.sent[part]);
      this.sent[part] = text;
    }
    this.agents?.update(view.ai);
    if (this.sharing !== view.ai.sharing.active) {
      this.sharing = view.ai.sharing.active;
      void vscode.commands.executeCommand('setContext', SHARING_CONTEXT, this.sharing);
    }
  }
}

/** Share and Stop sharing in the Agents view's title, which pass no row. */
function sharingRequest(name: 'share' | 'stopSharing'): OverviewRequest {
  return { type: 'command', command: name === 'share' ? 'shareWithAgent' : 'stopSharing' };
}
