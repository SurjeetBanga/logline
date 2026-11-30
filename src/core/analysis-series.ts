import type { SeriesMeasure, SeriesSpec } from './analysis-limits';
import { matchesQuery, numberReader, type ParsedQuery } from './query/query';
import { isRelative, parseSearch } from './store/search-plan';
import type { LogEvent } from './types';

export type { SeriesSpec } from './analysis-limits';

/** One series over the analysis's time buckets, aligned with `rate`. */
export interface SeriesResult {
  id: string;
  /** The count, or the field's average, p95, or largest value, in each bucket; 0 where it has none. */
  buckets: number[];
  anomalous: boolean[];
  /** For a field's measure: how many values each bucket had, so a chart can leave out those with none. */
  counts?: number[];
  /** Why the series's search could not be read; its buckets are then empty. */
  error?: string;
}

// Flags buckets whose value is a clear outlier against the series' own mean/stddev.
// Deliberately only flags spikes (not dips) and requires a minimum absolute count,
// so quiet or near-constant series don't get flagged on statistical noise.
export function flagAnomalies(values: number[]): boolean[] {
  const mean = values.reduce((sum, value) => sum + value, 0) / (values.length || 1);
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length || 1);
  const stddev = Math.sqrt(variance);
  const threshold = mean + Math.max(stddev * 2.5, mean * 0.5, 1);
  return values.map((value) => value >= 3 && value > threshold);
}

export function percentile(sorted: ArrayLike<number>, share: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
}

interface Tracked {
  id: string;
  measure: SeriesMeasure;
  /** The search, parsed once; undefined matches every log. */
  query?: ParsedQuery;
  read?: (event: LogEvent) => number | undefined;
  error?: string;
  counts: number[];
  /** The running sum or largest value of each bucket, or every value for a p95. */
  totals: number[];
  values: number[][];
}

/**
 * Counts what each series measures, an event at a time, in the analysis's own pass over the events. Each search is
 * parsed once, as the Logs search box's is, so a series matches exactly what Logs shows for it. Undefined when there
 * is no series, so an analysis without any pays nothing per event.
 */
export function createSeries(
  specs: SeriesSpec[] | undefined,
  buckets: number,
  /** Answers `changed:true`, as for the Logs search. */
  changed?: (event: LogEvent) => boolean,
) {
  if (!specs?.length) return undefined;
  let now: number | undefined;
  const tracked: Tracked[] = specs.map(({ id, query, field, measure }) => {
    const entry: Tracked = {
      id,
      measure,
      counts: Array<number>(buckets).fill(0),
      totals: Array<number>(buckets).fill(measure === 'max' ? -Infinity : 0),
      values: measure === 'p95' ? Array.from({ length: buckets }, () => []) : [],
    };
    try {
      const parsed = parseSearch(query ?? '').parsed;
      if (parsed.length) entry.query = parsed;
      if (isRelative(parsed)) now = Date.now();
    } catch (error) {
      entry.error = error instanceof Error ? error.message : String(error);
    }
    if (field && measure !== 'count') entry.read = numberReader([field]);
    return entry;
  });
  const live = tracked.filter((entry) => !entry.error);

  /** An event in bucket `index` of the range. */
  function add(event: LogEvent, index: number): void {
    for (const entry of live) {
      if (entry.query && !matchesQuery(event, entry.query, now, changed)) continue;
      if (!entry.read) {
        entry.counts[index]++;
        continue;
      }
      const value = entry.read(event);
      if (value === undefined) continue;
      entry.counts[index]++;
      if (entry.measure === 'p95') entry.values[index].push(value);
      else if (entry.measure === 'max') entry.totals[index] = Math.max(entry.totals[index], value);
      else entry.totals[index] += value;
    }
  }

  function result(): SeriesResult[] {
    return tracked.map(({ id, measure, counts, totals, values, error }) => {
      const sums = counts.map((n, index) => {
        if (measure === 'count') return n;
        if (!n) return 0;
        if (measure === 'avg') return totals[index] / n;
        if (measure === 'max') return totals[index];
        return percentile(Float64Array.from(values[index]).sort(), 0.95);
      });
      return {
        id,
        buckets: sums,
        anomalous: flagAnomalies(sums),
        ...(measure === 'count' ? {} : { counts }),
        ...(error ? { error } : {}),
      };
    });
  }

  return { add, result };
}
