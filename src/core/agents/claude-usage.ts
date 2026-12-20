import { startOfDay } from './codex-usage';
import { addTokens, type PricedTokens } from '../model-prices';

/** Claude Code's tokens of today, from the session files it keeps under ~/.claude/projects. */
export interface ClaudeUsage {
  /** Input, cache, and output tokens used today. */
  tokens: number;
  /** The share of today's input read from the prompt cache, 0 to 1. */
  cachedShare: number;
  /** Today's tokens by model, with cache writes apart from other input, to price them. */
  models?: Record<string, Required<PricedTokens>>;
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

const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

/** What a line of a Claude Code session file may hold, each value still to be checked. */
interface ClaudeLine {
  type?: unknown;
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

/** Adds up today's replies across session files, each reply once. */
export class ClaudeUsageTally {
  private day = 0;
  private readonly replies = new Map<string, Map<string, ClaudeUsageRecord>>();

  add(record: ClaudeUsageRecord, source: string, now: number): void {
    this.roll(now);
    if (record.at < this.day) return;
    let replies = this.replies.get(source);
    if (!replies) this.replies.set(source, (replies = new Map()));
    replies.set(record.id, record);
  }

  forget(source: string): void {
    this.replies.delete(source);
  }

  totals(now: number): ClaudeUsage {
    this.roll(now);
    let input = 0;
    let output = 0;
    let cached = 0;
    const models: Record<string, Required<PricedTokens>> = {};
    // A reply found in two files, such as a session in two linked or copied Claude Code folders, counts once.
    const seen = new Set<string>();
    for (const replies of this.replies.values())
      for (const reply of replies.values()) {
        if (seen.has(reply.id)) continue;
        seen.add(reply.id);
        input += reply.input;
        output += reply.output;
        cached += reply.cached;
        const written = (reply.written ?? 0) + (reply.written1h ?? 0);
        addTokens(models, reply.model ?? '', {
          input: reply.input - written,
          output: reply.output,
          cacheRead: reply.cached,
          cacheWrite: reply.written ?? 0,
          cacheWrite1h: reply.written1h ?? 0,
        });
      }
    const read = input + cached;
    return { tokens: read + output, cachedShare: read ? cached / read : 0, models };
  }

  private roll(now: number): void {
    const day = startOfDay(now);
    if (day === this.day) return;
    this.day = day;
    this.replies.clear();
  }
}
