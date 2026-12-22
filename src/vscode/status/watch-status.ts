import * as vscode from 'vscode';
import type { LogStore } from '../../core/log-store';
import { parseSearch, rowFilter } from '../../core/store/search-plan';
import { fromSharedSession } from '../../core/shared-session';
import type { LogEvent } from '../../core/types';
import type { SavedSearch } from '../../storage/saved-searches';
import { STATUS_POLL_MS } from './capture-status';

export interface WatchSources {
  store: Pick<LogStore, 'eventsAfter' | 'changeScope'>;
  /** Changes when retained logs are cleared. */
  generation(): number;
  /** The saved searches, the watched ones among them. */
  searches(): readonly SavedSearch[];
  /** The counts changed, for the overview and the status bar. */
  changed?(): void;
}

interface Watch {
  /** What the filter was built for: a changed search is a new watch. */
  key: string;
  matches: (event: LogEvent) => boolean;
}

/**
 * Counts the new logs that match each watched saved search, by reading what arrived since the last look every
 * two seconds, so the capture path is never touched. The counts show on the status bar item and in the overview;
 * nothing is announced in a notification.
 */
export class WatchStatus implements vscode.Disposable {
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly watches = new Map<string, Watch>();
  /** New matches of each watched search since it was last shown. */
  private readonly counts = new Map<string, number>();
  private generation?: number;
  private watermark = 0;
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
    for (const event of store.eventsAfter(this.watermark)) {
      this.watermark = event.id;
      if (!counting || fromSharedSession(event)) continue;
      for (const [id, watch] of watches)
        if (watch.matches(event)) {
          this.counts.set(id, this.count(id) + 1);
          changed = true;
        }
    }
    if (changed) this.sources.changed?.();
  }

  /** Follow the watched searches: a new or changed one counts from now, one no longer watched is forgotten. */
  private sync(): boolean {
    let changed = false;
    const watched = new Map<string, SavedSearch>();
    for (const search of this.sources.searches()) if (search.watch) watched.set(search.id, search);
    for (const id of this.watches.keys())
      if (!watched.has(id)) {
        this.watches.delete(id);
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

  dispose(): void {
    this.disposed = true;
    clearInterval(this.timer);
  }
}
