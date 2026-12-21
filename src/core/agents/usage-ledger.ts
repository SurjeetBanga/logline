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

/** What usage is read back for: how far, and the day of the month a billing cycle starts, 1 to 28. */
export interface UsageWindow {
  history: UsageHistory;
  monthStart: number;
}

/** The periods usage is added up over, in the order they show. */
export type UsagePeriod = 'today' | 'week' | 'month' | '30days';
export function usagePeriods(history: UsageHistory): UsagePeriod[] {
  if (history === 'today') return ['today'];
  return history === 'month' ? ['today', 'week', 'month'] : ['today', 'week', 'month', '30days'];
}

/** The first day of a period: for the month, the last day a billing cycle started. */
export function periodStart(period: UsagePeriod, now: number, monthStart: number): string {
  if (period === 'today') return dayKey(now);
  if (period !== 'month') return dayBefore(now, period === 'week' ? 6 : 29);
  const date = new Date(now);
  const month = date.getDate() >= monthStart ? date.getMonth() : date.getMonth() - 1;
  return dayKey(new Date(date.getFullYear(), month, monthStart, 12).getTime());
}

/** The first day that any period of the window covers. */
export function windowStart({ history, monthStart }: UsageWindow, now: number): string {
  return usagePeriods(history)
    .map((period) => periodStart(period, now, monthStart))
    .reduce((first, day) => (day < first ? day : first));
}

/** The periods as the hover and the Agents view name them. */
export const PERIOD_TITLES: Record<UsagePeriod, string> = {
  today: 'Today',
  week: '7 days',
  month: 'This month',
  '30days': '30 days',
};

/** A period and its first day. */
export interface UsageSpan {
  period: UsagePeriod;
  from: string;
}
/** Today and the periods up to it, as days of the time zone usage is read in. */
export interface UsageCalendar {
  today: string;
  spans: UsageSpan[];
}
export function usageCalendar({ history, monthStart }: UsageWindow, now: number): UsageCalendar {
  return {
    today: dayKey(now),
    spans: usagePeriods(history).map((period) => ({ period, from: periodStart(period, now, monthStart) })),
  };
}

/** What is still to be read: the time of the newest file that is not read yet, and the share that is, 0 to 1. */
export interface UsageReading {
  newest: number;
  share: number;
}
/** What was spent over each period, without the ones whose files are not all read yet. */
export type PeriodTotals = Partial<Record<UsagePeriod, UsageTotal>>;

/** Add the days up over each period of the window. Today is always given, as its files are read first. */
export function periodTotals(
  days: DayTotals,
  { history, monthStart }: UsageWindow,
  now: number,
  reading?: UsageReading,
): PeriodTotals {
  const totals: PeriodTotals = {};
  for (const period of usagePeriods(history)) {
    const from = periodStart(period, now, monthStart);
    if (period !== 'today' && reading && reading.newest >= dayStart(from)) continue;
    const sum: UsageTotal = { tokens: 0, models: {} };
    for (const [day, total] of Object.entries(days)) if (day >= from) addTotal(sum, total);
    totals[period] = sum;
  }
  return totals;
}

function addTotal(sum: UsageTotal, total: UsageTotal): void {
  sum.tokens += total.tokens;
  for (const [model, spent] of Object.entries(total.models)) addTokens(sum.models, model, spent);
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
    for (const days of this.files.values()) for (const [day, total] of days) if (day >= from) addTotal(sum, total);
    return sum;
  }

  /** What every file spent, by day. */
  byDay(): DayTotals {
    const sums: DayTotals = {};
    for (const days of this.files.values())
      for (const [day, total] of days) addTotal((sums[day] ??= { tokens: 0, models: {} }), total);
    return sums;
  }
}
