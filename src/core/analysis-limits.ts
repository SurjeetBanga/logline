// How many rows of each long section an analysis lists. Apart from log-analysis.ts, which the
// Logs panel's script should not bundle, so the panel can read these too.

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
