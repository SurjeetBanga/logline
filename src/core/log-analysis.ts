import { createContrast, type Contrast, type ContrastTotals } from './analysis-contrast';
import { createRequestTracker, type OperationStat } from './analysis-requests';
import { findGaps, type LogGap } from './analysis-gaps';
import { ANALYSIS_DEFAULTS, type AnalysisLimits } from './analysis-limits';
import { createSeries, flagAnomalies, percentile, type SeriesResult, type SeriesSpec } from './analysis-series';
import { maskVariables } from './mask-variables';
import { extractExceptions } from './errors/exceptions';
import { canonicalField, numberReader } from './query/query';
import type { LogEvent } from './types';

export type { Contrast, ContrastItem } from './analysis-contrast';
export type { LogGap } from './analysis-gaps';
export type { AnalysisLimits } from './analysis-limits';
export type { OperationStat } from './analysis-requests';
export type { SeriesResult, SeriesSpec } from './analysis-series';

interface AnalysisOptions {
  from?: number;
  to?: number;
  /**
   * How many patterns, error groups, and values of each field to list; `ANALYSIS_DEFAULTS` for any not given.
   * With limits, the result also counts what they leave out, for a reader who can ask for more.
   */
  limits?: AnalysisLimits;
  /** Contrast the events in this window with the rest, rather than the errors. */
  focus?: { from: number; to: number };
  /** Searches and numeric fields to chart over the same buckets as volume. */
  series?: SeriesSpec[];
  /** Answers a series search's `changed:true`, as for the Logs search. */
  changed?: (event: LogEvent) => boolean;
}

export interface ErrorGroup {
  /** `message` is the first occurrence; `pattern` shows its variable parts as `*`. */
  key: string;
  message: string;
  pattern?: string;
  count: number;
  first?: number;
  last?: number;
  sampleIds: number[];
  location?: string;
  /** Occurrences over the analysed range, in equal buckets. */
  trend?: number[];
  /** First seen in the last quarter of the range. */
  isNew?: boolean;
  /** A search that finds this group's events, when its message has enough literal text. */
  query?: string;
  /** The source every one of the group's events came from; none when they came from several. */
  serverId?: string;
}
export interface LogPattern {
  key: string;
  message: string;
  pattern?: string;
  level: string;
  count: number;
  first?: number;
  last?: number;
  sampleIds: number[];
  trend: number[];
  isNew?: boolean;
  query?: string;
}
/** The most common values of one field, like a facet in Datadog or Kibana. */
export interface FieldValues {
  field: string;
  label: string;
  total: number;
  values: { value: string; label?: string; count: number }[];
  /** How many different values the field has, of which `values` lists the most common. */
  distinct?: number;
}
export interface AnalysisSummary {
  events: number;
  errors: number;
  sources: number;
  latency?: { p50: number; p95: number; p99: number; count: number };
  /** Events whose timestamps lie far outside the rest, left out of the time charts. */
  outside: number;
}
export interface AnalysisResult {
  rate: { bucket: number; count: number; anomalous: boolean }[];
  errors: { bucket: number; count: number; anomalous: boolean }[];
  /** Warnings per bucket, apart from errors, so volume can be shown by level. */
  warnings?: { bucket: number; count: number }[];
  latency: { bucket: number; average: number; p95: number; count: number; anomalous: boolean }[];
  statusCodes: { code: string; count: number }[];
  errorGroups: ErrorGroup[];
  patterns: LogPattern[];
  range: { from?: number; to?: number };
  summary?: AnalysisSummary;
  topValues?: FieldValues[];
  /** How many patterns, error groups, and request operations there are, beyond those listed. */
  totals?: { patterns: number; errorGroups: number; newErrorGroups: number; operations: number };
  /** Request operations such as `GET /orders/*`, with the most request time first; left out when there are none. */
  operations?: OperationStat[];
  /** The longest silences between logs in the range, longest first; left out when there are none. */
  gaps?: LogGap[];
  /** Field values far more common among the errors, or in the focus window, than in the rest; left out when none is. */
  contrast?: Contrast;
  /** The series asked for, in their order; left out when none was. */
  series?: SeriesResult[];
}

const TREND_BUCKETS = 10;

