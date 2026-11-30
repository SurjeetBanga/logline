// How many rows of each long section an analysis lists, and the series it charts. Apart from log-analysis.ts,
// which the Logs panel's script should not bundle, so the panel can read these too.

/** How many patterns, error groups, and values of each field an analysis lists. */
export interface AnalysisLimits {
  patterns?: number;
  errorGroups?: number;
  values?: number;
  operations?: number;
}
/** What an analysis lists unless asked for more. */
export const ANALYSIS_DEFAULTS = { patterns: 20, errorGroups: 100, values: 5, operations: 10 } as const;
/** The most of each that a request may ask for. */
export const ANALYSIS_CAPS = { patterns: 200, errorGroups: 100, values: 50, operations: 50 } as const;
/** What the Analyze tab lists at first, and adds each time the reader asks for more. */
export const ANALYSIS_PAGES = { patterns: 20, errorGroups: 20, values: 5, operations: 10 } as const;

/** How a series sums up each bucket: how many logs match, or a numeric field's average, p95, or largest value. */
export type SeriesMeasure = 'count' | 'avg' | 'p95' | 'max';
/** A line to chart over time beside volume: the logs a search matches, or a numeric field of them. */
export interface SeriesSpec {
  id: string;
  query?: string;
  field?: string;
  measure: SeriesMeasure;
}
/** The most series one analysis charts. */
export const MAX_SERIES = 6;
const MEASURES: readonly unknown[] = ['count', 'avg', 'p95', 'max'];
const SERIES_FIELD = /^[A-Za-z_][A-Za-z0-9_.@-]*$/;

/**
 * The series of an untrusted request or saved state, at most `MAX_SERIES`: each with a short id, a search of at
 * most 500 characters, and a field name wherever its measure needs one. Any other is left out.
 */
export function parseSeries(value: unknown): SeriesSpec[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const series: SeriesSpec[] = [];
  for (const item of value.slice(0, MAX_SERIES)) {
    const { id, query, field, measure } = (item ?? {}) as Record<string, unknown>;
    if (typeof id !== 'string' || !id || id.length > 40 || series.some((spec) => spec.id === id)) continue;
    if (!MEASURES.includes(measure) || (query !== undefined && (typeof query !== 'string' || query.length > 500)))
      continue;
    const named = typeof field === 'string' && SERIES_FIELD.test(field);
    if (field !== undefined && !named) continue;
    if (measure !== 'count' && !named) continue;
    series.push({
      id,
      measure: measure as SeriesMeasure,
      ...(query ? { query: query as string } : {}),
      ...(named && measure !== 'count' ? { field: field as string } : {}),
    });
  }
  return series.length ? series : undefined;
}
