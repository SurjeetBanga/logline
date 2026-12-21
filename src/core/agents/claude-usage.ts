import { startOfDay } from './codex-usage';
import { addTokens, type PricedTokens } from '../model-prices';
import {
  dayBefore,
  dayKey,
  DayNames,
  dayStart,
  LEDGER_DAYS,
  UsageLedger,
  type DayTotals,
  type PeriodTotals,
} from './usage-ledger';

/** Claude Code's tokens of today, or over the days asked for, from the session files it keeps under ~/.claude/projects. */
export interface ClaudeUsage {
  /** Input, cache, and output tokens. */
  tokens: number;
  /** The share of the input read from the prompt cache, 0 to 1. */
  cachedShare: number;
  /** Those tokens by model, with cache writes apart from other input, to price them. */
  models?: Record<string, Required<PricedTokens>>;
  /** What was spent over each period, once usage is read back further than today. */
  periods?: PeriodTotals;
  /** What was spent on each day, with the periods. */
  days?: DayTotals;
  /** The share of the older session files that is read, 0 to 1, until all of them are. */
  reading?: number;
}
export const NO_CLAUDE_USAGE: ClaudeUsage = { tokens: 0, cachedShare: 0 };

/** One reply's usage. Claude Code writes a reply's usage again on each of its parts; `id` tells them apart. */
export interface ClaudeUsageRecord {
  id: string;
  at: number;
  /** Input, cache writes included. */
  input: number;
  output: number;
  cached: number;
  /** The model that wrote the reply. */
  model?: string;
  /** Of `input`, what was written to the cache for five minutes, and for an hour. */
  written?: number;
  written1h?: number;
}

const tokensOf = (reply: ClaudeUsageRecord) => reply.input + reply.cached + reply.output;
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

/** What a line of a Claude Code session file may hold, each value still to be checked. */
interface ClaudeLine {
  type?: unknown;
  /** The session and message this line was copied from, when the session was branched off another. */
  forkedFrom?: unknown;
  requestId?: unknown;
  timestamp?: unknown;
  message?: { id?: unknown; model?: unknown; usage?: Record<string, unknown> | null };
}

/** The usage on an `assistant` line of a Claude Code session file. */
export function readClaudeUsageLine(line: string): ClaudeUsageRecord | undefined {
  if (!line.includes('"usage"') || !line.includes('"assistant"')) return undefined;
  let entry: ClaudeLine | null;
  try {
    entry = JSON.parse(line) as ClaudeLine | null;
  } catch {
    return undefined;
  }
  const message = entry?.message;
  const usage = message?.usage;
  if (entry?.type !== 'assistant' || !usage || typeof usage !== 'object') return undefined;
  // A branched session begins with a copy of the replies before it, which the session they came from counts.
  if (entry.forkedFrom) return undefined;
  const id = typeof message.id === 'string' ? message.id : typeof entry.requestId === 'string' ? entry.requestId : '';
  const at = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) || 0 : 0;
  if (!id || !at) return undefined;
  const written = count(usage.cache_creation_input_tokens);
  const creation = usage.cache_creation;
  const hour =
    creation && typeof creation === 'object'
      ? Math.min(written, count((creation as Record<string, unknown>).ephemeral_1h_input_tokens))
      : 0;
  // `<synthetic>` marks a reply Claude Code made up itself, such as an error, which no model wrote.
  const model = typeof message.model === 'string' && !message.model.startsWith('<') ? message.model : undefined;
  return {
    id,
    at,
    input: count(usage.input_tokens) + written,
    output: count(usage.output_tokens),
    cached: count(usage.cache_read_input_tokens),
    ...(model ? { model } : {}),
    ...(written ? { written: written - hour } : {}),
    ...(hour ? { written1h: hour } : {}),
  };
}

/** A reply's tokens by price, with cache writes apart from other input. */
function spentOn(reply: ClaudeUsageRecord): Required<PricedTokens> {
  const cacheWrite = reply.written ?? 0;
  const cacheWrite1h = reply.written1h ?? 0;
  return {
    input: reply.input - cacheWrite - cacheWrite1h,
    output: reply.output,
    cacheRead: reply.cached,
    cacheWrite,
    cacheWrite1h,
  };
}

/**
 * Adds up the replies of each day across session files, each reply once. Today's are held by id, so one found in two
 * files counts once. Older days keep only their sums, as a month of ids is a lot to hold: there a reply is known by
 * the line before it, since Claude Code writes a reply's parts in a row.
 */
