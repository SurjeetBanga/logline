// Computes the summary a search ends in, such as `| p95(durationMs) by service`: see stage.ts for what it may say.
import { percentile } from '../analysis-series';
import { timeRange } from '../log-analysis';
import type { LogEvent } from '../types';
import { getField, numberReader } from './query';
import { stageText, type AggregateFunction, type Stage } from './stage';

/** How much a summary tracks and returns, whatever the logs hold. */
export const AGGREGATE_LIMITS = {
  /** Groups counted at once; logs of any further group are counted as `untracked`. */
  tracked: 5000,
  /** Groups returned unless asked for more, and the most that can be asked for. */
  groups: 50,
  maxGroups: 200,
  /** Parts of the time range each listed group's values over time have. */
  buckets: 30,
  /** Characters of a group's value. */
  value: 200,
} as const;

export interface AggregateGroup {
  /** The value of each `by` field, in their order; empty for a summary without `by`. */
  values: string[];
  /** A value was cut to `AGGREGATE_LIMITS.value` characters. */
  truncated?: true;
  /** What the function gives, or null when no log had a number for it. */
  value: number | null;
  /** The logs it was computed from. */
  events: number;
  /**
   * The same function over each bucket of `series`, to six digits. A bucket without logs is 0 for `count` and
   * `sum`, and null for the others, where a chart has a gap.
   */
  buckets?: (number | null)[];
}

export interface AggregateResult {
  /** The stage as computed, and as text: `p95(durationMs) by service`. */
  stage: Stage & { text: string };
  /** Logs the filters match: `counted`, `lacking`, and `untracked` together. */
  matched: number;
  /** Logs in a group, listed or not. */
  counted: number;
  /** Logs left out because they lack a `by` field, or a number in the function's field. */
  lacking: number;
  /** How many matching logs lack each field; a log can lack several. Fields every log has are left out. */
  missing: { field: string; events: number }[];
  /** Highest value first, then most logs, then by name. */
  groups: AggregateGroup[];
  /** Different groups found; with `untracked`, at least this many. */
  totalGroups: number;
  /** Groups found beyond those listed, and their logs. */
  omitted?: { groups: number; events: number };
  /** Logs of groups beyond the `AGGREGATE_LIMITS.tracked` followed; the groups of the newest logs are followed first. */
  untracked?: number;
  /** The time range the groups' `buckets` divide into equal parts. */
  series?: {
    from: number;
    to: number;
    bucketMs: number;
    buckets: number;
    /** Logs of the listed groups that are in no bucket: without a time, or far outside the other logs' times. */
    outside: number;
  };
}

export interface AggregateOptions {
  from?: number;
  to?: number;
  /** Groups to return, at most `AGGREGATE_LIMITS.maxGroups`. */
  limit?: number;
  /** Whether to return the listed groups over time. */
  series?: boolean;
}

/** The running answer for one group, or for one bucket of it. */
interface Tally {
  events: number;
  /** The sum, or the lowest or highest value so far. */
  total: number;
  /** Every value, for a percentile. */
  numbers?: number[];
}
interface Group extends Tally {
  values: string[];
}

const PERCENTILES: Partial<Record<AggregateFunction, number>> = { p50: 0.5, p95: 0.95, p99: 0.99 };

const newTally = (fn: AggregateFunction): Tally => ({
  events: 0,
  total: 0,
  ...(PERCENTILES[fn] ? { numbers: [] } : {}),
});

function add(tally: Tally, fn: AggregateFunction, value: number): void {
  if (tally.numbers) tally.numbers.push(value);
  else if (fn === 'min') tally.total = tally.events ? Math.min(tally.total, value) : value;
  else if (fn === 'max') tally.total = tally.events ? Math.max(tally.total, value) : value;
  else tally.total += value;
  tally.events++;
}

function answer(tally: Tally, fn: AggregateFunction): number | null {
  if (fn === 'count') return tally.events;
  if (!tally.events) return null;
  if (fn === 'avg') return tally.total / tally.events;
  if (tally.numbers) return percentile(Float64Array.from(tally.numbers).sort(), PERCENTILES[fn]!);
  return tally.total;
}

/** Orders groups whose values rank the same, by their `by` values in turn. */
function byValues(a: Group, b: Group): number {
  const at = a.values.findIndex((value, index) => value !== b.values[index]);
  return at < 0 ? 0 : a.values[at] < b.values[at] ? -1 : 1;
}