// A handful of events with a wildly different clock (a plain line stamped on
// arrival among replayed logs, an epoch-zero field) would otherwise stretch
// the time axis until every real event lands in one bar. Trim them when they
// alone account for most of the span.
export function timeRange(
  events: readonly LogEvent[],
  options: { from?: number; to?: number },
  times?: Float64Array,
): { from?: number; to?: number } {
  if (options.from !== undefined && options.to !== undefined) return { from: options.from, to: options.to };
  times ??= sortedTimes(events);
  if (!times.length) return { from: options.from, to: options.to };
  let low = times[0];
  let high = times[times.length - 1];
  const trim = Math.floor(times.length * 0.005);
  if (trim > 0) {
    const trimmedLow = times[trim];
    const trimmedHigh = times[times.length - 1 - trim];
    if (trimmedHigh - trimmedLow < (high - low) / 2) {
      // Keep the real edges of the range; only far-away times are left out.
      const margin = Math.max(1000, (trimmedHigh - trimmedLow) * 0.1);
      low = times.find((time) => time >= trimmedLow - margin)!;
      let last = times.length - 1;
      while (times[last] > trimmedHigh + margin) last--;
      high = times[last];
    }
  }
  return { from: options.from ?? low, to: options.to ?? high };
}

/** The events' timestamps, in ascending order. */
function sortedTimes(events: readonly LogEvent[]): Float64Array {
  const finite: number[] = [];
  for (const event of events) {
    const time = event.timestampMs;
    if (time !== undefined && Number.isFinite(time)) finite.push(time);
  }
  // A typed array sorts numbers natively, without calling a comparator per comparison.
  return Float64Array.from(finite).sort();
}

// Strips volatile substrings (ids, numbers, paths) so structurally identical log lines
// collapse to the same template regardless of the specific values they carry.
export function normalizeMessage(message: string): string {
  return maskVariables(message, '<id>', '<n>', '<path>').toLowerCase();
}

// Analysis runs again on every refresh, over mostly the same retained events. Each event's
// template is remembered with the event itself, so it is released when the event is.
const eventTemplates = new WeakMap<LogEvent, string>();

/** Events whose message has whitespace its template collapses, so a search for them matches any whitespace. */
const spacedEvents = new WeakSet<LogEvent>();

/** The normalized template of an event's message, `message` being the event's own first line. */
function eventTemplate(event: LogEvent, message: string): string {
  let template = eventTemplates.get(event);
  if (template === undefined) {
    template = normalizeMessage(message);
    eventTemplates.set(event, template);
    if (irregularSpace(message)) spacedEvents.add(event);
  }
  return template;
}

/** Whether a message has whitespace its template collapses: a run of it, or a tab. */
export function irregularSpace(message: string): boolean {
  return /\s\s|[^\S ]/.test(message);
}

/** A message's first line, without copying a message that has only one. */
function firstLine(message: string): string {
  return message.includes('\n') ? message.split(/\r?\n/, 1)[0] : message;
}

/** A pattern as people read it, `POST * completed`: the message with its variable parts starred. */
export function patternText(message: string): string {
  return maskVariables(message, '*', '*', '*').replace(/\*(?:\s*\*)+/g, '*');
}

/**
 * A search for a normalized template: each literal run between its placeholders, in the message. A template has its
 * whitespace collapsed, so when `spaced`, because a message it came from has a run of spaces or a tab, as between
 * the tool and the command of an agent's tool call, a run of words matches them with any whitespace between.
 */
export function templateQuery(template: string, spaced = false): string | undefined {
  const literals = [
    ...new Set(
      template
        .split(/<(?:n|id|path)>/)
        .map((part) => part.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ''))
        .filter((part) => part.length >= 3),
    ),
  ]
    .sort((a, b) => b.length - a.length)
    .slice(0, 4);
  if (literals.join('').length < 4) return undefined;
  // In template order, so the search reads like the message.
  return literals
    .sort((a, b) => template.indexOf(a) - template.indexOf(b))
    .map((part) => `message:${spaced && part.includes(' ') ? spacedPattern(part) : JSON.stringify(part)}`)
    .join(' ');
}

/** A run of words as a regular expression that allows any whitespace between them. */
function spacedPattern(part: string): string {
  const words = part.split(/ +/).map((word) =>
    // A quote would open a quoted term in the search box, so it is written as its code.
    word.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replaceAll('"', '\\x22'),
  );
  return `/${words.join('\\s+')}/i`;
}

/** The most templates a group's search lists, one search each, before it searches for its first alone. */
const MAX_GROUP_TEMPLATES = 4;

/** A search for the logs of any of a group's templates, the first being its example's. */
function groupQuery(templates: string[], spaced: boolean): string | undefined {
  if (templates.length > MAX_GROUP_TEMPLATES) return templateQuery(templates[0], spaced);
  const queries = templates.map((template) => templateQuery(template, spaced)).filter((query) => query !== undefined);
  return queries.length ? queries.join(' OR ') : undefined;
}

