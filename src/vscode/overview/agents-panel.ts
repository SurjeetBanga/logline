import * as vscode from 'vscode';
import { agentSummary, readFilter, type AgentFilter } from '../../core/agents/agent-panel';
import { agentsRequest, type AgentsMessage } from '../../protocol/agents';
import type { OverviewAi, OverviewRequest } from '../../protocol/overview';
import { webviewHtml } from '../webview-html';

/** Where the Agents view's filter is kept, for each workspace. */
export const AGENT_FILTER_KEY = 'logline.agentsFilter.v1';

/** Where the views keep what they remember, such as the workspace's state. */
export interface OverviewState {
  get(key: string): unknown;
  update(key: string, value: unknown): Thenable<void>;
}

/**
 * The Agents view: a page of its own, for a search that spans the view, chips, and real token bars. It is sent
 * the sessions only while on screen and only when they changed; the chips, sort, and usage period come back to be
 * kept for the workspace, and the header says what it shows even while folded.
 */
export class AgentsPanel implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private sent?: string;
  private ai?: OverviewAi;
  private filter: AgentFilter;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly run: (request: OverviewRequest) => Promise<void>,
    /** The panel came into view, or went out of it. */
    private readonly visibilityChanged: () => void,
    private readonly state?: OverviewState,
    private readonly now: () => number = () => Date.now(),
    /** The chips or the sort were changed on the page. */
    private readonly filtered: () => void = () => undefined,
  ) {
    this.filter = readFilter(state?.get(AGENT_FILTER_KEY));
  }

  get visible(): boolean {
    return this.view?.visible ?? false;
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.sent = undefined;
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    const messages = view.webview.onDidReceiveMessage((message: unknown) => this.received(message));
    const visibility = view.onDidChangeVisibility(() => this.visibilityChanged());
    view.onDidDispose(() => {
      if (this.view === view) this.view = undefined;
      messages.dispose();
      visibility.dispose();
      this.visibilityChanged();
    });
    view.webview.html = webviewHtml(view.webview, media, {
      html: 'agents.html',
      style: 'agents.css',
      script: 'agents.js',
    });
    this.describe();
    this.visibilityChanged();
  }

  /** The sessions, sharing, and usage now; sent when they changed. */
  update(ai: OverviewAi): void {
    this.ai = ai;
    this.describe();
    this.send();
  }

  private received(message: unknown): void {
    const request = agentsRequest(message);
    if (!request) return;
    if (request.type === 'ready') {
      // A page that loaded again, as a hidden view does when shown, has nothing on it yet.
      this.sent = undefined;
      this.send();
    } else if (request.type === 'filter') {
      const { period } = this.filter;
      this.filter = request.filter;
      // Another period filters nothing.
      if (this.filter.period === period) this.filtered();
      void Promise.resolve(this.state?.update(AGENT_FILTER_KEY, this.filter)).catch(() => undefined);
      this.describe();
      // The page drew the change already.
      this.sent = this.text();
    } else void this.run(request);
  }

  private text(): string {
    return JSON.stringify({ ai: this.ai, filter: this.filter });
  }

  private send(): void {
    if (!this.view?.visible || !this.ai) return;
    const text = this.text();
    if (text === this.sent) return;
    this.sent = text;
    const message: AgentsMessage = { type: 'agents', ai: this.ai, filter: this.filter };
    void this.view.webview.postMessage(message);
  }

  private describe(): void {
    if (this.view && this.ai) this.view.description = agentSummary(this.ai, this.filter, this.now());
  }
}
