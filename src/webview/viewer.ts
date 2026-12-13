import type { HostMessage } from '../protocol/messages';
import { createAnalysisView } from './analysis/requests';
import { SnapshotBridge } from './bridge';
import { buildAddMenu } from './add-menu';
import { getElements } from './dom';
import { createTooltips } from './tooltip';
import { EventScope } from './event-scope';
import { createInspection } from './inspection/context';
import { createEventPane } from './inspection/event-pane';
import { createInspector } from './inspector';
import { createTraceView } from './inspection/trace';
import { createTraceList } from './inspection/traces';
import { createMetricList } from './inspection/metrics';
import { createAiCalls } from './inspection/ai-calls';
import { createDoctor } from './inspection/doctor';
import { createMenus } from './menus';
import { createOnboarding } from './onboarding';
import { createHighlights } from './highlights';
import { createPins } from './pins';
import { createPopovers } from './popovers';
import { createReveal } from './reveal';
import { createAutocomplete } from './search/autocomplete';
import { createSearch } from './search/controls';
import { createConnectionBar } from './search/connection-bar';
import { createFilterActions } from './search/filter-actions';
import { createScopeSelection } from './search/scope-selection';
import { createSourceRail } from './search/source-rail';
import { createSharePanel } from './share-panel';
import { createStatusBar } from './status-bar';
import { createConnectionTab } from './connection-tab';
import { createInspectorResize, createRailResize } from './rail-resize';
import { createTabRail } from './tab-rail';
import { createCompare } from './inspection/compare';
import { createMetricQuery } from './inspection/metric-query';
import { LEVELS, ViewerState } from './state';
import { createTable } from './table/controller';
import { createCellActions } from './table/cell-actions';
import { createLive } from './table/live';
import { createTimestampFormatter } from './time';
import type { WebviewApi } from './types';
import { createViews, isTabName, tabOf, type TabName, type ViewName } from './views';
import { createViewUsage } from './view-usage';

/**
 * The Logs panel: creates its parts, connects them to each other, and hands each message from the
 * host to the part it is for.
 */
