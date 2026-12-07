import { MAX_SERIES, parseSeries, type SeriesSpec } from '../../core/analysis-limits';
import type { AnalysisResult } from '../../core/log-analysis';
import { create } from '../dom';
import type { ViewerState } from '../state';
import { count } from './chart-parts';
import type { createChrome } from './section-chrome';
import type { createTimeCharts } from './time-charts';

/** What a series is called: its search, or its measure of a field among the logs its search matches. */
export function seriesName({ query, field, measure }: SeriesSpec): string {
  const measured = field ? `${measure}(${field})` : '';
  return measured && query ? `${measured} · ${query}` : measured || query || 'All logs';
}

/** A row of a list, with a button beside it that charts the row's search over time; the row alone without one. */
export function chartable(row: HTMLElement, term?: string): HTMLElement {
  if (!term) return row;
  const item = create('div', 'group-item');
  const button = create('button', 'chart-term', '∿');
  button.dataset.chart = term;
  button.title = button.ariaLabel = 'Chart over time';
  item.append(row, button);
  return item;
}

/** The numeric fields a series can measure: duration, and the listed fields whose every value is a number. */
function numericFields(analysis: AnalysisResult, series: SeriesSpec[]): string[] {
  const fields = new Set(['durationMs']);
  for (const facet of analysis.topValues ?? [])
    if (
      facet.field !== 'serverId' &&
      facet.values.length &&
      facet.values.every((item) => item.value && isFinite(+item.value))
    )
      fields.add(facet.field);
  for (const spec of series) if (spec.field) fields.add(spec.field);
  return [...fields];
}

/**
 * The Analyze tab's own series: a small line chart for each search or numeric field the reader chose, under the
 * volume chart and on its time axis. A form adds one or changes it; the series are kept in the
 * panel's saved state and sent with every analysis.
 */