// Groups errors by exception type + originating stack frame when a stack trace is
// available, so the same exception thrown from different call sites doesn't collapse
// into one bucket, and interpolated data in the message text doesn't split one bucket
// into many. Falls back to the normalized message when there's no stack to anchor on.
function errorFingerprint(event: LogEvent, message: string): { key: string; location?: string } {
  const block = extractExceptions(event)[0];
  const frame = block?.lines.find((line) => line.source)?.source;
  if (block && frame) {
    const type = normalizeMessage(block.title.split(':', 1)[0] || block.title);
    const location = `${frame.file}:${frame.line}`;
    return { key: `${type}@${location}`, location };
  }
  return { key: eventTemplate(event, message) };
}

// The status and duration fields, with their aliases resolved once: they are read for every event analysed.
export const statusOf = numberReader(['statusCode', 'status']);
export const durationOf = numberReader(['durationMs', 'duration']);

/** An event Analyze counts as an error: logged at error or fatal, or with an HTTP status of 500 or more. */
export function isErrorEvent(event: LogEvent, status?: number): boolean {
  if (['error', 'fatal'].includes(String(event.level).toLowerCase())) return true;
  status ??= statusOf(event);
  return status !== undefined && status >= 500;
}

/** Which of `buckets` equal parts of the range a time falls in, or -1 outside it. */
function bucketOf(time: number | undefined, from: number | undefined, to: number | undefined, buckets: number): number {
  if (from === undefined || to === undefined) return 0;
  if (time === undefined || !Number.isFinite(time)) return 0;
  if (time < from || time > to) return -1;
  return Math.min(buckets - 1, Math.floor((time - from) / Math.max(1, (to - from) / buckets)));
}

// Recent enough to be news: first seen in the last quarter of a range long
// enough for "earlier" to mean something.
function firstSeenLate(first: number | undefined, from: number | undefined, to: number | undefined): boolean {
  return (
    first !== undefined &&
    from !== undefined &&
    to !== undefined &&
    to - from >= 60000 &&
    first >= from + (to - from) * 0.75
  );
}

function track(group: { first?: number; last?: number; sampleIds: number[]; count: number }, event: LogEvent): void {
  group.count++;
  if (group.sampleIds.length < 5) group.sampleIds.push(event.id);
  if (event.timestampMs !== undefined) {
    group.first = group.first === undefined ? event.timestampMs : Math.min(group.first, event.timestampMs);
    group.last = Math.max(group.last ?? event.timestampMs, event.timestampMs);
  }
}

export function groupErrors(events: LogEvent[], options: AnalysisOptions = {}, limit = 100): ErrorGroup[] {
  return errorGroupList(events, options, limit).groups;
}