/** Summarize events, oldest first, that a search's filters already chose. */
export function aggregateEvents(
  events: readonly LogEvent[],
  stage: Stage,
  { from, to, limit = AGGREGATE_LIMITS.groups, series = false }: AggregateOptions = {},
): AggregateResult {
  const { fn, field, by } = stage;
  const read = field === undefined ? undefined : numberReader([field]);
  const groups = new Map<string, { group: Group; index: number }>();
  // Each different value of a field has a number, and a group's key is its values' numbers: joining the values
  // themselves would copy long ones, such as messages, for every group.
  const numbered = by.map(() => new Map<string, number>());
  const missingBy = by.map(() => 0);
  let missingNumber = 0;
  let lacking = 0;
  let untracked = 0;
  // Which group each event is in, so the listed groups are charted without reading every event's fields again.
  const member = series ? new Int32Array(events.length).fill(-1) : undefined;
  const everything: Group = { ...newTally(fn), values: [] };
  if (!by.length) groups.set('', { group: everything, index: 0 });
  const values: string[] = [];
  // Newest first, so what the cap leaves out is the oldest.
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    let complete = true;
    for (let at = 0; at < by.length; at++) {
      const value = getField(event, by[at]);
      if (value === undefined || value === null) {
        missingBy[at]++;
        complete = false;
      } else values[at] = String(value);
    }
    const number = read ? read(event) : 0;
    if (number === undefined) {
      missingNumber++;
      complete = false;
    }
    if (!complete) {
      lacking++;
      continue;
    }
    let key = '';
    for (let at = 0; at < by.length; at++) {
      const known = numbered[at];
      let id = known.get(values[at]);
      if (id === undefined) known.set(values[at], (id = known.size));
      key += `${id},`;
    }
    let entry = groups.get(key);
    if (!entry) {
      if (groups.size >= AGGREGATE_LIMITS.tracked) {
        untracked++;
        continue;
      }
      entry = { group: { ...newTally(fn), values: [...values] }, index: groups.size };
      groups.set(key, entry);
    }
    add(entry.group, fn, number!);
    if (member) member[i] = entry.index;
  }
  const ranked = [...groups.values()]
    .map(({ group, index }) => ({ group, index, value: answer(group, fn) }))
    .sort(
      (a, b) =>
        (b.value ?? -Infinity) - (a.value ?? -Infinity) ||
        b.group.events - a.group.events ||
        byValues(a.group, b.group),
    );
  const listed = ranked.slice(0, Math.max(1, Math.min(AGGREGATE_LIMITS.maxGroups, Math.floor(limit))));
  const rest = ranked.slice(listed.length);
  const chart = member && chartGroups(events, member, listed, stage, { from, to });
  const missing = [
    ...by.map((name, at) => ({ field: name, events: missingBy[at] })),
    ...(field === undefined ? [] : [{ field, events: missingNumber }]),
  ].filter((entry) => entry.events);
  return {
    stage: { ...stage, text: stageText(stage) },
    matched: events.length,
    counted: events.length - lacking - untracked,
    lacking,
    missing,
    groups: listed.map(({ group, value }, at) => ({
      values: group.values.map((text) => text.slice(0, AGGREGATE_LIMITS.value)),
      ...(group.values.some((text) => text.length > AGGREGATE_LIMITS.value) ? { truncated: true as const } : {}),
      value,
      events: group.events,
      ...(chart?.lines[at] ? { buckets: chart.lines[at] } : {}),
    })),
    totalGroups: ranked.length,
    ...(rest.length
      ? { omitted: { groups: rest.length, events: rest.reduce((sum, { group }) => sum + group.events, 0) } }
      : {}),
    ...(untracked ? { untracked } : {}),
    ...(chart ? { series: chart.series } : {}),
  };
}

/** A charted value to six digits: 200 groups of 30 averages in full would be over 100 KiB. */
const rounded = (value: number | null) => value && Number(value.toPrecision(6));

/** The listed groups over equal buckets of the events' time range; undefined when no event has a time. */
function chartGroups(
  events: readonly LogEvent[],
  member: Int32Array,
  listed: readonly { group: Group; index: number }[],
  { fn, field }: Stage,
  range: { from?: number; to?: number },
): { lines: (number | null)[][]; series: NonNullable<AggregateResult['series']> } | undefined {
  const { from, to } = timeRange(events, range);
  if (from === undefined || to === undefined) return undefined;
  const count = AGGREGATE_LIMITS.buckets;
  const bucketMs = Math.max(1, (to - from) / count);
  const read = field === undefined ? undefined : numberReader([field]);
  const tallies = listed.map(() => Array.from({ length: count }, () => newTally(fn)));
  const line = new Map(listed.map(({ index }, at) => [index, tallies[at]]));
  let outside = 0;
  for (let i = 0; i < events.length; i++) {
    const buckets = line.get(member[i]);
    if (!buckets) continue;
    const time = events[i].timestampMs;
    if (time === undefined || !(time >= from && time <= to)) {
      outside++;
      continue;
    }
    const bucket = Math.min(count - 1, Math.floor((time - from) / bucketMs));
    add(buckets[bucket], fn, read ? read(events[i])! : 0);
  }
  return {
    lines: tallies.map((buckets) => buckets.map((tally) => rounded(fn === 'sum' ? tally.total : answer(tally, fn)))),
    series: { from, to, bucketMs, buckets: count, outside },
  };
}
