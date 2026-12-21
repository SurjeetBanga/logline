import { addTokens, type PricedTokens } from '../model-prices';

/** Tokens spent, all of them and by model, to price them. */
export interface UsageTotal {
  tokens: number;
  models: Record<string, Required<PricedTokens>>;
}

/** What a session file spent on each local day. */
export type DayTotals = Record<string, UsageTotal>;

/** How far back usage is read: `logline.aiUsage.history`. */
export const USAGE_HISTORY = ['today', 'month', '30days'] as const;
export type UsageHistory = (typeof USAGE_HISTORY)[number];

/** How many days are kept, today among them: enough for the longest month and for the last 30 days. */
export const LEDGER_DAYS = 31;

/** The local day that holds `at`, such as `2026-12-20`: keys in order of time, whatever a day's length. */
export function dayKey(at: number): string {
  const date = new Date(at);
  const two = (value: number) => (value < 10 ? `0${value}` : `${value}`);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** Names days as `dayKey` does, and remembers the last: a session file's lines mostly fall on one day. */
export class DayNames {
  private name = '';
  private start = 0;
  private end = 0;

  of(at: number): string {
    if (at >= this.start && at < this.end) return this.name;
    this.name = dayKey(at);
    this.start = new Date(at).setHours(0, 0, 0, 0);
    this.end = new Date(at).setHours(24, 0, 0, 0);
    return this.name;
  }
}

/** The local day `days` before the one that holds `now`. Counted on the calendar, as a day may last 23 or 25 hours. */
export function dayBefore(now: number, days: number): string {
  const date = new Date(now);
  // Noon, which no clock change skips.
  return dayKey(new Date(date.getFullYear(), date.getMonth(), date.getDate() - days, 12).getTime());
}

/** When a local day begins. */
export function dayStart(day: string): number {
  return new Date(`${day}T00:00`).getTime();
}

/** The first day `history` covers: the month so far and the last 7 days, and with `30days` the last 30 too. */
export function historyStart(history: UsageHistory, now: number): string {
  const today = dayKey(now);
  if (history === 'today') return today;
  const month = `${today.slice(0, 8)}01`;
  const rolling = dayBefore(now, history === '30days' ? 29 : 6);
  return month < rolling ? month : rolling;
}

/**
 * What each session file spent on each local day. It keeps sums and not the replies behind them, so it grows with the
 * days and files it covers and not with how much was used.
 */
export class UsageLedger {
  private readonly files = new Map<string, Map<string, UsageTotal>>();

  /** Add what `source`, a session file, spent on `day`; less than nothing takes back what was added before. */
  add(source: string, day: string, tokens: number, model?: string, spent?: PricedTokens): void {
    let days = this.files.get(source);
    if (!days) this.files.set(source, (days = new Map()));
    let total = days.get(day);
    if (!total) days.set(day, (total = { tokens: 0, models: {} }));
    total.tokens += tokens;
    if (spent) addTokens(total.models, model ?? '', spent);
  }

  /** Forget a session file that no longer counts. */
  forget(source: string): void {
    this.files.delete(source);
  }

  /** What `source` spent on each day. */
  days(source: string): DayTotals {
    return Object.fromEntries(this.files.get(source) ?? []);
  }

  /** Take what `source` spent on each day from `from` on as it was saved, in place of what was counted. */
  restore(source: string, days: DayTotals, from: string): void {
    this.files.set(source, new Map(Object.entries(days).filter(([day]) => day >= from)));
  }

  /** Forget the days before `from`. */
  prune(from: string): void {
    for (const [source, days] of this.files) {
      for (const day of days.keys()) if (day < from) days.delete(day);
      if (!days.size) this.files.delete(source);
    }
  }

  /** What every file spent from the day `from` on. */
  total(from: string): UsageTotal {
    const sum: UsageTotal = { tokens: 0, models: {} };
    for (const days of this.files.values())
      for (const [day, total] of days) {
        if (day < from) continue;
        sum.tokens += total.tokens;
        for (const [model, spent] of Object.entries(total.models)) addTokens(sum.models, model, spent);
      }
    return sum;
  }
}
