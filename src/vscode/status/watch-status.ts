import * as vscode from 'vscode';
import type { LogStore } from '../../core/log-store';
import { parseSearch, rowFilter } from '../../core/store/search-plan';
import type { LogEvent } from '../../core/types';
import type { NudgeStep } from '../../core/usage-events';
import type { SavedSearch } from '../../storage/saved-searches';
import { STATUS_POLL_MS } from './capture-status';

/** The least time between two notifications for the same watched search. */
export const WATCH_NUDGE_GAP_MS = 10 * 60 * 1000;
/** Closing a watch notification unanswered this many times silences them all for the window. */
const DISMISSALS_MAX = 2;

export interface WatchSources {
  store: Pick<LogStore, 'eventsAfter' | 'changeScope'>;
  /** Changes when retained logs are cleared. */
  generation(): number;
  /** The saved searches, the watched ones among them. */
  searches(): readonly SavedSearch[];
  /** Whether the Logs panel is on screen: nothing is announced about logs someone is looking at. */
  panelVisible(): boolean;
  /** Restore a saved search in the Logs panel. */
  show(id: string): Promise<void>;
  /** Stop watching a saved search. */
  unwatch(id: string): void;
  /** The counts changed, for the overview and the status bar. */
  changed?(): void;
  nudged?(step: NudgeStep): void;
  now?(): number;
}

interface Watch {
  /** What the filter was built for: a changed search is a new watch. */
  key: string;
  matches: (event: LogEvent) => boolean;
}

/**
 * Counts the new logs that match each watched saved search, by reading what arrived since the last look every
 * two seconds, so the capture path is never touched. While the Logs panel is hidden, a watched search that matches
 * new logs is announced in a notification: at most once every ten minutes for each.
 */
export class WatchStatus implements vscode.Disposable {
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly watches = new Map<string, Watch>();
  /** New matches of each watched search since it was last shown. */
  private readonly counts = new Map<string, number>();
  private readonly lastNudge = new Map<string, number>();
  private generation?: number;
  private watermark = 0;
  private dismissals = 0;
  private disposed = false;

  constructor(private readonly sources: WatchSources) {
    this.timer = setInterval(() => this.refresh(), STATUS_POLL_MS);
    this.timer.unref?.();
  }

  /** New matches of a watched search since it was last shown. */
  count(id: string): number {
    return this.counts.get(id) ?? 0;
  }

  /** New matches of all watched searches. */
  get total(): number {
    let total = 0;
    for (const count of this.counts.values()) total += count;
    return total;
  }

  /** The search was shown: its count starts again. */
  seen(id: string): void {
    if (this.counts.delete(id)) this.sources.changed?.();
  }

  refresh(): void {
    if (this.disposed) return;
    const { store } = this.sources;
    let changed = this.sync();
    // The first look only notes where logs are: what was retained before, such as logs restored from disk, is not new.
    const counting = this.generation !== undefined;
    const generation = this.sources.generation();
    if (generation !== this.generation) {
      // Cleared logs take what was counted from them; ids keep growing, so the watermark stays.
      if (counting && this.counts.size) {
        this.counts.clear();
        changed = true;
      }
      this.generation = generation;
    }
    const watches = [...this.watches];
    const fresh = new Set<string>();
    for (const event of store.eventsAfter(this.watermark)) {
      this.watermark = event.id;
      if (!counting) continue;
      for (const [id, watch] of watches)
        if (watch.matches(event)) {
          this.counts.set(id, this.count(id) + 1);
          fresh.add(id);
        }
    }
    if (fresh.size) changed = true;
    if (changed) this.sources.changed?.();
    if (fresh.size && !this.sources.panelVisible()) void this.announce(fresh);
  }

  /** Follow the watched searches: a new or changed one counts from now, one no longer watched is forgotten. */
  private sync(): boolean {
    let changed = false;
    const watched = new Map<string, SavedSearch>();
    for (const search of this.sources.searches()) if (search.watch) watched.set(search.id, search);
    for (const id of this.watches.keys())
      if (!watched.has(id)) {
        this.watches.delete(id);
        this.lastNudge.delete(id);
        changed = this.counts.delete(id) || changed;
      }
    for (const [id, search] of watched) {
      const key = JSON.stringify([search.query, search.serverId ?? null, search.levels ?? null]);
      if (this.watches.get(id)?.key === key) continue;
      let parsed;
      try {
        parsed = parseSearch(search.query).parsed;
      } catch {
        // A search whose regular expression no longer compiles matches nothing, as in the Logs panel.
        parsed = undefined;
      }
      const matches = parsed
        ? rowFilter(
            { serverId: search.serverId, levels: search.levels },
            Infinity,
            parsed,
            this.sources.store.changeScope,
          )
        : () => false;
      this.watches.set(id, { key, matches });
      changed = this.counts.delete(id) || changed;
    }
    return changed;
  }

  private async announce(fresh: Set<string>): Promise<void> {
    if (this.dismissals >= DISMISSALS_MAX) return;
    const now = (this.sources.now ?? Date.now)();
    const due = [...fresh].filter((id) => now - (this.lastNudge.get(id) ?? -Infinity) >= WATCH_NUDGE_GAP_MS);
    if (!due.length) return;
    for (const id of due) this.lastNudge.set(id, now);
    const searches = this.sources.searches();
    const [id] = due;
    const search = searches.find((item) => item.id === id);
    if (!search) return;
    const count = this.count(id);
    const others = due.length - 1;
    const { nudged } = this.sources;
    nudged?.('shown');
    const answer = await vscode.window.showInformationMessage(
      `Logline: "${search.name}" matched ${count} new log${count === 1 ? '' : 's'}` +
        (others ? `, and ${others} other watched search${others === 1 ? '' : 'es'} matched too.` : '.'),
      'Show',
      'Stop Watching',
    );
    if (answer === 'Show') {
      nudged?.('accepted');
      this.seen(id);
      await this.sources.show(id);
    } else if (answer === 'Stop Watching') {
      nudged?.('never');
      this.sources.unwatch(id);
      this.refresh();
    } else {
      nudged?.('dismissed');
      this.dismissals++;
    }
  }

  dispose(): void {
    this.disposed = true;
    clearInterval(this.timer);
  }
}
