import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { ClaudeUsageTally, readClaudeUsageLine, type ClaudeUsage } from '../core/agents/claude-usage';
import { startOfDay } from '../core/agents/codex-usage';
import { dayStart, periodTotals, windowStart, type UsageWindow } from '../core/agents/usage-ledger';
import { CODEX_POLL_BYTES, CODEX_SCAN_MS } from './codex-usage-reader';
import { listFolder } from './jsonl-tail';
import type { UsageCache } from './usage-cache';
import { UsageFiles } from './usage-files';

export interface ClaudeUsageReaderOptions {
  /** Claude Code's folders: `~/.claude`, and one for each account it keeps apart with `CLAUDE_CONFIG_DIR`. */
  claudeDirs: () => Promise<readonly string[]>;
  /** Transcripts whose session was removed in Logline, left out of the count. */
  removed?: () => ReadonlySet<string>;
  /** How far back to read, and over which periods to add up; only today without it. */
  window?: () => UsageWindow;
  /** Where the daily totals of files read before are saved. */
  cache?: UsageCache;
  now?: () => number;
}

/**
 * Reads the tokens Claude Code records in its session files, for every project and account,
 * from the files written to in the days asked for. Nothing it reads leaves the machine.
 */
export class ClaudeUsageReader {
  private readonly tally = new ClaudeUsageTally();
  private readonly files: UsageFiles;
  private scanned = -Infinity;
  private since = 0;

  constructor(private readonly options: ClaudeUsageReaderOptions) {
    this.files = new UsageFiles({
      tally: this.tally,
      removed: options.removed,
      owner: (file) => file.replace(/[\\/]subagents[\\/].*$/, '.jsonl'),
      cache: options.cache,
      onLine: (line, file, now) => {
        const record = readClaudeUsageLine(line);
        if (record) this.tally.add(record, file, now);
      },
    });
  }

  async poll(): Promise<ClaudeUsage> {
    const now = (this.options.now ?? Date.now)();
    const today = startOfDay(now);
    const window = this.options.window?.() ?? { history: 'today', monthStart: 1 };
    const since = dayStart(windowStart(window, now));
    if (now - this.scanned >= CODEX_SCAN_MS || since !== this.since) {
      this.scanned = now;
      this.since = since;
      await this.files.scan(await this.list(), since, today, now);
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
   * Every session file, once: a folder linked into two accounts is listed for the first. A session's subagents write
   * files of their own, under `<session>/subagents`, and what they spend is in no other.
   */
  private async list(): Promise<string[]> {
    const found: string[] = [];
    const listed = new Set<string>();
    for (const dir of await this.options.claudeDirs()) {
      const projects = join(dir, 'projects');
      for (const project of await listFolder(projects)) {
        const folder = join(projects, project);
        const real = await fs.realpath(folder).catch(() => folder);
        if (listed.has(real)) continue;
        listed.add(real);
        for (const name of await listFolder(folder)) {
          if (name.endsWith('.jsonl')) found.push(join(folder, name));
          else if (!name.includes('.')) found.push(...(await subagentFiles(join(folder, name, 'subagents'))));
        }
      }
    }
    return found;
  }
}

/** The transcripts of a session's subagents, some in folders of their own; none for a session without any. */
async function subagentFiles(folder: string): Promise<string[]> {
  try {
    const names = await fs.readdir(folder, { recursive: true });
    return names.filter((name) => name.endsWith('.jsonl')).map((name) => join(folder, name));
  } catch {
    return [];
  }
}
