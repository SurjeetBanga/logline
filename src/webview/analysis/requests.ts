import type { AnalysisResult } from '../../core/log-analysis';
import type { AnalyzeAction } from '../../core/panel-usage';
import type { Elements } from '../dom';
import type { EventScope } from '../event-scope';
import { addFilterTerm } from '../search/cell-filter';
import type { ViewerState } from '../state';
import type { WebviewApi } from '../types';
import { createAnalysis } from './charts';
import { createZoom } from './zoom';

/** How often Analyze, and a summary in the Logs tab, are asked for again as logs arrive. */
export const ANALYSIS_REFRESH_MS = 5000;

/**
 * The Analyze tab: its charts, the requests that fill them for the current filter, source, run, and the window
 * zoomed into, and the lines above them that say what they cover.
 */
export function createAnalysisView(
  elements: Elements,
  state: ViewerState,
  api: WebviewApi,
  scope: EventScope,
  {
    views,
    search,
    selectSource,
    sourceLabel,
    save,
    openRequests,
  }: {
    views: { active(): string; show(view: 'logs' | 'analysis'): void };
    search: { query(): string; setQuery(query: string, notify?: boolean): void };
    selectSource: (id: string) => void;
    /** A source's name, by its id. */
    sourceLabel: (id: string) => string;
    save: () => void;
    /** Shows an operation's requests in the Requests tab, with its slowest trace when it has one. */
    openRequests: (operation: string, traceId?: string) => void;
  },
) {
  /** What the line above Analyze says: a note, such as why a filter was not added, stays until the next request. */
  let status: 'loading' | 'ready' | 'note' | 'error' = 'loading';
  let requestId = 0;
  let pending = false;
  let loadedAt = -Infinity;
  let refresh: ReturnType<typeof setTimeout> | undefined;
  /** A refresh was skipped, so the next snapshot asks again even with no newer logs. */
  let stale = false;
  /** The retained logs the last snapshot described, to tell when Analyze is behind. */
  let retainedBasis: string | undefined;
  /** Counts what was done here by name; the host counts each kind once a session. */
  const used = (action: AnalyzeAction) => api.postMessage({ type: 'panelAction', action });

  const analysis = createAnalysis(
    elements,
    state,
    {
      drill: (term, section) => {
        const choice = addFilterTerm(search.query(), term);
        if (choice.query === undefined) {
          status = 'note';
          elements.analysisStatus.textContent = choice.reason;
          return;
        }
        used(section === 'operations' ? 'analyze_requests' : 'analyze_drill');
        views.show('logs');
        search.setQuery(choice.query, true);
      },
      investigate: (id, query) =>
        api.postMessage({ type: 'investigate', id, from: 'analyze', ...(query ? { query } : {}) }),
      selectSource: (id) => {
        used('analyze_drill');
        views.show('logs');
        selectSource(id);
      },
      more: () => request(true),
      shownMore: () => used('analyze_more'),
      save,
      series: (added) => {
        if (added) used('analyze_series');
        save();
        request(true);
      },
      zoom: (window) => {
        used('analyze_zoom');
        zoom.push(window);
      },
      compare: (window) => {
        if (window) used('analyze_contrast');
        zoom.compare(window);
      },
      openRequests: (operation, traceId) => {
        used('analyze_trace');
        openRequests(operation, traceId);
      },
      query: search.query,
    },
    scope,
  );
  const zoom = createZoom(
    scope,
    elements.analysisZoom,
    (window) => `${analysis.formatClock(window.from, window)}–${analysis.formatClock(window.to, window)}`,
    () => request(),
    () => elements.analysisContent.querySelector('.jump-chip'),
  );
  scope.listen(elements.analysisView, 'keydown', zoom.key);

  /** The line above Analyze: what it covers, with the source by name once the snapshot has named it. */
  function context(): void {
    const filter = search.query();
    const source = state.selectedServer ? sourceLabel(state.selectedServer) : '';
    elements.analysisStatus.textContent = `${filter ? `Logs matching ${filter}` : 'All retained logs'}${source ? ` from ${source}` : ''}${state.currentLevels() ? ' at the selected levels' : ''}. Click a bar, value, pattern or error group to show its logs.`;
  }

  /**
   * Asks the host to analyze the current filter. In the background, as logs arrive, what is
   * shown stays until the answer replaces it.
   */
  function request(background = false) {
    if (!background) {
      status = 'loading';
      elements.analysisStatus.textContent = 'Loading analysis…';
    }
    pending = true;
    loadedAt = Date.now();
    // A refresh as logs arrive keeps the window zoomed into.
    const window = zoom.top();
    api.postMessage({
      type: 'analysis',
      requestId: ++requestId,
      query: search.query(),
      levels: state.currentLevels(),
      serverId: state.selectedServer || undefined,
      sessionId: state.selectedSession || undefined,
      from: window?.from,
      to: window?.to,
      // The rows of the sections the reader expanded, which a refresh keeps.
      more: analysis.more(),
      focus: zoom.compared(),
      series: state.series.length ? state.series : undefined,
    });
  }
  /** Logs arrived or were cleared while Analyze is shown: analyze again, at most once per interval. */
  function refreshSoon() {
    if (refresh) return;
    refresh = setTimeout(
      () => {
        refresh = undefined;
        if (views.active() !== 'analysis') return;
        // An answer still on its way, or a time window being chosen, is not interrupted; the next arrival asks again.
        if (pending || analysis.busy()) stale = true;
        else request(true);
      },
      Math.max(0, loadedAt + ANALYSIS_REFRESH_MS - Date.now()),
    );
  }
  scope.track(() => clearTimeout(refresh));

  /** The host's analysis; only the latest request's answer is shown. */
  function receive(data: { analysis: AnalysisResult; requestId?: number }): void {
    // An older answer arriving late is for a filter no longer chosen.
    if (data.requestId !== undefined && data.requestId !== requestId) return;
    pending = false;
    // A background refresh leaves a note, such as why a filter was not added, in place.
    if (status !== 'note') {
      status = 'ready';
      context();
    }
    analysis.renderAnalysis(data.analysis);
  }

  function fail(data: { requestId?: number; message: string }): void {
    if (data.requestId !== undefined && data.requestId !== requestId) return;
    pending = false;
    status = 'error';
    elements.analysisStatus.textContent = `Could not analyze these logs: ${data.message}`;
  }

  /** Analyze follows the retained logs: shown, it catches up as they arrive. */
  function retainedChanged(basis: string): void {
    if (views.active() === 'analysis' && ((retainedBasis !== undefined && retainedBasis !== basis) || stale)) {
      stale = false;
      refreshSoon();
    }
    retainedBasis = basis;
  }

  /** The snapshot named the sources, so the line above Analyze can name the selected one. */
  function sourcesChanged(): void {
    if (status === 'ready') context();
  }

  /** Charts a search over time from outside Analyze, such as the Logs search box: Analyze opens with it as a series. */
  function chart(query: string): void {
    views.show('analysis');
    if (!analysis.chart(query)) request();
  }

  // A tuple, not an object: the minified panel script keeps property names, and the viewer names these.
  return [request, receive, fail, retainedChanged, sourcesChanged, chart] as const;
}
