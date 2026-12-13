import type { AnalysisLimits } from '../../core/analysis-limits';
import type { AnalysisResult } from '../../core/log-analysis';
import type { Elements } from '../dom';
import type { EventScope } from '../event-scope';
import type { ViewerState } from '../state';
import { timeZoneOption } from '../time';
import { create } from '../dom';
import { summaryMarkdown } from './analysis-copy';
import { bucketTime, count, duration, elapsed, percent } from './chart-parts';
import { contrastSection } from './contrast';
import { createCrosshair } from './crosshair';
import { createOperations, MIN_OPERATIONS } from './operations';
import { createChrome } from './section-chrome';
import { createFilters } from './section-filter';
import { createSections } from './sections';
import { createSeries } from './series';
import { createPaging } from './show-more';
import { createTimeCharts } from './time-charts';
import type { TimeWindow } from './zoom';

export interface AnalysisActions {
  /** Narrow the current search by a term, such as a time range or a field value, from the section named. */
  drill(term: string, section?: string): void;
  /** Select one source exactly, as the source picker does. */
  selectSource(id: string): void;
  /** Hand an error group to an agent, starting from one of its events. */
  investigate?(id: number, query?: string): void;
  /** Analyze again now, for the rows a Show more needs. */
  more?(): void;
  /** Show more was chosen in a section, whether its rows were loaded or not. */
  shownMore?(): void;
  /** Save the panel's state, as collapsing a section changes it. */
  save?(): void;
  /** A series was added, changed, or removed: save it and analyze again. `added`: a new one, chosen in Analyze. */
  series?(added: boolean): void;
  /** Analyze only a window of time, inside the one shown. */
  zoom?(window: TimeWindow): void;
  /** Contrast a window with the rest of the logs, rather than the errors; none goes back to the errors. */
  compare?(window?: TimeWindow): void;
  /** Show a trace in the Traces tab. */
  /** Shows an operation's requests in the Requests tab, and its slowest trace when it has one. */
  openRequests?(operation: string, traceId?: string): void;
  /** The current search, which a new series starts from. */
  query?(): string;
}

/** The controls a redraw puts focus back on, by the data attribute that names them. */
const FOCUS_KEYS = [
  'term',
  'source',
  'more',
  'less',
  'toggle',
  'jump',
  'menu',
  'copy',
  'summary',
  'filter',
  'sort',
  'gap',
  'series',
  'chart',
] as const;

/**
 * The Analyze tab. Every chart bar, value, pattern and error group is a
 * way into the matching logs.
 */
