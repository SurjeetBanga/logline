import * as vscode from 'vscode';
import { APP_ERRORS_QUERY, fromAgentSession } from '../../core/agents/agent-session';
import { normalizeMessage } from '../../core/log-analysis';
import type { LogStore } from '../../core/log-store';
import type { LogEvent } from '../../core/types';
import type { NudgeStep } from '../../core/usage-events';

/** Set by Don't Show Again on the errors notification. */
export const ERROR_NUDGE_OFF_KEY = 'logline.errorNudge.off';
/** How often the counts are read: the capture path is never touched. */
export const STATUS_POLL_MS = 2000;
/** The least time between two errors notifications, however many runs fail. */
export const ERROR_NUDGE_GAP_MS = 10 * 60 * 1000;

/** The most error groups remembered as seen in a window. */
const SEEN_GROUPS_MAX = 2000;
/** Closing the notification unanswered this many times silences it for the window. */
const DISMISSALS_MAX = 2;

const SHOW_COMMAND = 'logline.showCaptured';
const ASK_AGENT = 'Ask Agent';
/** The query that shows what the count counts: errors, not those of agent sessions, which the count leaves out too. */
export const ERRORS_QUERY = APP_ERRORS_QUERY;

export interface CaptureStatusSources {
  store: Pick<LogStore, 'eventsAfter' | 'stats'>;
  /** Changes when retained logs are cleared. */
  generation(): number;
  /** Whether the Logs panel is on screen: nothing is said about logs someone is looking at. */
  panelVisible(): boolean;
  /** Whether `logline.statusBar.enabled` is on. */
  enabled(): boolean;
  /** Filter the Logs panel and bring it into view. */
  showQuery(query: string): Promise<void>;
  /** New logs that match watched saved searches. */
  watched?(): number;
  memento: Pick<vscode.Memento, 'get' | 'update'>;
  entered?: () => void;
  nudged?: (step: NudgeStep) => void;
  /** Whether an agent is connected to Logline, so the errors can be handed to it. */
  agentReady?(): boolean;
  /** Hand the errors to an agent, sharing them first when nothing is shared. */
  askAgent?(): Promise<unknown>;
  now?: () => number;
}

export function isError(event: Pick<LogEvent, 'level'>): boolean {
  const level = String(event.level).toLowerCase();
  return level === 'error' || level === 'fatal';
}

/** `128 logs · 3 errors`, with large counts shortened. */
export function statusText(logs: number, errors: number): string {
  const short = (n: number) =>
    n < 1000 ? String(n) : n < 1_000_000 ? `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k` : `${(n / 1e6).toFixed(1)}M`;
  return `$(logline-mark) ${short(logs)} log${logs === 1 ? '' : 's'}${errors ? ` · ${short(errors)} error${errors === 1 ? '' : 's'}` : ''}`;
}

/**
 * Says, outside the Logs panel, that Logline has captured something: a status
 * bar item with how many logs and errors, and a notification the first time a
 * run logs an error not seen before in the window, while the panel is hidden.
 */
