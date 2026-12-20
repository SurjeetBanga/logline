import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { ClaudeUsageTally, readClaudeUsageLine, type ClaudeUsage } from '../core/agents/claude-usage';
import { startOfDay } from '../core/agents/codex-usage';
import { CODEX_POLL_BYTES, CODEX_SCAN_MS } from './codex-usage-reader';
import { JsonlTail, listFolder } from './jsonl-tail';

export interface ClaudeUsageReaderOptions {
  /** Claude Code's folders: `~/.claude`, and one for each account it keeps apart with `CLAUDE_CONFIG_DIR`. */
  claudeDirs: () => Promise<readonly string[]>;
  /** Transcripts whose session was removed in Logline, left out of the count. */
  removed?: () => ReadonlySet<string>;
  now?: () => number;
}

/**
 * Reads the tokens Claude Code records in its session files, for every project and account,
 * from the files written to today. Nothing it reads leaves the machine.
 */
export class ClaudeUsageReader {
  private readonly tally = new ClaudeUsageTally();
  private readonly files = new Map<string, JsonlTail>();
  private scanned = -Infinity;

  constructor(private readonly options: ClaudeUsageReaderOptions) {}

  async poll(): Promise<ClaudeUsage> {
    const now = (this.options.now ?? Date.now)();
    if (now - this.scanned >= CODEX_SCAN_MS) {
      this.scanned = now;
      await this.scan(startOfDay(now));
    }
    this.dropRemoved();
    let budget = CODEX_POLL_BYTES;
    for (const [file, tail] of this.files) {
      if (budget <= 0) break;
      budget -= await tail.read(budget, (line) => {
        const record = readClaudeUsageLine(line);
        if (record) this.tally.add(record, file, now);
      });
    }
    return this.tally.totals(now);
  }

  /** Stop counting the transcripts whose session was removed; restored, the next scan reads them from the start. */
  private dropRemoved(): void {
    const removed = this.options.removed?.();
    if (!removed?.size) return;
    for (const file of this.files.keys())
      if (removed.has(file)) {
        this.files.delete(file);
        this.tally.forget(file);
      }
  }

  private async scan(day: number): Promise<void> {
    const removed = this.options.removed?.();
    const current = new Set<string>();
    for (const dir of await this.options.claudeDirs()) {
      const projects = join(dir, 'projects');
      for (const project of await listFolder(projects)) {
        const folder = join(projects, project);
        for (const name of await listFolder(folder)) {
          if (!name.endsWith('.jsonl')) continue;
          const file = join(folder, name);
          if (removed?.has(file)) continue;
          try {
            if ((await fs.stat(file)).mtimeMs < day) continue;
          } catch {
            continue;
          }
          current.add(file);
          if (!this.files.has(file)) this.files.set(file, new JsonlTail(file));
        }
      }
    }
    for (const file of this.files.keys()) {
      if (current.has(file)) continue;
      this.files.delete(file);
      this.tally.forget(file);
    }
  }
}