export class ClaudeUsageTally {
  private day = 0;
  /** The first day kept, and when it begins. */
  private oldest = '';
  private oldestAt = 0;
  private readonly replies = new Map<string, Map<string, ClaudeUsageRecord>>();
  private readonly ledger = new UsageLedger();
  private readonly dayNames = new DayNames();
  /** The last reply each file added to the ledger, which its next line may write again. */
  private readonly last = new Map<string, ClaudeUsageRecord>();

  add(record: ClaudeUsageRecord, source: string, now: number): void {
    this.roll(now);
    if (record.at < this.day) return this.addPast(record, source);
    let replies = this.replies.get(source);
    if (!replies) this.replies.set(source, (replies = new Map()));
    replies.set(record.id, record);
  }

  forget(source: string): void {
    this.replies.delete(source);
    this.ledger.forget(source);
    this.last.delete(source);
  }

  /** What a session file spent on each day before today, whose replies are still held one by one. */
  days(source: string, now: number): DayTotals {
    this.roll(now);
    return this.ledger.days(source);
  }

  /** Count a session file by the days saved for it. */
  restore(source: string, days: DayTotals, now: number): void {
    this.roll(now);
    this.ledger.restore(source, days, this.oldest);
  }

  /** The tokens from the day `from` on, today's by default. */
  totals(now: number, from = dayKey(now)): ClaudeUsage {
    this.roll(now);
    const { tokens, models } = this.ledger.total(from);
    let sum = tokens;
    for (const reply of this.unique()) {
      sum += tokensOf(reply);
      addTokens(models, reply.model ?? '', spentOn(reply));
    }
    let cached = 0;
    let output = 0;
    for (const spent of Object.values(models)) {
      cached += spent.cacheRead;
      output += spent.output;
    }
    return { tokens: sum, cachedShare: sum > output ? cached / (sum - output) : 0, models };
  }

  /** What was spent on each day kept. */
  byDay(now: number): DayTotals {
    this.roll(now);
    const days = this.ledger.byDay();
    const today = (days[dayKey(now)] ??= { tokens: 0, models: {} });
    for (const reply of this.unique()) {
      today.tokens += tokensOf(reply);
      addTokens(today.models, reply.model ?? '', spentOn(reply));
    }
    return days;
  }

  /** Today's replies. One found in two files, such as a session in two linked or copied Claude Code folders, comes once. */
  private *unique(): Generator<ClaudeUsageRecord> {
    const seen = new Set<string>();
    for (const replies of this.replies.values())
      for (const reply of replies.values()) {
        if (seen.has(reply.id)) continue;
        seen.add(reply.id);
        yield reply;
      }
  }

  private addPast(record: ClaudeUsageRecord, source: string): void {
    const last = this.last.get(source);
    if (last?.id === record.id) {
      // Nearly always the same usage again, so there is nothing to change.
      if (last.output === record.output && last.input === record.input && last.cached === record.cached) return;
      this.uncount(last, source);
    }
    if (record.at < this.oldestAt) return;
    this.count(record, source);
    this.last.set(source, record);
  }

  private count(reply: ClaudeUsageRecord, source: string): void {
    this.ledger.add(source, this.dayNames.of(reply.at), tokensOf(reply), reply.model, spentOn(reply));
  }

  /** Take back a reply that was counted, as its next line says more. */
  private uncount(reply: ClaudeUsageRecord, source: string): void {
    const { input, output, cacheRead, cacheWrite, cacheWrite1h } = spentOn(reply);
    this.ledger.add(source, this.dayNames.of(reply.at), -tokensOf(reply), reply.model, {
      input: -input,
      output: -output,
      cacheRead: -cacheRead,
      cacheWrite: -cacheWrite,
      cacheWrite1h: -cacheWrite1h,
    });
  }

  /** A new day begins: the day that ended is kept as sums, and the oldest one kept is dropped. */
  private roll(now: number): void {
    const day = startOfDay(now);
    if (day === this.day) return;
    this.day = day;
    this.oldest = dayBefore(now, LEDGER_DAYS - 1);
    this.oldestAt = dayStart(this.oldest);
    const seen = new Set<string>();
    for (const [source, replies] of this.replies)
      for (const reply of replies.values()) {
        if (!seen.has(reply.id)) this.count(reply, source);
        seen.add(reply.id);
        this.last.set(source, reply);
      }
    this.replies.clear();
    this.ledger.prune(this.oldest);
  }
}