/** The `limit` largest error groups, and how many there are in all. */
function errorGroupList(events: LogEvent[], options: AnalysisOptions, limit: number) {
  const { from, to } = timeRange(events, options);
  const groups = new Map<string, ErrorGroup>();
  // The same error is often logged both with and without its stack. Plain
  // occurrences join the stack group with the same message when exactly one exists.
  const byMessage = new Map<string, Set<string>>();
  // The templates of each group's messages, which differ in a group keyed by its stack, and the groups with a
  // message whose whitespace its template collapses: both shape the group's search.
  const templates = new Map<string, Set<string>>();
  const spaced = new Set<string>();
  // The one source each group's events came from so far, or null once they came from two.
  const sources = new Map<string, string | null>();
  const addSource = (key: string, source: string | null | undefined) => {
    const known = sources.get(key);
    sources.set(key, known === undefined || known === source ? (source ?? null) : null);
  };
  for (const event of events) {
    const message = firstLine(String(event.message ?? event.raw ?? ''));
    if (!message || !isErrorEvent(event)) continue;
    const { key, location } = errorFingerprint(event, message);
    addSource(key, event.serverId);
    const group = groups.get(key) ?? {
      key,
      message,
      count: 0,
      sampleIds: [],
      location,
      trend: Array<number>(TREND_BUCKETS).fill(0),
    };
    track(group, event);
    const bucket = bucketOf(event.timestampMs, from, to, TREND_BUCKETS);
    if (bucket >= 0) group.trend![bucket]++;
    groups.set(key, group);
    const normalized = eventTemplate(event, message);
    if (spacedEvents.has(event)) spaced.add(key);
    const shapes = templates.get(key);
    if (!shapes) templates.set(key, new Set([normalized]));
    else if (shapes.size <= MAX_GROUP_TEMPLATES) shapes.add(normalized);
    if (location) {
      const keys = byMessage.get(normalized) ?? new Set();
      keys.add(key);
      byMessage.set(normalized, keys);
    }
  }
  for (const [key, group] of groups) {
    if (group.location) continue;
    const owners = byMessage.get(key);
    if (owners?.size !== 1) continue;
    const owner = groups.get([...owners][0])!;
    owner.count += group.count;
    owner.sampleIds = [...owner.sampleIds, ...group.sampleIds].sort((a, b) => a - b).slice(0, 5);
    if (group.first !== undefined) owner.first = Math.min(owner.first ?? group.first, group.first);
    if (group.last !== undefined) owner.last = Math.max(owner.last ?? group.last, group.last);
    owner.trend = owner.trend!.map((value, index) => value + group.trend![index]);
    if (spaced.has(key)) spaced.add(owner.key);
    addSource(owner.key, sources.get(key));
    groups.delete(key);
  }
  let fresh = 0;
  for (const group of groups.values()) if (firstSeenLate(group.first, from, to)) fresh++;
  return {
    total: groups.size,
    fresh,
    groups: [...groups.values()]
      .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
      .slice(0, limit)
      .map((group) => ({
        ...group,
        pattern: patternText(group.message),
        isNew: firstSeenLate(group.first, from, to),
        query: groupQuery([...templates.get(group.key)!], spaced.has(group.key)),
        ...(sources.get(group.key) ? { serverId: sources.get(group.key)! } : {}),
      })),
  };
}

// Groups every retained event (any level) by its normalized message template, with a
// coarse volume trend per template, so recurring shapes stand out without requiring a
// query - the same idea as Grafana's log-pattern view or Splunk's Patterns tab.
export function findPatterns(
  events: LogEvent[],
  options: AnalysisOptions = {},
  trendBuckets = TREND_BUCKETS,
  limit = 20,
): LogPattern[] {
  return patternList(events, options, trendBuckets, limit).patterns;
}

/** The `limit` most common patterns, and how many there are in all. */
function patternList(events: LogEvent[], options: AnalysisOptions, trendBuckets: number, limit: number) {
  const { from, to } = timeRange(events, options);
  const groups = new Map<string, LogPattern>();
  const spaced = new Set<string>();
  for (const event of events) {
    const message = firstLine(String(event.message ?? event.raw ?? ''));
    if (!message) continue;
    const key = eventTemplate(event, message);
    if (spacedEvents.has(event)) spaced.add(key);
    const pattern: LogPattern = groups.get(key) ?? {
      key,
      message,
      level: String(event.level ?? ''),
      count: 0,
      sampleIds: [],
      trend: Array<number>(trendBuckets).fill(0),
    };
    track(pattern, event);
    const bucket = bucketOf(event.timestampMs, from, to, trendBuckets);
    if (bucket >= 0) pattern.trend[bucket]++;
    groups.set(key, pattern);
  }
  return {
    total: groups.size,
    patterns: [...groups.values()]
      .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
      .slice(0, limit)
      .map((pattern) => ({
        ...pattern,
        pattern: patternText(pattern.message),
        isNew: firstSeenLate(pattern.first, from, to),
        query: templateQuery(pattern.key, spaced.has(pattern.key)),
      })),
  };
}

const FACET_PREFERRED = [
  'service',
  'path',
  'method',
  'host',
  'logger',
  'environment',
  'region',
  'version',
  'container',
  'pod',
];
/** Fields no breakdown looks at: the level and message, ids, durations, and times. */
const FACET_SKIPPED = new Set([
  'level',
  'message',
  'timestamp',
  'status',
  'durationms',
  'traceid',
  'spanid',
  'parentspanid',
  'requestid',
]);