export function createViewer(api: WebviewApi) {
  const scope = new EventScope();
  buildAddMenu();
  const elements = getElements();
  const scrollViewport = document.querySelector<HTMLElement>('.table-scroll')!;
  // One formatter for every count: toLocaleString builds a new one per call.
  const numberFormat = new Intl.NumberFormat();
  const saved = api.getState() ?? {};
  const state = new ViewerState(saved);
  elements.search.value = saved.query ?? '';
  const { popovers, createPopover } = createPopovers(scope);
  const sharePanel = createSharePanel(elements, api, scope, createPopover);
  const tabRail = createTabRail(elements, state, scope, {
    saveState: () => saveState(),
    collapsedChanged: () => rail.applyCollapsed(),
  });
  createRailResize([elements.railResizer, elements.tabRailResizer], state, scope, { saveState: () => saveState() });
  createInspectorResize(elements.inspectorResizer, elements.inspector, state, scope, { saveState: () => saveState() });
  // What is selected in a list shows beside it, so the list stays in view and nothing in it moves.
  const inspector = createInspector(elements, scope);
  createTooltips(scope);
  // The remembered tab, until the first snapshot says whether it has data.
  let restoreTab: TabName | undefined;
  const viewUsage = createViewUsage(api);
  const views = createViews(
    {
      logs: elements.logsTab,
      analysis: elements.analyze,
      compare: elements.compare,
      traces: elements.traces,
      metrics: elements.metrics,
      aiCalls: elements.aiCalls,
      doctor: elements.doctor,
      connection: elements.connectionTab,
    },
    {
      logs: elements.logsView,
      analysis: elements.analysisView,
      compare: elements.compareView,
      traces: elements.tracesView,
      metrics: elements.metricsView,
      aiCalls: elements.aiCallsView,
      doctor: elements.doctorView,
      connection: elements.connectionView,
    },
    scope,
    (tab) => viewUsage.via('tab', () => openView(tab)),
    viewChanged,
  );
  const connectionTab = createConnectionTab(
    elements,
    api,
    {
      show: (view) => views.show(view),
      active: () => views.active(),
      back: (tab) => openView(canOpen(tab) ? tab : 'logs'),
    },
    (title, items) => tabRail.set('connection', title, items),
  );
  const formatTimestamp = createTimestampFormatter(state);
  const formatTime = (ms: number) => formatTimestamp({ id: 0, level: '', timestampMs: ms }) ?? '';
  /** The Logs tab, filtered by `query`. */
  const showQuery = (query: string, name?: string) => {
    views.show('logs');
    search.setQuery(query, true, false, name);
  };
  const inspection = createInspection(elements, scrollViewport, api, formatTimestamp, scope, (traceId) =>
    traceView.show(traceId),
  );
  // Whether the workspace is a git repository, so `changed:true` has something to compare with.
  let changesAvailable = false;
  const search = createSearch(
    elements,
    state,
    api,
    popovers,
    {
      filterChanged,
      updateScopeSelection: () => updateScopeSelection(),
      suggest: () => requestAutocomplete(),
      changesAvailable: () => changesAvailable,
    },
    scope,
  );
  const connectionBar = createConnectionBar(
    elements,
    state,
    api,
    scope,
    () => search.query(),
    saveState,
    (baselineServerId, baselineSessionId) => compareView.open({ baselineServerId, baselineSessionId }),
    (query, keepDraft) => search.setQuery(query, true, keepDraft),
    () => search.applyPending(),
  );
  const rail = createSourceRail(elements, state, api, scope, {
    selectSource: (id) => selectSource(id),
    selectRun: (id) => selectRun(id),
    saveState,
    query: () => search.query(),
    collapsedChanged: () => tabRail.applyCollapsed(),
  });
  const request = (force = false) => bridge.request(force);
  const traceView = createTraceView(elements, api, scope, {
    showContext: (id) => inspection.showContext(id),
    applyQuery: showQuery,
    openAiCall: (traceId, spanId) => aiCalls.open(traceId, spanId),
    inspect: (title, traceId) => {
      // A trace opened from a log, a finding, or an AI call shows beside the list of traces.
      if (views.active() !== 'traces') traceList.show();
      traceList.mark(traceId);
      inspector.open(
        'trace',
        { title, tooltip: traceId, body: [elements.traceView] },
        {
          closed: () => {
            traceView.hide();
            traceList.closed();
          },
        },
      );
    },
    inspecting: () => inspector.kind() === 'trace',
  });
  const traceList = createTraceList(elements, api, scope, {
    showTrace: (traceId) => traceView.show(traceId),
    formatTime,
    startReceiver: () => api.postMessage({ type: 'toggleOtlp', enabled: true }),
    receiver: () => receiver(),
    reveal: () => views.show('traces'),
    visible: () => views.active() === 'traces',
    rail: (title, items) => tabRail.set('traces', title, items),
  });
  const compareView = createCompare(elements, api, scope, {
    reveal: () => views.show('compare'),
    visible: () => views.active() === 'compare',
    formatTime,
    showContext: (id) => inspection.showContext(id),
    rail: (title, items) => tabRail.set('compare', title, items),
  });
  const metricQuery = createMetricQuery(elements, api, scope, {
    formatTime,
    showLogs: (connectionId, fromMs, toMs) =>
      api.postMessage({
        type: 'connectionFetch',
        connectionId,
        query: search.query(),
        range: state.connectionRange,
        fromMs,
        toMs,
      }),
    showLocal: (fromMs, toMs) => {
      views.show('logs');
      selectSource('');
      search.setQuery(`timestamp:[${new Date(fromMs).toISOString()} to ${new Date(toMs).toISOString()}]`, true);
    },
  });
  const metricList = createMetricList(elements, api, scope, {
    reveal: () => views.show('metrics'),
    visible: () => views.active() === 'metrics',
    rail: (title, items) => tabRail.set('metrics', title, items),
    queryConnection: (id) => metricQuery.choose(id),
  });
  const aiCalls = createAiCalls(elements, api, scope, {
    showTrace: (traceId) => traceView.show(traceId),
    formatTime,
    revealList: () => views.show('aiCalls'),
    inspect: (title, tooltip) => {
      if (views.active() !== 'aiCalls') aiCalls.show();
      const content = { title, tooltip, nav: [elements.aiCallNavigation], body: [elements.aiCallView] };
      // The same call's title arrives with its conversation; another call replaces the one shown.
      if (inspector.kind() === 'aiCall') inspector.update('aiCall', content);
      else inspector.open('aiCall', content, { closed: () => aiCalls.close() });
    },
    inspecting: () => inspector.kind() === 'aiCall',
    rail: (title, items) => tabRail.set('aiCalls', title, items),
    listVisible: () => views.active() === 'aiCalls',
    receiver: () => receiver(),
  });
  // The Issues tab shows only while its view is open; the status bar's chip and the status panel open it.
  elements.doctor.hidden = true;
  let doctorEnabled = false;
  const doctor = createDoctor(
    elements.issuesChip,
    elements.doctorCount,
    elements.doctorView,
    elements.doctorList,
    api,
    scope,
    // Show events filters the table, so the table comes back into view.
    (action) => {
      if (action === 'showEvents') views.show('logs');
    },
    (id) => inspection.showContext(id),
    (traceId) => traceView.show(traceId),
    (enabled, total) => {
      doctorEnabled = enabled;
      if (!enabled) elements.doctor.hidden = true;
      statusIssues(enabled, total);
    },
  );
  let cellActions: ReturnType<typeof createCellActions> | undefined;
  const table = createTable(
    elements,
    scrollViewport,
    state,
    api,
    formatTimestamp,
    {
      request: requestInteraction,
      saveState,
      filterChanged,
      setFollowing: (value) => setFollowing(value),
      updateFollowControl: () => updateFollowControl(),
      updateModeLabel: () => updateModeLabel(),
    },
    scope,
    () => cellActions?.rowsChanged(),
  );
  const bridge = new SnapshotBridge(
    api,
    state,
    () => search.query(),
    () => table.currentColumns,
    () => doctor.revision(),
  );
  const [selectSource, selectRun, updateScopeSelection, receiveServers, receiveSessions, visibleSessions, sourceLabel] =
    createScopeSelection(
      state,
      search,
      table,
      rail,
      connectionBar,
      saveState,
      updateCopyResultsControl,
      requestInteraction,
    );
  const [requestAnalysis, receiveAnalysis, analysisFailed, retainedChanged, sourcesChanged, chartOverTime] =
    createAnalysisView(elements, state, api, scope, views, search, selectSource, sourceLabel, saveState, (traceId) => {
      views.show('traces');
      traceView.show(traceId);
    });
  const highlights = createHighlights(
    elements,
    state,
    scope,
    () => search.query(),
    // Rows come back with their rule; the filter stays as it is.
    () => {
      table.invalidateRows();
      saveState();
      requestInteraction();
    },
    () => {
      table.invalidateRows();
      table.renderWindow();
      saveState();
    },
    () => viewUsage.used('highlight_add'),
  );
  const pins = createPins(
    elements,
    state,
    scope,
    (id) => state.selected !== id && eventContent.select(id),
    (id) => table.events.find((event) => event.id === id),
    formatTime,
    (marks) => {
      if (marks) {
        table.invalidateRows();
        table.renderWindow();
        if (inspector.kind() === 'event') inspector.update('event', eventContent());
      }
      saveState();
    },
    () => viewUsage.used('pin_event'),
  );
  cellActions = createCellActions(
    elements,
    () => table.events,
    () => search.query(),
    (query) => {
      cancelAutocomplete();
      search.clearAutocomplete();
      search.setQuery(query, true);
      elements.search.focus();
    },
    scope,
    highlights,
  );
  // The host increments its generation when logs are cleared. An older
  // snapshot can arrive afterwards, so keep it from restoring the old schema.
  let minimumSnapshotGeneration = 0;
  /** The open event, asked about again after the logs changed under it. */
  let recheckingSelected: number | undefined;
  const onMessage = (event: MessageEvent<HostMessage>) => {
    if (event.data?.type !== 'snapshot') {
      receive(event.data);
      return;
    }
    // Measure before the snapshot writes anything, so rendering its rows needs no forced layout.
    table.measureViewport();
    try {
      receive(event.data);
    } finally {
      table.releaseViewport();
    }
  };
  scope.listen(window, 'message', onMessage);
  function receive(data: HostMessage) {
    if (data.type === 'connectionForm') {
      connectionTab.receive(data);
      return;
    }
    if (data.type === 'feedbackResult') {
      feedback.receive(data);
      return;
    }
    if (data.type === 'guideStatus') {
      updateGuideStatus(data);
      return;
    }
    // Pushed by the extension whenever retained data or status actually
    // changes, coalesced on its side. This replaces polling on a fixed
    // interval, so an idle server costs nothing here.
    if (data.type === 'update') {
      request();
      return;
    }
    if (data.type === 'serversChanged') {
      request(true);
      return;
    }
    if (data.type === 'context') {
      inspection.receiveContext(data);
      return;
    }
    if (data.type === 'trace') {
      traceView.receive(data.trace);
      return;
    }
    if (data.type === 'traces') {
      traceList.receive(data.traces, data.total);
      return;
    }
    if (data.type === 'span') {
      traceView.receiveSpan(data);
      return;
    }
    if (data.type === 'metrics') {
      metricList.receive(data.metrics);
      return;
    }
    if (data.type === 'metricQuery') {
      metricQuery.receive(data);
      return;
    }
    if (data.type === 'metricNames') {
      metricQuery.receiveNames(data);
      return;
    }
    if (data.type === 'compare') {
      compareView.receive(data);
      return;
    }
    if (data.type === 'connectionPreview') {
      connectionBar.receivePreview(data);
      return;
    }
    if (data.type === 'connectionServices') {
      connectionBar.receiveServices(data);
      return;
    }
    if (data.type === 'aiCalls') {
      aiCalls.receive(data.aiCalls);
      return;
    }
    if (data.type === 'aiCall') {
      aiCalls.receiveCall(data);
      return;
    }
    if (data.type === 'details') {
      // A pinned event the logs no longer hold cannot be opened.
      if (data.missing && data.target !== 'context') pins.drop(data.id);
      if (data.target === 'context') inspection.receiveDetails(data);
      else if (data.missing && data.id === recheckingSelected && data.id === state.selected) {
        // The logs changed under the open event, and it went with them.
        recheckingSelected = undefined;
        inspector.close('event');
      } else if (table.receiveDetails(data)) inspector.update('event', eventContent());
      return;
    }
    if (data.type === 'autocomplete') {
      // A response for draft text that was just cleared may still be in
      // transit, but an empty search should never open a field-name dropdown.
      if (data.input !== search.draft() || (data.serverId ?? '') !== state.selectedServer) return;
      if (search.draft().trim()) search.renderAutocomplete(data);
      else search.clearAutocomplete();
      return;
    }
    if (data.type === 'analysis') {
      receiveAnalysis(data);
      return;
    }
    if (data.type === 'viewError') {
      if (data.view === 'traces') traceList.fail(data.message);
      else if (data.view === 'trace') traceView.fail(data.traceId, data.message);
      else if (data.view === 'span') traceView.failSpan(data.traceId, data.spanId, data.message);
      else analysisFailed(data);
      return;
    }
    if (data.type === 'searches') {
      search.renderSearchState(data.searches);
      return;
    }
    if (data.type === 'snapshotError') {
      if (bridge.failed(data.requestId)) {
        elements.status.textContent = `Snapshot failed: ${data.message}`;
        bridge.flush();
      }
      return;
    }
    if (data.type !== 'snapshot') return;
    if (data.guideStatus) updateGuideStatus(data.guideStatus);
    updateUpdateButton(data.update);
    bridge.received(data.requestId);
    const rows = bridge.rows(data);
    // A filter requested from the editor (a log statement's CodeLens).
    if (data.applyQuery !== undefined && data.applyQuery !== search.query()) showQuery(data.applyQuery, data.applyName);
    if (data.openView) scope.frame(() => openView('analysis'));
    // A saved search shown from its watch notification.
    const saved = data.applySearch && data.searches?.saved.find((item) => item.id === data.applySearch);
    if (saved) search.applySaved(saved);
    if (data.openTrace) traceView.show(data.openTrace);
    if (data.startTour) scope.frame(() => startTour());
    const openFeedback = data.openFeedback;
    if (openFeedback) scope.frame(() => feedback.open(openFeedback));
    const openAbout = data.openAbout;
    if (openAbout) scope.frame(() => about.open(openAbout));
    if (data.openShare) scope.frame(() => sharePanel.open());
    // The guide's Show me: point at the control once this snapshot is on screen.
    const reveal = data.reveal;
    if (reveal) scope.frame(() => viewUsage.via('guide', () => revealControl(reveal.target, reveal.fallback)));
    // A source and run chosen from the editor, such as a connection just added or a search just run. This
    // snapshot's rows and columns belong to the previous selection, so the next one is rendered instead.
    if (
      data.applySource !== undefined &&
      (data.applySource === '' || data.servers?.some((server) => server.id === data.applySource)) &&
      (data.applySource !== state.selectedServer || (data.applyRun ?? '') !== state.selectedSession)
    ) {
      views.show('logs');
      selectSource(data.applySource, data.applyRun);
      if (data.openConnectionForm) connectionTab.open(data.openConnectionForm);
      bridge.flush();
      return;
    }
    // Opened here rather than with the rest of the snapshot, which a stale generation skips below.
    if (data.openConnectionForm) connectionTab.open(data.openConnectionForm);
    if (receiveOtlp(data)) traceList.receiverChanged();
    const otlpRunning = receiver().running;
    doctor.receive(data.doctor);
    changesAvailable = data.changes !== undefined;
    // A connection can be queried for metrics, so the tab shows with one too.
    metricList.update(data.metrics, otlpRunning || !!data.connections?.length);
    metricQuery.update(data.connections);
    metricList.setConnections(data.connections);
    aiCalls.update(data.aiCalls, otlpRunning);
    // Analyze and Traces follow the retained logs and spans: a view left open catches up as they arrive.
    const logsBasis = `${data.generation}:${data.newest}`;
    const tracesBasis = `${logsBasis}:${data.tracesRevision ?? 0}`;
    traceList.update(tracesBasis);
    traceView.update(tracesBasis);
    retainedChanged(logsBasis);
    views.ensureVisible();
    elements.traces.title = data.traceCount
      ? `${numberFormat.format(data.traceCount)} traces received from OpenTelemetry. Show requests across services.`
      : 'Requests across services, from OpenTelemetry spans and logs with a trace id';
    if (data.generation < minimumSnapshotGeneration) {
      bridge.flush();
      return;
    }
    minimumSnapshotGeneration = 0;
    const generationChanged = state.generation !== undefined && state.generation !== data.generation;
    if (generationChanged) {
      state.before = undefined;
      state.page = 0;
      state.lastRows = undefined;
      pins.drop();
      // The logs were cleared, or a source or run removed: the open event stays only if it is still kept.
      recheckingSelected = state.selected;
      if (recheckingSelected !== undefined) api.postMessage({ type: 'details', id: recheckingSelected });
      table.resetAutomaticColumns();
      bridge.forget();
      table.renderRows([]);
      bridge.refreshRequested = true;
    }
    state.generation = data.generation;
    if (data.timezone && data.timezone !== state.displayTimezone) {
      state.displayTimezone = data.timezone;
      state.lastRows = undefined;
      table.invalidateRows();
    }
    if (data.newestFirst !== undefined && data.newestFirst !== state.newestFirst) {
      state.newestFirst = data.newestFirst;
      state.lastRows = undefined;
      table.renderRows(table.events);
    }
    state.newest = data.newest;
    if (!state.following && state.before === undefined) state.before = state.newest;
    renderStatus(data);
    let selectionChanged = false;
    if (data.servers && receiveServers(data.servers, sourcesChanged)) selectionChanged = true;
    connectionBar.update(data.connections);
    compareView.update(data.sessions, data.servers, data.newest);
    // Tabs such as Metrics and Compare appear only once the snapshot says they have data.
    if (restoreTab) {
      const tab = restoreTab;
      restoreTab = undefined;
      if (canOpen(tab)) viewUsage.via('restored', () => openView(tab));
    }
    if (data.openCompare) compareView.open(data.openCompare);
    if (data.sessions && receiveSessions(data.sessions)) selectionChanged = true;
    rail.update({
      servers: data.servers,
      sessions: data.sessions ? visibleSessions() : undefined,
      connections: data.connections ?? [],
      hints: data.agentHints ?? [],
    });
    connectionTab.setConnections(data.connections ?? []);
    if (selectionChanged) {
      state.filterChanged();
      saveState();
      updateCopyResultsControl();
      bridge.refreshRequested = true;
    }
    renderMemory(data);
    updateModeLabel();
    if (Array.isArray(data.columnFields)) state.columnFields = data.columnFields;
    table.updateColumns(data.columns ?? []);
    if (rows?.length) table.lockAutomaticColumns();
    table.renderFieldList();
    if (Array.isArray(data.fields)) state.allFields = data.fields;
    if (data.searches) search.renderSearchState(data.searches);
    if (rows && !bridge.refreshRequested) receiveRows(data, rows);
    bridge.flush();
  }

  const [updateFollowControl, updateModeLabel, setFollowing, receiveRows, disposeLive] = createLive(
    elements,
    scrollViewport,
    state,
    scope,
    table,
    numberFormat,
    request,
    requestInteraction,
    saveState,
    connectionBar,
    (total) => welcomeReceived(total),
  );

  function saveState() {
    api.setState(state.persist(search.query()));
  }
  function hasActiveFilter() {
    return (
      Boolean(search.query()) ||
      state.checkedLevels.size !== LEVELS.length ||
      Boolean(state.selectedServer) ||
      Boolean(state.selectedSession)
    );
  }
  function updateCopyResultsControl() {
    elements.copyResults.hidden = !hasActiveFilter();
  }
  function requestInteraction() {
    updateFollowControl();
    updateModeLabel();
    request(true);
    // Analyze always shows the current filter, source, and run.
    if (views.active() === 'analysis') requestAnalysis();
  }
  function filterChanged() {
    state.filterChanged();
    updateCopyResultsControl();
    connectionBar.queryChanged();
    saveState();
    requestInteraction();
  }

  const eventContent = createEventPane(
    elements,
    state,
    api,
    scope,
    table,
    inspector,
    formatTimestamp,
    search,
    inspection,
    traceView,
    doctor,
    saveState,
    sourceLabel,
    (query) => viewUsage.via('inspector', () => chartOverTime(query)),
    pins,
  );
  scope.click(elements.searchChart, () => viewUsage.via('search', () => chartOverTime(search.query())));

  const [requestAutocomplete, cancelAutocomplete] = createAutocomplete(
    elements,
    state,
    api,
    scope,
    search,
    updateCopyResultsControl,
  );

  search.buildLevelMenu();

  search.updateLevelButtonLabel();

  updateFollowControl();

  updateModeLabel();

  updateCopyResultsControl();

  const [actionsMenu, addMenu, feedback, about, updateGuideStatus] = createMenus(elements, api, scope, createPopover);
  createFilterActions(elements, state, api, scope, popovers, search, hasActiveFilter);
  const [statusPanel, receiveOtlp, renderStatus, renderMemory, statusIssues, updateUpdateButton, receiver] =
    createStatusBar(elements, api, scope, numberFormat, sharePanel, createPopover, openIssues);
  const [startTour, welcomeReceived] = createOnboarding(elements, state, api, scope, views, popovers, saveState);
  const revealControl = createReveal(
    elements,
    [
      [elements.actionsMenu, actionsMenu],
      [elements.railAddMenu, addMenu],
      [elements.statusPanel, statusPanel],
      [elements.sharePanel, sharePanel],
    ],
    views,
    canOpen,
    openView,
  );
  if (globalThis.innerWidth > 0) api.postMessage({ type: 'panelSize', width: globalThis.innerWidth });

  /** Opens a view from its tab, loading what it shows. */
  function openView(tab: TabName) {
    if (tab === 'analysis') {
      views.show('analysis');
      requestAnalysis();
    } else if (tab === 'traces') traceList.show();
    else if (tab === 'metrics') metricList.show();
    else if (tab === 'compare') compareView.show();
    else if (tab === 'aiCalls') aiCalls.show();
    else if (tab === 'doctor') openIssues();
    else views.show(tab);
  }

  /**
   * Whether a tab can be opened now. The Issues tab is hidden except while its
   * view is open, so it can be opened whenever log doctor is on; every other tab
   * can be opened while it is shown.
   */
  function canOpen(tab: TabName): boolean {
    return tab === 'doctor' ? doctorEnabled : views.available(tab);
  }

  /** Shows log doctor's findings; their tab appears while they are open. */
  function openIssues() {
    if (!doctorEnabled) return;
    elements.doctor.hidden = false;
    views.show('doctor');
  }

  function viewChanged(view: ViewName, previous: ViewName) {
    restoreTab = undefined;
    if (previous === 'metrics') metricList.hide();
    if (previous === 'compare') compareView.hide();
    if (previous === 'aiCalls') aiCalls.hide();
    if (previous === 'traces') traceList.hide();
    if (previous === 'doctor') elements.doctor.hidden = true;
    // A selection belongs to its list; another tab has nothing to show beside it.
    if (view !== 'logs') inspector.close('event');
    if (view !== 'traces') inspector.close('trace');
    if (view !== 'aiCalls') inspector.close('aiCall');
    state.view = tabOf(view);
    tabRail.show(tabOf(view));
    saveState();
    viewUsage.shown(view);
  }

  scope.click(elements.clear, () => {
    // The host clears asynchronously. Reset the data-derived column picker
    // immediately, rather than leaving the previous session's fields visible
    // until its next snapshot arrives.
    state.columnFields = [];
    minimumSnapshotGeneration = Math.max(minimumSnapshotGeneration, (state.generation ?? 0) + 1);
    table.resetAutomaticColumns();
    table.updateColumns([], true);
    table.renderFieldList();
    search.clearAutocomplete();
    inspector.close('event');
    api.postMessage({ type: 'clear' });
    requestInteraction();
  });

  scope.listen(document, 'visibilitychange', () => {
    if (!document.hidden) request();
  });

  // A push should arrive whenever data actually changes; this is only a
  // safety net in case one is ever missed.
  const fallbackTimer = setInterval(() => request(), 5000);

  // The panel reopens on the tab it was left on: now when its tab is shown,
  // else once the first snapshot says whether it has data.
  views.show('logs');
  const left = state.view;
  if (left !== 'logs' && isTabName(left)) {
    if (canOpen(left)) viewUsage.via('restored', () => openView(left));
    else restoreTab = left;
  }

  request();
  connectionTab.resume();
  return {
    state,
    views,
    bridge,
    table,
    search,
    inspection,
    traceView,
    traceList,
    receive,
    dispose() {
      scope.dispose();
      clearInterval(fallbackTimer);
      disposeLive();
      cancelAutocomplete();
      window.removeEventListener('message', onMessage);
    },
  };
}
