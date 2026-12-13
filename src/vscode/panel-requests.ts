import * as vscode from 'vscode';
import type { FeedbackOpen } from '../core/feedback';
import type { AboutInfo, CompareRequest, CompareView } from '../protocol/messages';
import type { FormOpen } from './connections/connection-session';
import type { LogsSurfaces, SurfaceId } from './logs-surfaces';
import { feedbackSendable } from './onboarding/feedback';
import type { ViewNotifications } from './onboarding/view-notifications';
import type { Usage } from './usage';

/** What the requests read from the window when they are made: usage is attached after it starts. */
export interface PanelRequestHost {
  readonly notifications: ViewNotifications;
  readonly usage?: Usage;
  /** The open Logs views; without them, requests go to the panel's. */
  readonly surfaces?: Pick<LogsSurfaces, 'target' | 'show'>;
}

/** What the next snapshot carries to the Logs panel, each once. */
export interface PanelRequest {
  applyQuery?: string;
  applyName?: string;
  openView?: 'analysis';
  applySearch?: string;
  openTrace?: string;
  applySource?: string;
  applyRun?: string;
  openCompare?: CompareRequest;
  reveal?: { target: string; fallback?: string };
  startTour: boolean;
  openConnectionForm?: FormOpen;
  openFeedback?: FeedbackOpen;
  openAbout?: AboutInfo;
  openShare?: boolean;
  /** The Logs view the request is for: another one's snapshot leaves it waiting. */
  target?: SurfaceId;
}

/**
 * Asks made of the Logs panel from the editor, such as a search to apply, a trace to open, or the tour to start.
 * Each focuses the panel and is delivered with the next snapshot, so a panel that is still loading applies it too.
 */
export class PanelRequests {
  private pending: PanelRequest = { startTour: false };
  /** What About Logline last showed. */
  private aboutShown?: AboutInfo;

  constructor(private readonly host: PanelRequestHost) {}

  /** What the next snapshot of a Logs view carries, and nothing for the one after. */
  take(surface?: SurfaceId): PanelRequest {
    if (surface && this.pending.target && this.pending.target !== surface) return { startTour: false };
    const pending = this.pending;
    this.pending = { startTour: false };
    return pending;
  }
  /** What About Logline last showed. */
  about(): AboutInfo | undefined {
    return this.aboutShown;
  }
  /** Filter the Logs panel from the editor, and open one of its views on the result, such as Analyze; `name` names it. */
  showQuery(query: string, view?: 'analysis', name?: string): Promise<void> {
    this.pending.applyQuery = query;
    this.pending.applyName = name;
    if (view) this.pending.openView = view;
    return this.focus();
  }
  /** Restore a saved search, its source and levels included, in the Logs panel. */
  applySearch(id: string): Promise<void> {
    this.pending.applySearch = id;
    return this.focus();
  }
  /** A local run of the compared source finished: say what it means for the production errors. */
  async comparisonFinished(view: CompareView): Promise<void> {
    this.host.usage?.record('compare_production', { ok: true });
    const choice = await vscode.window.showInformationMessage(
      `${view.local.label} finished: ${view.summary}`,
      'Show Comparison',
    );
    if (choice !== 'Show Comparison') return;
    this.pending.openCompare = {
      baselineServerId: view.baseline.serverId,
      ...(view.baseline.sessionId ? { baselineSessionId: view.baseline.sessionId } : {}),
      localServerId: view.local.serverId,
    };
    await this.focus();
  }
  /** Select a source, and optionally one of its runs and a search, in the Logs panel. */
  showSource(sourceId: string, runId?: string, query?: string, name?: string): Promise<void> {
    this.pending.applySource = sourceId;
    this.pending.applyRun = runId;
    if (query !== undefined) Object.assign(this.pending, { applyQuery: query, applyName: name });
    return this.focus();
  }
  /** Show the Connection form as a tab of the Logs panel. */
  async showConnectionForm(open: FormOpen, focus: boolean): Promise<void> {
    this.pending.openConnectionForm = open;
    if (focus) return this.focus();
    this.host.notifications.send({ type: 'update' });
  }
  /** Point at a control in the Logs panel for the guide's Show me. */
  reveal(target: string, fallback?: string): Promise<void> {
    this.pending.reveal = { target, ...(fallback ? { fallback } : {}) };
    return this.focus();
  }
  /** Start the panel tour from the Command Palette or the guide. */
  startTour(): Promise<void> {
    this.host.usage?.record('tour', { step: 'started' });
    this.pending.startTour = true;
    return this.focus();
  }
  /** Open Suggest a feature or Vote on what's next in the Logs panel. */
  openFeedback(mode: FeedbackOpen['mode']): Promise<void> {
    this.pending.openFeedback = { mode, sendable: feedbackSendable(this.host.usage) };
    return this.focus();
  }
  /** Open the About dialog in the Logs panel. */
  openAbout(info: AboutInfo): Promise<void> {
    this.pending.openAbout = this.aboutShown = info;
    return this.focus();
  }
  /** Open the Share panel in the Logs panel, where sharing with agents is chosen. */
  openShare(): Promise<void> {
    this.pending.openShare = true;
    return this.focus();
  }
  /** Open a trace in the Logs panel. */
  showTrace(traceId: string): Promise<void> {
    this.pending.openTrace = traceId;
    return this.focus();
  }
  private async focus(): Promise<void> {
    const { surfaces } = this.host;
    if (surfaces) {
      // Named before the view is shown, so a view that loads meanwhile cannot take it.
      const target = (this.pending.target = surfaces.target());
      await surfaces.show(target);
    } else await vscode.commands.executeCommand('logline.logs.focus');
    this.host.notifications.send({ type: 'update' });
  }
}
