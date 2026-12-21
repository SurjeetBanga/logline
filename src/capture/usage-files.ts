import { promises as fs } from 'node:fs';
import type { DayTotals, UsageReading } from '../core/agents/usage-ledger';
import { JsonlTail } from './jsonl-tail';
import type { UsageCache } from './usage-cache';

/** The counts a reader keeps by session file. */
interface Tally {
  forget(source: string): void;
  /** What a session file spent on each day. */
  days(source: string, now: number): DayTotals;
  /** Count a session file by the days saved for it, instead of by its lines. */
  restore(source: string, days: DayTotals, now: number): void;
}

export interface UsageFilesOptions {
  tally: Tally;
  onLine: (line: string, file: string, now: number) => void;
  /** Transcripts whose session was removed in Logline, left out of the count. */
  removed?: () => ReadonlySet<string>;
  /** The transcript a file belongs to, when it is not one itself, such as a subagent's. */
  owner?: (file: string) => string;
  /** The daily totals of files read before. */
  cache?: UsageCache;
}

interface Followed {
  size: number;
  mtimeMs: number;
  /** Missing while the file is counted by its saved days, and has not changed since. */
  tail?: JsonlTail;
  /** It is read to its end, and its totals saved. */
  saved?: boolean;
  /** It could not be read, so it is not waited for. */
  unreadable?: boolean;
}

/**
 * The session files a usage reader counts. A file written to today is checked on every read, and an older one is read
 * once, or counted by its saved totals, and then left alone until a scan finds that it changed.
 */
export class UsageFiles {
  /** Newest first, so today is whole before the days behind it are read. */
  private files = new Map<string, Followed>();

  constructor(private readonly options: UsageFilesOptions) {}

  /**
   * Follow the files among `found` written to since `since`, and stop following the others. `today` is when the day
   * began, and `whole` a file to read itself even when its totals are saved, or it is older.
   */
  async scan(found: readonly string[], since: number, today: number, now: number, whole?: string): Promise<void> {
    const { tally, cache } = this.options;
    await cache?.load();
    const removed = this.options.removed?.();
    const current: [string, Followed][] = [];
    const kept = new Set<string>();
    for (const file of found) {
      let size: number;
      let mtimeMs: number;
      try {
        ({ size, mtimeMs } = await fs.stat(file));
      } catch {
        continue;
      }
      if (mtimeMs < since && file !== whole) continue;
      // A removed session keeps its saved totals, for when it is restored.
      if (mtimeMs < today) kept.add(file);
      if (removed?.has(this.owner(file))) continue;
      const known = this.files.get(file);
      if (known) {
        const changed = known.size !== size || known.mtimeMs !== mtimeMs;
        if (changed && !known.tail) {
          tally.forget(file);
          known.tail = new JsonlTail(file);
        }
        if (changed) known.saved = false;
        current.push([file, Object.assign(known, { size, mtimeMs })]);
        continue;
      }
      const days = mtimeMs < today && file !== whole ? cache?.get(file, size, mtimeMs) : undefined;
      if (days) tally.restore(file, days, now);
      current.push([file, { size, mtimeMs, ...(days ? { saved: true } : { tail: new JsonlTail(file) }) }]);
    }
    const before = this.files;
    this.files = new Map(current.sort(([, a], [, b]) => b.mtimeMs - a.mtimeMs));
    for (const file of before.keys()) if (!this.files.has(file)) tally.forget(file);
    cache?.keep(kept);
  }

  /** Read what was appended, up to `budget` bytes, and save the totals of the files that are done. */
  async read(budget: number, today: number, now: number): Promise<void> {
    const { tally, cache, onLine } = this.options;
    this.dropRemoved();
    for (const [file, followed] of this.files) {
      const { tail, size, mtimeMs } = followed;
      if (!tail || followed.saved) continue;
      const done = () => mtimeMs < today && tail.offset === size;
      if (!done()) {
        if (budget <= 0) break;
        const read = await tail.read(
          budget,
          (line) => onLine(line, file, now),
          () => tally.forget(file),
        );
        budget -= read;
        followed.unreadable = read === 0 && tail.offset < size;
      }
      if (!done()) continue;
      cache?.set(file, { size, mtimeMs, days: tally.days(file, now) });
      followed.saved = true;
    }
    await cache?.save();
  }

  /** What is still to be read, or nothing once every file is read to where the last scan found its end. */
  reading(): UsageReading | undefined {
    let newest: number | undefined;
    let size = 0;
    let read = 0;
    for (const followed of this.files.values()) {
      if (!followed.tail || followed.unreadable) continue;
      size += followed.size;
      read += Math.min(followed.tail.offset, followed.size);
      if (followed.tail.offset < followed.size) newest ??= followed.mtimeMs;
    }
    return newest === undefined ? undefined : { newest, share: read / size };
  }

  private owner(file: string): string {
    return this.options.owner?.(file) ?? file;
  }

  /** Stop counting the transcripts whose session was removed; restored, the next scan counts them again. */
  private dropRemoved(): void {
    const removed = this.options.removed?.();
    if (!removed?.size) return;
    for (const file of this.files.keys())
      if (removed.has(this.owner(file))) {
        this.files.delete(file);
        this.options.tally.forget(file);
      }
  }
}
