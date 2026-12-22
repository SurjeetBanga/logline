import * as vscode from 'vscode';
import { APP_ERRORS_QUERY, fromAgentSession } from '../../core/agents/agent-session';
import type { LogStore } from '../../core/log-store';
import { fromSharedSession } from '../../core/shared-session';
import type { LogEvent } from '../../core/types';

/** How often the counts are read: the capture path is never touched. */
export const STATUS_POLL_MS = 2000;

/** The most alerts the hover names. */
const ALERTS_NAMED = 5;

const SHOW_COMMAND = 'logline.showCaptured';
/** The query that shows what the count counts: errors, not those of agent sessions, which the count leaves out too. */
export const ERRORS_QUERY = APP_ERRORS_QUERY;

export interface CaptureStatusSources {
  store: Pick<LogStore, 'eventsAfter' | 'stats' | 'sharedRetained'>;
  /** Changes when retained logs are cleared. */
  generation(): number;
  /** Whether `logline.statusBar.enabled` is on. */
  enabled(): boolean;
  /** Filter the Logs panel and bring it into view. */
  showQuery(query: string): Promise<void>;
  /** New logs that match watched saved searches. */
  watched?(): number;
  /** The alerts that fire. */
  alerts?(): readonly { name: string; text: string }[];
  entered?: () => void;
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

/** The alerts that fire, a line each, and where to open them. */
function alertsHover(alerts: readonly { name: string; text: string }[]): string {
  if (!alerts.length) return '';
  const more = alerts.length - ALERTS_NAMED;
  return [
    '',
    'Alerts, listed in Needs attention in the Logline side bar:',
    ...alerts.slice(0, ALERTS_NAMED).map(({ name, text }) => `${name}: ${text}`),
    ...(more > 0 ? [`and ${more} more`] : []),
  ].join('\n');
}

/**
 * Says, outside the Logs panel, that Logline has captured something: a status bar item with how many logs
 * and errors. It never interrupts with a notification: errors are counted, not announced.
 */
export class CaptureStatus implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly timer: ReturnType<typeof setInterval>;
  private generation?: number;
  private watermark = 0;
  /** Ids of the retained errors, oldest first, so the count follows retention. */
  private errorIds: number[] = [];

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
    }
    for (const event of store.eventsAfter(this.watermark)) {
      this.watermark = event.id;
      // An agent's failed tool call is the agent's, not an error of the app's, and a shared session's is a teammate's.
      if (isError(event) && !fromAgentSession(event) && !fromSharedSession(event)) this.errorIds.push(event.id);
    }
    // A recount of an emptied store must not forget how far the ids went.
    this.watermark = Math.max(this.watermark, seen);
    // The oldest events leave first, and their errors with them.
    const oldest = store.eventsAfter(0).next().value?.id ?? Infinity;
    if (this.errorIds.length && this.errorIds[0] < oldest) {
      let gone = 1;
      while (gone < this.errorIds.length && this.errorIds[gone] < oldest) gone++;
      this.errorIds = this.errorIds.slice(gone);
    }
    this.render(store.stats().retained - store.sharedRetained);
  }

  private render(retained: number): void {
    if (!this.item) return;
    if (!retained || !this.sources.enabled()) {
      this.item.hide();
      return;
    }
    const errors = this.errorIds.length;
    const watched = this.sources.watched?.() ?? 0;
    const alerts = this.sources.alerts?.() ?? [];
    this.item.text =
      statusText(retained, errors) +
      (alerts.length ? ` · $(bell) ${alerts.length}` : '') +
      (watched ? ` · $(eye) ${watched}` : '');
    this.item.tooltip =
      (errors
        ? 'Logline captured errors. Click to see them in the Logs panel.'
        : 'Logline is capturing logs. Click to search them in the Logs panel.') +
      alertsHover(alerts) +
      (watched ? `\n${watched} new log${watched === 1 ? '' : 's'} match your watched searches.` : '');
    this.item.show();
  }

  dispose(): void {
    clearInterval(this.timer);
    this.item?.dispose();
    for (const disposable of this.disposables) disposable.dispose();
  }
}