// Fields worth breaking the results down by: present on enough events, with
// a few repeated values rather than one value per event (ids) or prose.
function facetFields(events: LogEvent[]): string[] {
  const step = Math.max(1, Math.floor(events.length / 2000));
  const seen = new Map<string, { present: number; values: Set<string>; long: boolean }>();
  let sampled = 0;
  for (let index = 0; index < events.length; index += step) {
    sampled++;
    const fields = events[index].fields;
    for (const key in fields) {
      if (!Object.hasOwn(fields, key)) continue;
      const value = fields[key];
      const entry = seen.get(key) ?? { present: 0, values: new Set(), long: false };
      entry.present++;
      if (entry.values.size <= 200) entry.values.add(String(value));
      if (typeof value === 'string' && value.length > 80) entry.long = true;
      seen.set(key, entry);
    }
  }
  const keys = [...seen.keys()];
  const candidates = keys.filter((key) => {
    const entry = seen.get(key)!;
    if (skippedField(key) || entry.long) return false;
    if (entry.present < sampled * 0.2 || entry.values.size < 2) return false;
    // Mostly distinct values are identifiers, not categories.
    if (entry.values.size > 50 && entry.values.size > entry.present * 0.2) return false;
    // A nested value also appears under its bare name; keep one of the two.
    return !(key.includes('.') && keys.includes(key.slice(key.lastIndexOf('.') + 1)));
  });
  const rank = (key: string) => {
    const preferred = FACET_PREFERRED.indexOf(canonicalField(key).toLowerCase());
    return preferred >= 0 ? preferred : FACET_PREFERRED.length;
  };
  const chosen: string[] = [];
  const canonicals = new Set<string>();
  for (const key of candidates.sort(
    (a, b) => rank(a) - rank(b) || seen.get(b)!.present - seen.get(a)!.present || a.localeCompare(b),
  )) {
    if (canonicals.has(canonicalField(key))) continue;
    canonicals.add(canonicalField(key));
    chosen.push(key);
    if (chosen.length === 4) break;
  }
  return chosen;
}

/** Whether `a` ranks above `b`: more often, then alphabetically. */
const ranksAbove = (a: [string, number], b: [string, number]) =>
  a[1] > b[1] || (a[1] === b[1] && a[0].localeCompare(b[0]) < 0);

/**
 * The `limit` most frequent values, most frequent first and ties alphabetical: the same as sorting them all and
 * taking the first `limit`, without sorting a field's every value when most of them are near-unique.
 */
export function topCounts(counts: Map<string, number>, limit: number): [string, number][] {
  const top: [string, number][] = [];
  if (limit <= 0) return top;
  for (const entry of counts) {
    if (top.length === limit) {
      if (!ranksAbove(entry, top[limit - 1])) continue;
      top.pop();
    }
    let at = top.length;
    while (at > 0 && ranksAbove(entry, top[at - 1])) at--;
    top.splice(at, 0, entry);
  }
  return top;
}

/** Whether no breakdown looks at a field, such as an id or a time. */
function skippedField(key: string): boolean {
  const canonical = canonicalField(key).toLowerCase();
  return FACET_SKIPPED.has(canonical) || canonical.endsWith('.time');
}

