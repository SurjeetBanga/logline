// What the Logs panel itself may say for usage counts: which tab it shows, how that tab was opened, and what was done
// in Analyze or to its rows. Kept apart from the usage schema so the panel can name them without bundling what the schema imports.

/** The panel's tabs, as `ViewName` in the webview names them. */
export const PANEL_VIEWS = [
  'logs',
  'analysis',
  'compare',
  'traces',
  'metrics',
  'aiCalls',
  'doctor',
  'connection',
] as const;
export type PanelView = (typeof PANEL_VIEWS)[number];

/**
 * How a tab came to be shown: its tab, reopened where the panel was left, charting a search from the search box or an
 * open event, the guide's Show me, or anything else, such as a link in another view or a command.
 */
export const VIEW_SOURCES = ['tab', 'restored', 'search', 'inspector', 'guide', 'other'] as const;
export type ViewSource = (typeof VIEW_SOURCES)[number];

/** Things done in Analyze that the panel handles on its own, so only it can count them. */
export const ANALYZE_ACTIONS = [
  'analyze_drill',
  'analyze_requests',
  'analyze_zoom',
  'analyze_contrast',
  'analyze_more',
  'analyze_trace',
  'analyze_series',
] as const;
export type AnalyzeAction = (typeof ANALYZE_ACTIONS)[number];

/** The AI tab's sections, counted when chosen in its rail. */
export const AI_SECTION_ACTIONS = ['ai_fixes', 'ai_sharing', 'ai_sessions', 'ai_calls'] as const;

/** The views of received spans, counted when chosen. */
export const TRACE_VIEW_ACTIONS = ['service_map', 'flame_graph', 'compare_traces'] as const;

/**
 * Everything the panel counts on its own: Analyze's actions, adding a highlight rule for a search or coloring by a
 * cell's value, pinning a row, adding a marker or showing the logs after one, showing or copying the summary a
 * search ends in, choosing an AI tab section, and choosing the service map, a trace's flame graph, or its comparison
 * with another.
 */
export const PANEL_ONLY_ACTIONS = [
  ...ANALYZE_ACTIONS,
  'highlight_add',
  'highlight_value',
  'pin_event',
  'marker_add',
  'marker_logs_after',
  'summary_show',
  'summary_copy',
  ...AI_SECTION_ACTIONS,
  ...TRACE_VIEW_ACTIONS,
] as const;
export type PanelOnlyAction = (typeof PANEL_ONLY_ACTIONS)[number];

export function isPanelView(value: unknown): value is PanelView {
  return typeof value === 'string' && (PANEL_VIEWS as readonly string[]).includes(value);
}