export function createSeries(
  state: ViewerState,
  charts: ReturnType<typeof createTimeCharts>,
  chrome: ReturnType<typeof createChrome>,
  /** Draws the tab again. */
  redraw: () => void,
  /** Saves the panel's state. */
  persist: () => void,
  /** Saves the series and analyzes again; `added` when a new one was chosen in Analyze. */
  changed: (added: boolean) => void,
  /** The current search, which a new series starts from. */
  search: () => string,
  view: () => HTMLElement | undefined,
) {
  /** The form while it is open: the series it changes, if any, and what it holds, which a redraw keeps. */
  let draft: { id?: string; query: string; measure: string } | undefined;
  /** What to bring into view once drawn: the series, after one was added from a row, or the form just opened. */
  let reveal: 'section' | 'form' | undefined;
  const newId = () => `${Date.now().toString(36)}${state.series.length}`;

  /** Opens the Series section, which was perhaps collapsed, and keeps it open after a reload. */
  function expand() {
    if (state.collapsedSections.delete('series')) persist();
  }

  function open(spec?: Partial<SeriesSpec>) {
    // + Series while a new series is being written keeps what was typed.
    if (spec || !draft || draft.id)
      draft = {
        id: spec?.id,
        query: spec ? (spec.query ?? '') : search(),
        measure: spec?.field ? `${spec.measure}:${spec.field}` : 'count',
      };
    // The form is in the section even when it was collapsed, and below the fold of a short panel.
    expand();
    reveal = 'form';
    redraw();
  }

  function save() {
    const [measure, field] = draft!.measure.split(':');
    const id = draft!.id ?? newId();
    const spec = parseSeries([{ id, query: draft!.query.trim() || undefined, field, measure }])?.[0];
    if (!spec) return;
    const at = state.series.findIndex((item) => item.id === id);
    if (at < 0) state.series.push(spec);
    else state.series[at] = spec;
    draft = undefined;
    changed(at < 0);
    redraw();
  }

  /**
   * Charts a search: a new series counting its logs, or the form with it when there are as many as can be.
   * True when the new series was saved and analyzed again. `inAnalyze`: chosen from a row of Analyze, not
   * charted from the search box or an open event.
   */
  function add(query: string, inAnalyze = false): boolean {
    let analyzed = false;
    if (!state.series.some((spec) => spec.query === query && !spec.field)) {
      if (state.series.length >= MAX_SERIES) {
        open({ query });
        return false;
      }
      state.series.push({ id: newId(), query, measure: 'count' });
      changed(inAnalyze);
      analyzed = true;
    }
    expand();
    reveal = 'section';
    redraw();
    return analyzed;
  }

  function button(label: string, key: string, action: () => void) {
    const element = create('button', 'link-button', label);
    element.dataset.series = key;
    element.addEventListener('click', action);
    return element;
  }

  /** The button in the Volume section's header that opens the form. */
  function addButton() {
    return button('+ Series', 'new', () => open());
  }

  function form(analysis: AnalysisResult) {
    const tools = create('div', 'section-tools');
    const input = create('input', 'section-filter');
    input.placeholder = input.ariaLabel = 'Search to chart, such as cache miss';
    input.dataset.filter = 'series';
    input.value = draft!.query;
    input.addEventListener('input', () => (draft!.query = input.value));
    input.addEventListener('keydown', (event) => event.key === 'Enter' && save());
    const select = create('select', 'section-filter');
    select.ariaLabel = 'What to chart';
    select.dataset.series = 'measure';
    const option = (label: string, value: string) =>
      select.append(Object.assign(create('option', '', label), { value }));
    option('Count of logs', 'count');
    for (const field of numericFields(analysis, state.series))
      for (const measure of ['avg', 'p95', 'max']) option(`${measure} ${field}`, `${measure}:${field}`);
    select.value = draft!.measure;
    select.addEventListener('change', () => (draft!.measure = select.value));
    const submit = button(draft!.id ? 'Save' : 'Add', 'save', save);
    // There are as many as can be: a new one waits for one to be removed.
    submit.disabled = !draft!.id && state.series.length >= MAX_SERIES;
    if (submit.disabled) submit.title = `Up to ${MAX_SERIES} series: remove one to add another`;
    tools.append(
      input,
      select,
      submit,
      button('Cancel', 'cancel', () => {
        draft = undefined;
        redraw();
      }),
    );
    return tools;
  }

  /** The charts of the series, and the form; none while there are neither. */
  function section(analysis: AnalysisResult): HTMLElement | undefined {
    if (!state.series.length && !draft) return undefined;
    const element = create('section', 'chart-section chart-wide');
    element.append(create('h3', '', 'Series'));
    if (draft) element.append(form(analysis));
    let axis: (() => HTMLElement) | undefined;
    state.series.forEach((spec, index) => {
      const name = seriesName(spec);
      const result = analysis.series?.find((item) => item.id === spec.id);
      const legend = create('div', 'chart-legend');
      const label = create('span', 'series-name', name);
      label.title = name;
      const scale = create('span', 'chart-scale');
      legend.append(
        create('span', 'chart-legend-swatch swatch-average'),
        label,
        scale,
        button('Edit', `edit|${spec.id}`, () => open(spec)),
        button('Remove', `remove|${spec.id}`, () => {
          state.series.splice(state.series.indexOf(spec), 1);
          changed(false);
          redraw();
        }),
      );
      element.append(legend);
      if (!result || result.error) {
        element.append(create('p', 'analysis-empty', result?.error ?? 'Loading…'));
        return;
      }
      const values = result.buckets.map((value, bucket) => (result.counts?.[bucket] === 0 ? undefined : value));
      const chart = charts.lineChart(
        analysis.range,
        [{ values, className: 'latency-average' }],
        result.anomalous,
        48,
        `series-chart series-${index}`,
        `${name} over time`,
        (bucket) => [
          {
            label: name,
            value: values[bucket] === undefined ? 'none' : count(values[bucket]),
            swatch: 'swatch-average',
          },
        ],
      );
      scale.textContent = `up to ${count(chart.max)}`;
      element.append(chart.host);
      axis = chart.axis;
    });
    if (axis) element.append(axis());
    return chrome.decorate(element, 'series', 'Series');
  }

  /**
   * After a draw: a series just added from a row comes into view, with focus on its section, and a form just opened
   * with focus on its search. Redraws keep either.
   */
  function drawn() {
    const target = view()?.querySelector<HTMLElement>(
      reveal === 'form' ? '[data-filter="series"]' : '[data-toggle="series"]',
    );
    if (reveal && target) {
      // Focus without the browser's own scroll, which could leave the target under the sticky bar of chips.
      target.focus({ preventScroll: true });
      const height = view()?.querySelector<HTMLElement>('.analysis-nav')?.offsetHeight;
      if (height) target.style.scrollMarginTop = `${height + 8}px`;
      target.scrollIntoView({ block: 'nearest' });
    }
    reveal = undefined;
  }

  return { section, addButton, add, drawn };
}
