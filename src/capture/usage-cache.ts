import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import type { DayTotals } from '../core/agents/usage-ledger';

/** What one session file spent on each day, and the size and time it had when it was read. */
export interface CachedUsage {
  size: number;
  mtimeMs: number;
  days: DayTotals;
}

const VERSION = 1;

/**
 * The daily totals of session files that are no longer written to, saved so a restart does not read a month of them
 * again. It holds file paths, days, models, and token counts, never what a session said, and stays on this machine.
 */
export class UsageCache {
  private files = new Map<string, CachedUsage>();
  private loading?: Promise<void>;
  private changed = false;

  constructor(private readonly file: string) {}

  /** Read the saved totals, once. A cache that cannot be read is an empty one: the session files are read instead. */
  load(): Promise<void> {
    return (this.loading ??= this.read());
  }

  private async read(): Promise<void> {
    try {
      const saved = JSON.parse(await fs.readFile(this.file, 'utf8')) as { version?: unknown; files?: unknown } | null;
      if (saved?.version !== VERSION || !saved.files || typeof saved.files !== 'object') return;
      for (const [file, entry] of Object.entries(saved.files)) if (isCached(entry)) this.files.set(file, entry);
    } catch {
      /* none yet, or damaged */
    }
  }

  /** The totals of `file`, unless it changed since they were saved. */
  get(file: string, size: number, mtimeMs: number): DayTotals | undefined {
    const entry = this.files.get(file);
    return entry && entry.size === size && entry.mtimeMs === mtimeMs ? entry.days : undefined;
  }

  set(file: string, entry: CachedUsage): void {
    this.files.set(file, entry);
    this.changed = true;
  }

  /** Drop the totals of every file but these: the others are deleted, or older than the days read. */
  keep(files: ReadonlySet<string>): void {
    for (const file of this.files.keys()) if (!files.has(file)) this.changed = this.files.delete(file) || this.changed;
  }

  /** Save what changed. The file is replaced whole, so another window never reads half of it. */
  async save(): Promise<void> {
    if (!this.changed) return;
    this.changed = false;
    const staged = `${this.file}.${randomUUID()}.tmp`;
    try {
      if (!this.files.size) return await fs.rm(this.file, { force: true });
      await fs.mkdir(dirname(this.file), { recursive: true });
      const text = JSON.stringify({ version: VERSION, files: Object.fromEntries(this.files) });
      await fs.writeFile(staged, text, { mode: 0o600 });
      await fs.rename(staged, this.file);
    } catch {
      // Only the next start is slower. Another window may be replacing it too, which Windows refuses.
      await fs.rm(staged, { force: true }).catch(() => undefined);
    }
  }
}

const isCount = (value: unknown) => typeof value === 'number' && Number.isFinite(value);

function isCached(entry: unknown): entry is CachedUsage {
  const { size, mtimeMs, days } = (entry ?? {}) as Partial<CachedUsage>;
  if (!isCount(size) || !isCount(mtimeMs) || !days || typeof days !== 'object') return false;
  return Object.entries(days).every(
    ([day, total]) =>
      /^\d{4}-\d\d-\d\d$/.test(day) &&
      isCount(total?.tokens) &&
      !!total.models &&
      typeof total.models === 'object' &&
      Object.values(total.models).every((spent) =>
        [spent?.input, spent?.output, spent?.cacheRead, spent?.cacheWrite, spent?.cacheWrite1h].every(isCount),
      ),
  );
}