export function createAnalysis(elements: Elements, state: ViewerState, actions?: AnalysisActions, scope?: EventScope) {
  scope?.click(elements.analysisContent, (event) => {
    chrome.outside(event);
    const investigate = (event.target as Element).closest?.<HTMLElement>('.group-investigate');
    if (investigate?.classList.contains('group-investigate')) {
      actions?.investigate?.(Number(investigate.dataset.id), investigate.dataset.query || undefined);
      return;
    }
    const trace = (event.target as Element).closest?.<HTMLElement>('.op-trace');
    if (trace?.classList.contains('op-trace')) {
      actions?.openRequests?.(trace.dataset.operation!, trace.dataset.trace || undefined);
      return;
    }
    const chart = (event.target as Element).closest?.<HTMLElement>('[data-chart]');
    if (chart?.dataset.chart) {
      series.add(chart.dataset.chart, true);
      return;
    }
    const target = (event.target as Element).closest?.<HTMLElement | SVGElement>('[data-term], [data-source]');
    if (!target || !actions) return;
    if (target.dataset.source !== undefined) actions.selectSource(target.dataset.source);
    else if (target.dataset.term) actions.drill(target.dataset.term, sectionOf(target));
  });
  scope?.listen(elements.analysisContent, 'keydown', (event) => {
    chrome.key(event);
    // Bars are SVG groups; give them the keys a button has.
    const target = event.target as SVGElement;
    if ((event.key === 'Enter' || event.key === ' ') && target.dataset?.term && target.tagName?.toLowerCase() === 'g') {
      event.preventDefault();
      actions?.drill(target.dataset.term, sectionOf(target));
    }
  });
  let formatterKey: string | undefined;
  let cachedFormatter: Intl.DateTimeFormat | null | undefined;

  function timeAxisFormatter(spanMs: number | undefined) {
    const key = `${state.displayTimezone ?? 'local'}:${spanMs !== undefined && spanMs < 3 * 60 * 1000 ? 'seconds' : 'minutes'}`;
    if (key === formatterKey) return cachedFormatter;
    formatterKey = key;
    const options: Intl.DateTimeFormatOptions = {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      ...timeZoneOption(state.displayTimezone),
    };
    if (spanMs !== undefined && spanMs < 3 * 60 * 1000) options.second = '2-digit';
    try {
      cachedFormatter = new Intl.DateTimeFormat(undefined, options);
    } catch {
      cachedFormatter = null;
    }
    return cachedFormatter;
  }

  function formatClock(ms: number, range: AnalysisResult['range']) {
    const span = range?.from !== undefined && range?.to !== undefined ? range.to - range.from : undefined;
    const formatter = timeAxisFormatter(span);
    return formatter ? formatter.format(ms) : new Date(ms).toLocaleTimeString();
  }

  const paging = createPaging(() => actions?.shownMore?.());
  const crosshair = createCrosshair(scope, () => charts.dragging());
  const charts = createTimeCharts(scope, formatClock, crosshair, actions?.zoom, actions?.compare);
  /** The analysis drawn last, which a filter, a collapsed section or a sort draws again. */
  let last: AnalysisResult | undefined;
  let tiles: HTMLElement | undefined;
  const redraw = () => last && renderAnalysis(last);
  const filters = createFilters(redraw);
  const chrome = createChrome(
    state,
    () => actions?.save?.(),
    redraw,
    () => elements.analysisContent,
    () =>
      summaryMarkdown(
        Array.from(tiles?.children ?? []).map((tile) => Array.from(tile.children).map((part) => part.textContent)),
        (last?.errorGroups ?? [])
          .slice(0, 5)
          .map((group) => [group.count, group.pattern ?? group.message, group.location ?? '']),
      ),
  );
  const sections = createSections(
    formatClock,
    paging,
    () => actions?.more?.(),
    !!actions?.investigate,
    chrome,
    filters,
  );
  const operations = createOperations(paging, chrome, () => actions?.more?.(), redraw);
  const series = createSeries(
    state,
    charts,
    chrome,
    redraw,
    () => actions?.save?.(),
    (added) => actions?.series?.(added),
    () => actions?.query?.() ?? '',
    () => elements.analysisContent,
  );

  function tile(label: string, value: string, detail?: string, tone?: 'error') {
    const element = create('div', tone ? `analysis-tile tone-${tone}` : 'analysis-tile');
    const name = create('span', 'tile-label', label);
    const number = create('strong', 'tile-value', value);
    element.append(name, number);
    if (detail) {
      const note = create('span', 'tile-detail', detail);
      element.append(note);
    }
    return element;
  }

  function span(range: AnalysisResult['range']) {
    if (range.from === undefined || range.to === undefined) return undefined;
    return `${formatClock(range.from, range)} – ${formatClock(range.to, range)} · ${elapsed(range.to - range.from)}`;
  }

  function summaryTiles(analysis: AnalysisResult) {
    const summary = analysis.summary;
    const tiles = create('div', 'analysis-tiles chart-wide');
    if (!summary) return tiles;
    tiles.append(tile('Logs', count(summary.events), span(analysis.range)));
    tiles.append(
      tile(
        'Errors',
        count(summary.errors),
        `${percent(summary.errors, summary.events)} of logs`,
        summary.errors ? 'error' : undefined,
      ),
    );
    if (summary.latency) {
      // The slowest bucket, so a spike in tail latency has a time to look at.
      const peak = (analysis.latency ?? []).reduce<AnalysisResult['latency'][number] | undefined>(
        (worst, item) => (item.count && (!worst || item.p95 > worst.p95) ? item : worst),
        undefined,
      );
      const peakTime = peak && bucketTime(analysis.range, analysis.latency.length, peak.bucket);
      tiles.append(
        tile(
          'p95 latency',
          duration(summary.latency.p95),
          peak && peakTime !== undefined && peak.p95 > summary.latency.p95
            ? `peak ${duration(peak.p95)} at ${formatClock(peakTime, analysis.range)}`
            : `p50 ${duration(summary.latency.p50)} · p99 ${duration(summary.latency.p99)}`,
        ),
      );
    }
    // The analysis lists a page of error groups and counts them all.
    const listed = analysis.errorGroups ?? [];
    const groups = Math.max(listed.length, analysis.totals?.errorGroups ?? 0);
    const fresh = analysis.totals?.newErrorGroups ?? listed.filter((group) => group.isNew).length;
    tiles.append(
      tile(
        'Error groups',
        count(groups),
        fresh ? `${count(fresh)} new in this range` : groups ? 'none new' : undefined,
      ),
    );
    if (summary.sources > 1) tiles.append(tile('Sources', count(summary.sources)));
    return tiles;
  }

  /** The tooltip's heading for a bucket of the time charts: the times it runs between. */
  const bucketTitle = (range: AnalysisResult['range'], buckets: number) => (index: number) => {
    const from = bucketTime(range, buckets, index);
    const to = bucketTime(range, buckets, index + 1);
    return from === undefined || to === undefined ? '' : `${formatClock(from, range)} – ${formatClock(to, range)}`;
  };

  /** The chips of the bar above the sections: one for each section the analysis has something for. */
  function jumps(analysis: AnalysisResult) {
    const groups = Math.max(analysis.errorGroups?.length ?? 0, analysis.totals?.errorGroups ?? 0);
    const patterns = Math.max(analysis.patterns?.length ?? 0, analysis.totals?.patterns ?? 0);
    return [
      { id: 'volume', label: 'Volume', on: analysis.rate?.some((item) => item.count > 0) },
      { id: 'series', label: `Series ${state.series.length}`, on: state.series.length },
      { id: 'latency', label: 'Latency', on: analysis.latency?.some((item) => item.count > 0) },
      {
        id: 'operations',
        label: `Requests ${count(analysis.totals?.operations ?? analysis.operations?.length ?? 0)}`,
        on: (analysis.operations?.length ?? 0) >= MIN_OPERATIONS,
      },
      { id: 'errors', label: `Errors ${count(groups)}`, on: groups },
      { id: 'contrast', label: "What's different", on: analysis.contrast?.items.length },
      { id: 'status', label: 'Status', on: analysis.statusCodes?.length },
      { id: `values:${analysis.topValues?.[0]?.field}`, label: 'Fields', on: analysis.topValues?.length },
      { id: 'patterns', label: `Patterns ${count(patterns)}`, on: patterns },
    ].filter((chip) => chip.on);
  }

  function renderAnalysis(analysis: AnalysisResult) {
    if (!elements.analysisContent) return;
    last = analysis;
    const content = document.createDocumentFragment();
    const total = analysis.summary?.events ?? analysis.rate.reduce((sum, item) => sum + item.count, 0);
    crosshair.reset(bucketTitle(analysis.range, analysis.rate?.length ?? 0));
    tiles = summaryTiles(analysis);
    content.append(chrome.nav(jumps(analysis)), tiles);
    if (analysis.summary?.outside) {
      const note = sections.empty(
        `${count(analysis.summary.outside)} event${analysis.summary.outside === 1 ? ' has a timestamp' : 's have timestamps'} far from the rest, so the charts leave ${analysis.summary.outside === 1 ? 'it' : 'them'} out. Everything else counts ${analysis.summary.outside === 1 ? 'it' : 'them'}.`,
      );
      note.classList.add('chart-wide');
      content.append(note);
    }
    // Volume, the reader's series, and latency share one time axis, one under the other, so a spike lines up in all.
    const volume = chrome.decorate(
      charts.volumeChart(analysis.rate ?? [], analysis.errors ?? [], analysis.range, analysis.warnings, analysis.gaps),
      'volume',
      'Volume by level',
    );
    volume.children[0].append(series.addButton());
    content.append(volume);
    // The series sit right under the volume chart whose header adds them, so the form opens by its button.
    const charted = series.section(analysis);
    if (charted) content.append(charted);
    content.append(chrome.decorate(charts.latencyChart(analysis.latency ?? [], analysis.range), 'latency', 'Latency'));
    const requests = operations.section(analysis);
    if (requests) content.append(requests);
    content.append(sections.errorSection(analysis));
    const contrast = contrastSection(analysis, chrome);
    if (contrast) content.append(contrast);
    const breakdowns = create('div', 'analysis-breakdowns chart-wide');
    breakdowns.append(
      sections.statusSection(analysis.statusCodes ?? []),
      ...(analysis.topValues ?? []).map(sections.facetSection),
    );
    content.append(breakdowns);
    content.append(sections.patternSection(analysis, total));
    // Drawing again as logs arrive keeps the reader's place: the scroll position and the control holding focus.
    const view = elements.analysisContent;
    const scrollTop = view.scrollTop;
    const focused = document.activeElement as HTMLElement | null;
    const held = focused && view.contains(focused) ? Object.assign({}, focused.dataset) : undefined;
    const input = held?.filter !== undefined ? (focused as HTMLInputElement) : undefined;
    const caret = [input?.selectionStart ?? null, input?.selectionEnd ?? null] as const;
    view.replaceChildren(content);
    charts.redrawn();
    view.scrollTop = scrollTop;
    paging.settle();
    const key = FOCUS_KEYS.find((name) => held?.[name] !== undefined);
    const refocus =
      key &&
      [...view.querySelectorAll<HTMLElement>(`[data-${key}]`)].find((element) => element.dataset[key] === held![key]);
    refocus?.focus();
    if (input && refocus) (refocus as HTMLInputElement).setSelectionRange(...caret);
    chrome.drawn();
    series.drawn();
    crosshair.restore();
  }

  /** The rows of each long section the reader expanded past its first page, for the next request. */
  function more(): AnalysisLimits | undefined {
    const limits: AnalysisLimits = {};
    const patterns = paging.wanted('patterns');
    const errorGroups = paging.wanted('errors');
    const values = paging.widest('values:');
    if (patterns) limits.patterns = patterns;
    if (errorGroups) limits.errorGroups = errorGroups;
    if (values) limits.values = values;
    const requests = paging.wanted('operations');
    if (requests) limits.operations = requests;
    return Object.keys(limits).length ? limits : undefined;
  }

  return { renderAnalysis, busy: charts.busy, more, formatClock, chart: (query: string) => series.add(query) };
}

/** The Analyze section a control is in, by the name its chrome gives it. */
function sectionOf(target: Element): string | undefined {
  return target.closest?.<HTMLElement>('[data-section]')?.dataset.section;
}