export class CaptureStatus implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly timer: ReturnType<typeof setInterval>;
  private generation?: number;
  private watermark = 0;
  /** Ids of the retained errors, oldest first, so the count follows retention. */
  private errorIds: number[] = [];
  /** Errors per run. A run is announced, or passed over, when its first errors arrive, and never later. */
  private readonly runs = new Map<string, { errors: number; label: string }>();
  /**
   * Runs whose errors were announced or passed over, with the id of the newest log seen from each:
   * a run stays here for as long as any of its logs are retained.
   */
  private readonly announced = new Map<string, number>();
  private lastNudge?: number;
  /** Error groups already seen in this window: a run that only repeats them is not announced. */
  private readonly seenGroups = new Set<string>();
  private dismissals = 0;

  /** Retained errors, as of the last poll. */
  get errors(): number {
    return this.errorIds.length;
  }

  /** Ids of the retained errors, oldest first, as of the last poll. */
  errorIdList(): readonly number[] {
    return this.errorIds;
  }

  constructor(private readonly sources: CaptureStatusSources) {
    this.item = vscode.window.createStatusBarItem?.('logline.captured', vscode.StatusBarAlignment.Left, 49);
    if (this.item) {
      this.item.name = 'Logline captured logs';
      this.item.command = SHOW_COMMAND;
    }
    this.disposables.push(vscode.commands.registerCommand(SHOW_COMMAND, () => this.show()));
    this.timer = setInterval(() => this.refresh(), STATUS_POLL_MS);
    this.timer.unref?.();
  }

  /** Open the Logs panel from the status bar, on the errors when there are some. */
  async show(): Promise<void> {
    this.sources.entered?.();
    if (this.errorIds.length) await this.sources.showQuery(ERRORS_QUERY);
    else await vscode.commands.executeCommand('logline.showLogs');
  }

  /** Count what arrived since the last look, and say so. */
  refresh(): void {
    const { store } = this.sources;
    const generation = this.sources.generation();
    // Event ids only grow, so what was counted before a recount is told from what arrived since.
    let seen = 0;
    const recount = generation !== this.generation;
    if (recount) {
      this.generation = generation;
      seen = this.watermark;
      this.watermark = 0;
      this.errorIds = [];
      this.runs.clear();
      // A run with nothing left of what was seen, as after a clear, is news again if it fails again.
      this.forget(store);
    }
    const fresh: string[] = [];
    const novel = new Set<string>();
    for (const event of store.eventsAfter(this.watermark)) {
      this.watermark = event.id;
      const id = event.sessionId ?? event.serverId;
      if (id && this.announced.has(id)) this.announced.set(id, event.id);
      // An agent's failed tool call is the agent's, not an error of the app's.
      if (!isError(event) || fromAgentSession(event)) continue;
      this.errorIds.push(event.id);
      if (!id) continue;
      let run = this.runs.get(id);
      if (!run) this.runs.set(id, (run = { errors: 0, label: event.server ?? '' }));
      // A run is news once, even when retention has since dropped the errors it was announced for.
      if (!this.announced.has(id)) {
        this.announced.set(id, event.id);
        fresh.push(id);
      }
      run.errors++;
      if (this.isNewGroup(event)) novel.add(id);
    }
    // A recount of an emptied store must not forget how far the ids went.
    this.watermark = Math.max(this.watermark, seen);
    // The oldest events leave first, and their errors with them.
    const oldest = this.forget(store);
    if (this.errorIds.length && this.errorIds[0] < oldest) {
      let gone = 1;
      while (gone < this.errorIds.length && this.errorIds[gone] < oldest) gone++;
      this.errorIds = this.errorIds.slice(gone);
    }
    this.render(store.stats().retained);
    // A run whose errors were all seen before still counts above, and is passed over for good.
    const news = fresh.filter((id) => novel.has(id));
    if (news.length) void this.nudge(news);
  }

  /**
   * Whether an error's group is new to this window, remembering it. Groups are keyed by the normalized first
   * line of the message, as `groupErrors` keys plain errors; it also groups by stack location when there is a
   * stack, which is left out here so the check stays cheap.
   */
  private isNewGroup(event: LogEvent): boolean {
    const message = String(event.message ?? event.raw ?? '');
    const newline = message.indexOf('\n');
    const key = normalizeMessage(newline < 0 ? message : message.slice(0, newline));
    if (this.seenGroups.has(key)) return false;
    // Past the bound a new message is still news, but is not remembered.
    if (this.seenGroups.size < SEEN_GROUPS_MAX) this.seenGroups.add(key);
    return true;
  }

  /** Drop the announced runs that retention, or a clear, left nothing of; returns the oldest retained id. */
  private forget(store: CaptureStatusSources['store']): number {
    const oldest = store.eventsAfter(0).next().value?.id ?? Infinity;
    for (const [id, newest] of this.announced) if (newest < oldest) this.announced.delete(id);
    return oldest;
  }

  private render(retained: number): void {
    if (!this.item) return;
    if (!retained || !this.sources.enabled()) {
      this.item.hide();
      return;
    }
    const errors = this.errorIds.length;
    const watched = this.sources.watched?.() ?? 0;
    this.item.text = statusText(retained, errors) + (watched ? ` · $(eye) ${watched}` : '');
    this.item.tooltip =
      (errors
        ? 'Logline captured errors. Click to see them in the Logs panel.'
        : 'Logline is capturing logs. Click to search them in the Logs panel.') +
      (watched ? `\n${watched} new log${watched === 1 ? '' : 's'} match your watched searches.` : '');
    this.item.show();
  }

  /** Tell someone who is not looking that a run logged errors: once per run, and not often. */
  private async nudge(fresh: string[]): Promise<void> {
    const { memento, nudged } = this.sources;
    const now = (this.sources.now ?? Date.now)();
    const runs = fresh.map((id) => this.runs.get(id)!);
    if (
      this.sources.panelVisible() ||
      memento.get<boolean>(ERROR_NUDGE_OFF_KEY) ||
      this.dismissals >= DISMISSALS_MAX ||
      (this.lastNudge !== undefined && now - this.lastNudge < ERROR_NUDGE_GAP_MS)
    )
      return;
    this.lastNudge = now;
    const count = runs.reduce((sum, run) => sum + run.errors, 0);
    const from = runs.length === 1 && runs[0].label ? ` from ${runs[0].label}` : '';
    // An agent set up to read the logs rarely gets asked to: the errors are the moment to offer it.
    const ask = this.sources.askAgent && this.sources.agentReady?.() ? ASK_AGENT : undefined;
    nudged?.('shown');
    const answer = await vscode.window.showInformationMessage(
      `Logline caught ${count} error${count === 1 ? '' : 's'}${from}.${ask ? ' Your agent can read them and find the cause.' : ''}`,
      ...(ask ? [ask] : []),
      'Show Errors',
      "Don't Show Again",
    );
    if (answer === ASK_AGENT) {
      nudged?.('accepted');
      await this.sources.askAgent?.();
    } else if (answer === 'Show Errors') {
      nudged?.('accepted');
      await this.sources.showQuery(ERRORS_QUERY);
    } else if (answer === "Don't Show Again") {
      nudged?.('never');
      await Promise.resolve(memento.update(ERROR_NUDGE_OFF_KEY, true)).catch(() => undefined);
    } else {
      this.dismissals++;
      nudged?.('dismissed');
    }
  }

  dispose(): void {
    clearInterval(this.timer);
    this.item?.dispose();
    for (const disposable of this.disposables) disposable.dispose();
  }
}
