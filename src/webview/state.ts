import type { ExceptionBlock } from '../core/errors/exceptions';
import type { DetailLinks } from '../protocol/messages';
import { RANGE_CHOICES, type ConnectionType } from '../core/connections/connections';
import { CONNECTION_KINDS } from '../core/connections/connection-types';
import { parseHighlights, type HighlightRule } from './highlights';
import { parsePins, type Pin } from './pins';
import { TRACE_MODES, type TraceMode } from './inspection/trace';
import { parseSeries, type SeriesSpec } from '../core/analysis-limits';
/**
 * The first run: `open` welcomes until the first logs arrive, `toured` too after the tour was taken from the menu,
 * `offer` offers the tour for the first logs until it is answered, and `done` is past all of it.
 */
export type WelcomeStage = 'open' | 'toured' | 'offer' | 'done';
const WELCOME_STAGES: readonly WelcomeStage[] = ['open', 'toured', 'offer', 'done'];
export const LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'unclassified'];
export interface PersistedState {
  query?: string;
  levels?: string[];
  /** Says that six levels without Unclassified were chosen, rather than saved before it existed. */
  unclassifiedHidden?: boolean;
  server?: string;
  session?: string;
  sort?: string;
  sortDirection?: 'asc' | 'desc';
  extraColumns?: string[];
  columnWidths?: Record<string, number>;
  columnOrder?: string[];
  hiddenColumns?: string[];
  /** Repeated lines are shown one row each, rather than folded into one. */
  keepRepeats?: boolean;
  /** The table shows how long after the row before each row was logged. */
  showSince?: boolean;
  cellHintDismissed?: boolean;
  rowHintDismissed?: boolean;
  /** How far the first run has got: see `WelcomeStage`. */
  welcome?: WelcomeStage;
  /** A way in was taken from the first-run welcome, and counted. */
  welcomeChosen?: boolean;
  /** The tab the panel was left on. */
  view?: string;
  /** The AI tab's section chosen last. */
  aiSection?: string;
  /** The Requests tab shows its service map rather than its list. */
  requestsMap?: boolean;
  /** The view an open trace was last shown in, when it is not the waterfall. */
  traceMode?: string;
  /** The time range searched on connections. */
  range?: string;
  /** A query typed in each kind of connection's own syntax, and whether Run and Tail send it. */
  native?: Partial<Record<string, { query?: string; on?: boolean }>>;
  /** What `native.datadog` was called before other connections had a syntax of their own. */
  datadogQuery?: string;
  datadogSyntax?: boolean;
  /** Whether the Sources rail was collapsed or opened by hand. */
  rail?: 'collapsed' | 'open';
  /** The rails' width in pixels when resized by hand. */
  railWidth?: number;
  /** The inspector's width in pixels when resized by hand. */
  inspectorWidth?: number;
  /** Analyze sections the reader collapsed, by id. */
  collapsedSections?: string[];
  /** The searches and fields Analyze charts over time. */
  series?: SeriesSpec[];
  /** The rules that color rows, by the search each matches. */
  highlights?: HighlightRule[];
  /** Rows kept at the top of the table. */
  pins?: Pin[];
  /** The pinned strip is collapsed. */
  pinsCollapsed?: boolean;
}
/** Persistent preferences and interaction state, independent of DOM rendering. */
export class ViewerState {
  following: boolean;
  page = 0;
  pages = 1;
  newest = 0;
  before?: number;
  generation?: number;
  lastRows?: string;
  selected?: number;
  /** Rows picked with Shift or Cmd/Ctrl click, to send to an agent or copy together. */
  readonly picked = new Set<number>();
  selectedDetailText?: string;
  selectedExceptions: ExceptionBlock[] = [];
  selectedLinks: DetailLinks = {};
  selectedServer: string;
  selectedSession: string;
  selectedSort: string;
  selectedSortDirection: 'asc' | 'desc';
  allFields: string[] = [];
  columnFields: string[] = [];
  extraColumns: string[];
  columnWidths: Record<string, number>;
  columnOrder: string[];
  hiddenColumns: Set<string>;
  /** Fold consecutive rows with the same message, level, and source into one. */
  collapseRepeats: boolean;
  /** Show the time since the row before as a column. */
  showSince: boolean;
  /** Runs of repeated lines shown one row each, by their key; not kept between sessions. */
  expandedRepeats = new Set<string>();
  checkedLevels: Set<string>;
  displayTimezone = 'local';
  /** Newest row at the top; the host setting arrives with each snapshot. */
  newestFirst = true;
  cellHintDismissed: boolean;
  rowHintDismissed: boolean;
  /** How far the first run has got, so a panel rebuilt in its window carries on from there. */
  welcome?: WelcomeStage;
  welcomeChosen: boolean;
  /** The selected tab, kept so the panel reopens on it. */
  view: string;
  /** The AI tab's section chosen last; until one is, the tab chooses by what there is. */
  aiSection?: string;
  requestsMap: boolean;
  /** The view an open trace shows in; none chosen is the waterfall. */
  traceMode?: TraceMode;
  /** The time range a connection search covers, such as `1h`. */
  connectionRange: string;
  /** A query in each kind of connection's own syntax, and whether Run and Tail send it as typed. */
  native: Partial<Record<ConnectionType, { query: string; on: boolean }>> = {};
  /** The Sources rail's state when set by hand; undefined follows the panel's width. */
  railCollapsed?: boolean;
  /** The rails' width when resized by hand; undefined keeps the default. */
  railWidth?: number;
  /** The inspector's width when resized by hand; undefined keeps the default. */
  inspectorWidth?: number;
  /** Analyze sections the reader collapsed, by id. */
  collapsedSections = new Set<string>();
  /** The searches and fields Analyze charts over time, sent with each analysis. */
  series: SeriesSpec[];
  highlights: HighlightRule[];
  pins: Pin[];
  pinsCollapsed: boolean;
  constructor(saved: PersistedState = {}) {
    if (saved.rail === 'collapsed' || saved.rail === 'open') this.railCollapsed = saved.rail === 'collapsed';
    if (typeof saved.railWidth === 'number' && Number.isFinite(saved.railWidth) && saved.railWidth > 0)
      this.railWidth = saved.railWidth;
    if (typeof saved.inspectorWidth === 'number' && Number.isFinite(saved.inspectorWidth) && saved.inspectorWidth > 0)
      this.inspectorWidth = saved.inspectorWidth;
    if (Array.isArray(saved.collapsedSections))
      this.collapsedSections = new Set(saved.collapsedSections.filter((id) => typeof id === 'string'));
    this.series = parseSeries(saved.series) ?? [];
    this.highlights = parseHighlights(saved.highlights);
    this.pins = parsePins(saved.pins);
    this.pinsCollapsed = saved.pinsCollapsed === true;
    this.view = typeof saved.view === 'string' ? saved.view : 'logs';
    if (typeof saved.aiSection === 'string') this.aiSection = saved.aiSection;
    this.requestsMap = saved.requestsMap === true;
    this.traceMode = TRACE_MODES.find((mode) => mode === saved.traceMode);
    this.connectionRange = typeof saved.range === 'string' && RANGE_CHOICES.includes(saved.range) ? saved.range : '1h';
    const native: Partial<Record<string, { query?: unknown; on?: unknown }>> = {
      datadog: { query: saved.datadogQuery, on: saved.datadogSyntax },
      ...saved.native,
    };
    for (const type of Object.keys(CONNECTION_KINDS) as ConnectionType[]) {
      const entry = native[type];
      if (!entry || typeof entry !== 'object') continue;
      const query = typeof entry.query === 'string' ? entry.query.slice(0, 2048) : '';
      if (query || entry.on === true) this.native[type] = { query, on: entry.on === true };
    }
    this.following = !saved.sort;
    this.cellHintDismissed = saved.cellHintDismissed === true;
    this.rowHintDismissed = saved.rowHintDismissed === true;
    this.welcome = WELCOME_STAGES.find((stage) => stage === saved.welcome);
    this.welcomeChosen = saved.welcomeChosen === true;
    this.selectedServer = saved.server ?? '';
    this.selectedSession = saved.session ?? '';
    this.selectedSort = saved.sort ?? '';
    this.selectedSortDirection = saved.sortDirection === 'asc' ? 'asc' : 'desc';
    this.extraColumns = Array.isArray(saved.extraColumns)
      ? saved.extraColumns.filter((field) => typeof field === 'string')
      : [];
    this.columnWidths = saved.columnWidths && typeof saved.columnWidths === 'object' ? saved.columnWidths : {};
    this.columnOrder = Array.isArray(saved.columnOrder) ? saved.columnOrder : [];
    this.hiddenColumns = new Set(Array.isArray(saved.hiddenColumns) ? saved.hiddenColumns : []);
    this.collapseRepeats = saved.keepRepeats !== true;
    this.showSince = saved.showSince === true;
    const savedLevels = Array.isArray(saved.levels) ? saved.levels.filter((level) => LEVELS.includes(level)) : LEVELS;
    // A pre-1.8 persisted "all levels" preference contained six entries;
    // retain its meaning when Unclassified is added.
    this.checkedLevels = new Set(
      savedLevels.length === 6 && !savedLevels.includes('unclassified') && saved.unclassifiedHidden !== true
        ? LEVELS
        : savedLevels,
    );
  }
  currentLevels(): string[] | undefined {
    return this.checkedLevels.size === LEVELS.length ? undefined : [...this.checkedLevels];
  }
  setFollowing(value: boolean): void {
    this.following = value;
    this.before = value ? undefined : this.newest;
  }
  filterChanged(): void {
    this.page = 0;
    this.lastRows = undefined;
  }
  resetSelection(): void {
    this.selected = undefined;
    this.selectedDetailText = undefined;
    this.selectedExceptions = [];
    this.selectedLinks = {};
  }
  resume(): void {
    this.selectedSort = '';
    this.filterChanged();
    this.setFollowing(true);
  }
  /** Selects an event for the inspector, or clears the selection when it is chosen again; true when it opened. */
  inspect(id: number): boolean {
    const opening = this.selected !== id;
    this.resetSelection();
    if (opening) this.selected = id;
    return opening;
  }
  sort(field: string): void {
    this.selectedSortDirection = this.selectedSort === field && this.selectedSortDirection === 'desc' ? 'asc' : 'desc';
    this.selectedSort = field;
    this.setFollowing(false);
    this.filterChanged();
  }
  persist(query: string): PersistedState {
    return {
      query,
      levels: [...this.checkedLevels],
      ...(this.checkedLevels.size === 6 && !this.checkedLevels.has('unclassified') ? { unclassifiedHidden: true } : {}),
      server: this.selectedServer,
      ...(this.selectedSession ? { session: this.selectedSession } : {}),
      sort: this.selectedSort,
      sortDirection: this.selectedSortDirection,
      columnWidths: this.columnWidths,
      columnOrder: this.columnOrder,
      hiddenColumns: [...this.hiddenColumns],
      extraColumns: this.extraColumns,
      ...(this.collapseRepeats ? {} : { keepRepeats: true }),
      ...(this.showSince ? { showSince: true } : {}),
      ...(this.cellHintDismissed ? { cellHintDismissed: true } : {}),
      ...(this.rowHintDismissed ? { rowHintDismissed: true } : {}),
      ...(this.welcome ? { welcome: this.welcome } : {}),
      ...(this.welcomeChosen ? { welcomeChosen: true } : {}),
      ...(this.view !== 'logs' ? { view: this.view } : {}),
      ...(this.aiSection ? { aiSection: this.aiSection } : {}),
      ...(this.requestsMap ? { requestsMap: true } : {}),
      ...(this.traceMode && this.traceMode !== 'waterfall' ? { traceMode: this.traceMode } : {}),
      ...(this.connectionRange !== '1h' ? { range: this.connectionRange } : {}),
      ...(Object.keys(this.native).length ? { native: this.persistedNative() } : {}),
      ...(this.railCollapsed !== undefined ? { rail: this.railCollapsed ? 'collapsed' : 'open' } : {}),
      ...(this.railWidth !== undefined ? { railWidth: this.railWidth } : {}),
      ...(this.inspectorWidth !== undefined ? { inspectorWidth: this.inspectorWidth } : {}),
      ...(this.collapsedSections.size ? { collapsedSections: [...this.collapsedSections] } : {}),
      ...(this.series.length ? { series: this.series } : {}),
      ...(this.highlights.length ? { highlights: this.highlights } : {}),
      ...(this.pins.length ? { pins: this.pins } : {}),
      ...(this.pinsCollapsed ? { pinsCollapsed: true } : {}),
    };
  }

  /** The query typed in a kind of connection's own syntax, and whether Run and Tail send it. */
  nativeOf(type: ConnectionType): { query: string; on: boolean } {
    return this.native[type] ?? { query: '', on: false };
  }

  setNative(type: ConnectionType, change: Partial<{ query: string; on: boolean }>): void {
    const next = { ...this.nativeOf(type), ...change };
    if (next.query || next.on) this.native[type] = next;
    else delete this.native[type];
  }

  private persistedNative(): Record<string, { query?: string; on?: boolean }> {
    return Object.fromEntries(
      Object.entries(this.native).map(([type, entry]) => [
        type,
        { ...(entry.query ? { query: entry.query } : {}), ...(entry.on ? { on: true } : {}) },
      ]),
    );
  }
}