/** The most common values of the fields worth breaking down; `all` gets every value's count of each. */
function topValues(
  events: LogEvent[],
  limit: number,
  counted: boolean,
  all: ContrastTotals['facets'] = [],
): FieldValues[] {
  const facets: FieldValues[] = [];
  const sources = new Map<string, { label: string; count: number }>();
  for (const event of events) {
    if (event.serverId === undefined) continue;
    const entry = sources.get(event.serverId) ?? { label: event.server ?? event.serverId, count: 0 };
    entry.count++;
    sources.set(event.serverId, entry);
  }
  if (sources.size > 1) {
    all.push({
      field: 'serverId',
      label: 'Source',
      counts: new Map([...sources].map(([id, entry]) => [id, entry.count])),
      labels: new Map([...sources].map(([id, entry]) => [id, entry.label])),
    });
    facets.push({
      field: 'serverId',
      label: 'Source',
      total: [...sources.values()].reduce((sum, item) => sum + item.count, 0),
      values: [...sources]
        .sort((a, b) => b[1].count - a[1].count)
        .slice(0, limit)
        .map(([value, { label, count }]) => ({ value, label, count })),
      ...(counted ? { distinct: sources.size } : {}),
    });
  }
  for (const field of facetFields(events)) {
    const counts = new Map<string, number>();
    let total = 0;
    for (const event of events) {
      const fields = event.fields;
      if (!fields || !Object.hasOwn(fields, field)) continue;
      const value = String(fields[field]);
      total++;
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    all.push({ field, label: field, counts });
    facets.push({
      field,
      label: field,
      total,
      values: topCounts(counts, limit).map(([value, count]) => ({ value, count })),
      ...(counted ? { distinct: counts.size } : {}),
    });
  }
  return facets;
}

export function analyzeEvents(events: LogEvent[], options: AnalysisOptions = {}): AnalysisResult {
  // Sorted once, for the range and for the silences in it.
  const times = sortedTimes(events);
  const { from, to } = timeRange(events, options, times);
  const rate = Array.from({ length: 30 }, (_, bucket) => ({ bucket, count: 0 }));
  const errors = Array.from({ length: 30 }, (_, bucket) => ({ bucket, count: 0 }));
  const warnings = Array.from({ length: 30 }, (_, bucket) => ({ bucket, count: 0 }));
  const latencyBuckets = Array.from({ length: 30 }, () => [] as number[]);
  const latencies: number[] = [];
  const status = new Map<string, number>();
  const sources = new Set<string>();
  const requests = createRequestTracker();
  const contrast = createContrast(options.focus);
  const series = createSeries(options.series, 30, options.changed);
  let errorCount = 0;
  let outside = 0;
  for (const event of events) {
    const code = statusOf(event);
    const error = isErrorEvent(event, code);
    const latency = durationOf(event);
    if (error) errorCount++;
    if (latency !== undefined) latencies.push(latency);
    if (code !== undefined) {
      const key = String(code);
      status.set(key, (status.get(key) ?? 0) + 1);
    }
    if (event.serverId !== undefined) sources.add(event.serverId);
    const index = bucketOf(event.timestampMs, from, to, 30);
    contrast.add(event, error, requests.add(event, error, code, latency));
    if (index < 0) {
      outside++;
      continue;
    }
    rate[index].count++;
    series?.add(event, index);
    if (error) errors[index].count++;
    else if (event.level === 'warn' || event.level === 'warning') warnings[index].count++;
    if (latency !== undefined) latencyBuckets[index].push(latency);
  }
  const latency = latencyBuckets.map((bucketValues, bucket) => {
    const values = Float64Array.from(bucketValues).sort();
    const average = values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
    return { bucket, average, p95: values.length ? percentile(values, 0.95) : 0, count: values.length };
  });
  const sortedLatencies = Float64Array.from(latencies).sort();
  const rateAnomalies = flagAnomalies(rate.map((item) => item.count));
  const errorAnomalies = flagAnomalies(errors.map((item) => item.count));
  const latencyAnomalies = flagAnomalies(latency.map((item) => item.average));
  const limits = {
    patterns: options.limits?.patterns ?? ANALYSIS_DEFAULTS.patterns,
    errorGroups: options.limits?.errorGroups ?? ANALYSIS_DEFAULTS.errorGroups,
    values: options.limits?.values ?? ANALYSIS_DEFAULTS.values,
    operations: options.limits?.operations ?? ANALYSIS_DEFAULTS.operations,
  };
  const operations = requests.result(limits.operations);
  const errorGroups = errorGroupList(events, { from, to }, limits.errorGroups);
  const gaps = findGaps(times, from, to);
  const patterns = patternList(events, { from, to }, TREND_BUCKETS, limits.patterns);
  const facets: ContrastTotals['facets'] = [];
  const values = topValues(events, limits.values, !!options.limits, facets);
  const contrasted = contrast.result(events, { facets, operation: requests.count, skip: skippedField });
  return {
    rate: rate.map((item, index) => ({ ...item, anomalous: rateAnomalies[index] })),
    errors: errors.map((item, index) => ({ ...item, anomalous: errorAnomalies[index] })),
    warnings,
    latency: latency.map((item, index) => ({ ...item, anomalous: latencyAnomalies[index] })),
    statusCodes: [...status.entries()].sort((a, b) => b[1] - a[1]).map(([code, count]) => ({ code, count })),
    errorGroups: errorGroups.groups,
    patterns: patterns.patterns,
    range: { from, to },
    summary: {
      events: events.length,
      errors: errorCount,
      sources: sources.size,
      outside,
      ...(latencies.length
        ? {
            latency: {
              p50: percentile(sortedLatencies, 0.5),
              p95: percentile(sortedLatencies, 0.95),
              p99: percentile(sortedLatencies, 0.99),
              count: latencies.length,
            },
          }
        : {}),
    },
    topValues: values,
    ...(options.limits
      ? {
          totals: {
            patterns: patterns.total,
            errorGroups: errorGroups.total,
            newErrorGroups: errorGroups.fresh,
            operations: operations.total,
          },
        }
      : {}),
    ...(gaps.length ? { gaps } : {}),
    ...(operations.operations.length ? { operations: operations.operations } : {}),
    ...(contrasted ? { contrast: contrasted } : {}),
    ...(series ? { series: series.result() } : {}),
  };
}
