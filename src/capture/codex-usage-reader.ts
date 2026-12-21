import { join } from 'node:path';
import { CodexUsageTally, readCodexLine, startOfDay, type CodexUsage } from '../core/agents/codex-usage';
import { dayStart, periodTotals, windowStart, type UsageWindow } from '../core/agents/usage-ledger';
import { listFolder } from './jsonl-tail';
import type { UsageCache } from './usage-cache';
import { UsageFiles } from './usage-files';

export interface CodexUsageReaderOptions {
  /** Codex's folder, usually `~/.codex`. */
  codexDir: string;
  /** Transcripts whose session was removed in Logline, left out of the count; their limits still count. */
  removed?: () => ReadonlySet<string>;
  /** How far back to read, and over which periods to add up; only today without it. */
  window?: () => UsageWindow;
  /** Where the daily totals of files read before are saved. */
  cache?: UsageCache;
  now?: () => number;
}

/** How often the folders are listed for new session files; known files are checked on every poll. */
export const CODEX_SCAN_MS = 60_000;
/**
 * The most that one poll reads. A day of heavy use is under 100 MB and reads in a fraction of a
 * second, so the first poll shows the whole day instead of a total that climbs over several polls.
 * A month may take several, newest files first.
 */
export const CODEX_POLL_BYTES = 256 * 1024 * 1024;
/** How many of the newest day folders are looked in for a session that began before the days asked for. */
const EARLIER_FOLDERS = 3;

/**
 * Reads what Codex records about its own usage: the session files it keeps
 * under the user's home folder. It reads only what was appended since the
 * last poll, and nothing it reads leaves the machine.
 */
export class CodexUsageReader {
  private readonly tally = new CodexUsageTally();
  private readonly files: UsageFiles;
  private scanned = -Infinity;
  private since = 0;
  private seeded = false;

  constructor(private readonly options: CodexUsageReaderOptions) {
    this.files = new UsageFiles({
      tally: this.tally,
      removed: options.removed,
      cache: options.cache,
      onLine: (line, file, now) => {
        for (const record of readCodexLine(line)) this.tally.add(record, file, now);
      },
    });
  }

  async poll(): Promise<CodexUsage> {
    const now = (this.options.now ?? Date.now)();
    const today = startOfDay(now);
    const window = this.options.window?.() ?? { history: 'today', monthStart: 1 };
    const first = windowStart(window, now);
    const since = dayStart(first);
    if (now - this.scanned >= CODEX_SCAN_MS || since !== this.since) {
      this.scanned = now;
      this.since = since;
      const found = await this.list(first);
      // Codex was last used some days ago: its newest session still holds the plan's limits, which are not saved.
      const newest = this.seeded ? undefined : found.at(-1);
      this.seeded = true;
      await this.files.scan(found, since, today, now, newest);
    }
    await this.files.read(CODEX_POLL_BYTES, today, now);
    const usage = this.tally.totals(now);
    if (window.history === 'today') return usage;
    const reading = this.files.reading();
    const days = this.tally.byDay(now);
    const periods = periodTotals(days, window, now, reading);
    return { ...usage, periods, days, ...(reading ? { reading: reading.share } : {}) };
  }

  /**
   * The session files of the days from `first` on, oldest first. Sessions are filed by the day they began, such as
   * sessions/2026/11/15/rollout-….jsonl, so the newest folders before it are listed too: one may still be written to.
   */
  private async list(first: string): Promise<string[]> {
    const sessions = join(this.options.codexDir, 'sessions');
    const folders: string[] = [];
    let earlier = 0;
    const newestFirst = async (folder: string) => (await listFolder(folder)).sort().reverse();
    search: for (const year of await newestFirst(sessions))
      for (const month of await newestFirst(join(sessions, year)))
        for (const date of await newestFirst(join(sessions, year, month))) {
          if (`${year}-${month}-${date}` < first && ++earlier > EARLIER_FOLDERS) break search;
          folders.push(join(sessions, year, month, date));
        }
    const found: string[] = [];
    for (const folder of folders.reverse())
      for (const name of (await listFolder(folder)).sort()) if (name.endsWith('.jsonl')) found.push(join(folder, name));
    return found;
  }
}
