import type { MapPart } from '../../core/otel/service-map';
import type { PanelOnlyAction } from '../../core/panel-usage';
import type { Filter, HostMessage } from '../../protocol/messages';
import type { TraceViewMessage } from '../../protocol/trace-view-messages';
import type { Elements } from '../dom';
import type { EventScope } from '../event-scope';
import type { createInspector } from '../inspector';
import type { ViewerState } from '../state';
import type { TabRailItem } from '../tab-rail';
import type { WebviewApi } from '../types';
import type { ViewName } from '../views';
import { createFlameGraph } from './flame-graph';
import { createServiceMap } from './service-map';
import { createTraceView } from './trace';
import { createTraceCompare } from './trace-compare';
import { createTraceList, receiverButton } from './traces';

type ViewError = Extract<HostMessage, { type: 'viewError' }>;

/**
 * The Requests tab and the request it opens beside its list: the list of operations and requests or the service map
 * in its place, and in the inspector the waterfall, flame graph, log timeline, or comparison of one. A trace opened from
 * anywhere else opens here too.
 */
export function createRequestsTab(
  elements: Elements,
  api: WebviewApi,
  scope: EventScope,
  panel: {
    views: { active(): ViewName; show(view: 'traces'): void };
    inspector: ReturnType<typeof createInspector>;
    state: ViewerState;
    saveState(): void;
    /** The search, source, run, and levels the panel is filtered by. */
    filter(): Filter;
    used(action: PanelOnlyAction): void;
    showContext(id: number): void;
    applyQuery(query: string): void;
    openAiCall(traceId: string, spanId: string): void;
    formatTime(ms: number): string;
    receiver(): { running: boolean; endpoint?: string };
    rail(title: string, items: TabRailItem[]): void;
  },
) {
  const { state } = panel;
  const flameGraph = createFlameGraph(elements, api, scope, { select: (spanId) => traceView.select(spanId) });
  const traceCompare = createTraceCompare(elements, api, scope, {
    formatTime: panel.formatTime,
    others: () => list.requests(),
    loadOthers: () => list.load(),
  });
  const traceView = createTraceView(elements, api, scope, {
    showContext: panel.showContext,
    applyQuery: panel.applyQuery,
    openAiCall: panel.openAiCall,
    inspect: (title, key) => {
      // A trace opened from a log, a finding, or an AI call shows beside the list of requests.
      if (panel.views.active() !== 'traces') show();
      list.mark(key);
      panel.inspector.open(
        'trace',
        { title, tooltip: key.replace(/^request:/, 'Request '), body: [elements.traceView] },
        {
          closed: () => {
            traceView.hide();
            list.closed();
          },
        },
      );
    },
    inspecting: () => panel.inspector.kind() === 'trace',
    flame: flameGraph,
    compare: traceCompare,
    remembered: {
      get mode() {
        return state.traceMode;
      },
      choose: (mode) => {
        state.traceMode = mode;
        panel.saveState();
        if (mode === 'flame') panel.used('flame_graph');
        else if (mode === 'compare') panel.used('compare_traces');
      },
    },
  });
  const shows = (map: boolean) => panel.views.active() === 'traces' && state.requestsMap === map;
  const startReceiver = () => api.postMessage({ type: 'toggleOtlp', enabled: true });
  const hidden = new Set<string>();
  const list = createTraceList(elements, api, scope, {
    showTrace: (traceId, name) => traceView.show(traceId, name),
    showRequest: (requestId, name) => traceView.showRequest(requestId, name),
    showContext: panel.showContext,
    formatTime: panel.formatTime,
    startReceiver,
    receiver: panel.receiver,
    reveal: () => panel.views.show('traces'),
    visible: () => shows(false),
    rail: panel.rail,
    hidden,
  });
  const serviceMap = createServiceMap(elements, api, scope, {
    filter: panel.filter,
    visible: () => shows(true),
    hidden,
    rail: panel.rail,
    receiver: panel.receiver,
    receiverButton,
    showSpan: (traceId, spanId) => traceView.showSpan(traceId, spanId),
    showRequests: (part: MapPart & Filter, title) => {
      setMap(false);
      list.showThrough(part, title);
    },
    showLogs: panel.applyQuery,
  });

  /** Puts the list or the map in place; the caller loads what it shows. */
  function setMap(map: boolean) {
    if (state.requestsMap !== map) {
      state.requestsMap = map;
      panel.saveState();
    }
    elements.requestsList.ariaPressed = String(!map);
    elements.requestsMap.ariaPressed = String(map);
    if (map) {
      list.hide();
      for (const part of ['requestsEmpty', 'requestOperations', 'requestRecent', 'requestsHint'] as const)
        elements[part].hidden = true;
    } else serviceMap.hide();
  }

  /** Shows the tab: the list or the map, whichever was chosen last. */
  function show() {
    setMap(state.requestsMap);
    if (!state.requestsMap) return list.show();
    panel.views.show('traces');
    serviceMap.show();
  }

  scope.click(elements.requestsList, () => {
    if (!state.requestsMap) return;
    setMap(false);
    list.show();
  });
  scope.click(elements.requestsMap, () => {
    if (state.requestsMap) return;
    setMap(true);
    panel.used('service_map');
    serviceMap.show();
  });

  /** Analyze's Requests button: the operation's requests, and its slowest trace when it has one. */
  function openOperation(operation: string, traceId?: string) {
    setMap(false);
    list.select(operation);
    if (traceId) traceView.show(traceId, operation);
  }

  /** The host's answers for the service map, a flame graph, and a comparison, each to the view that asked. */
  function receive(message: TraceViewMessage) {
    if (message.type === 'serviceMap') serviceMap.receive(message);
    else if (message.type === 'flameGraph') flameGraph.receive(message.graph);
    else if (message.type === 'compareTraces') traceCompare.receive(message.comparison);
    else traceCompare.receiveCandidates(message);
  }

  /** Hands a failed request to the view that made it; false when it was not one of this tab's. */
  function fail({ view, requestId, traceId, spanId, message }: ViewError): boolean {
    if (view === 'traces') list.fail(message);
    else if (view === 'trace') traceView.fail(traceId, message);
    else if (view === 'span') traceView.failSpan(traceId, spanId, message);
    else if (view === 'serviceMap') serviceMap.fail(requestId, message);
    else if (view === 'flameGraph') flameGraph.fail(traceId, message);
    else if (view === 'compareTraces' || view === 'compareCandidates') traceCompare.fail(traceId, message);
    else return false;
    return true;
  }

  const traceList = {
    ...list,
    show,
    hide: () => {
      list.hide();
      serviceMap.hide();
    },
    update: (basis: string) => {
      list.update(basis);
      serviceMap.update(basis);
    },
    receive: (message: Parameters<typeof list.receive>[0]) => {
      list.receive(message);
      traceCompare.othersChanged();
    },
    receiverChanged: () => {
      list.receiverChanged();
      serviceMap.receiverChanged();
    },
  };
  return { traceView, traceList, openOperation, receive, fail, filterChanged: serviceMap.filterChanged };
}
