import type { Elements } from '../dom';
import type { EventScope } from '../event-scope';
import type { createInspector } from '../inspector';
import type { TabRailItem } from '../tab-rail';
import type { WebviewApi } from '../types';
import type { ViewName } from '../views';
import { createTraceView } from './trace';
import { createTraceList } from './traces';

/**
 * The Requests tab and the request it opens beside its list: the list of operations and requests, and the
 * waterfall or log timeline in the inspector. A trace opened from anywhere else opens here too.
 */
export function createRequestsTab(
  elements: Elements,
  api: WebviewApi,
  scope: EventScope,
  panel: {
    views: { active(): ViewName; show(view: 'traces'): void };
    inspector: ReturnType<typeof createInspector>;
    showContext(id: number): void;
    applyQuery(query: string): void;
    openAiCall(traceId: string, spanId: string): void;
    formatTime(ms: number): string;
    receiver(): { running: boolean; endpoint?: string };
    rail(title: string, items: TabRailItem[]): void;
  },
) {
  const traceView = createTraceView(elements, api, scope, {
    showContext: panel.showContext,
    applyQuery: panel.applyQuery,
    openAiCall: panel.openAiCall,
    inspect: (title, key) => {
      // A trace opened from a log, a finding, or an AI call shows beside the list of requests.
      if (panel.views.active() !== 'traces') traceList.show();
      traceList.mark(key);
      panel.inspector.open(
        'trace',
        { title, tooltip: key.replace(/^request:/, 'Request '), body: [elements.traceView] },
        {
          closed: () => {
            traceView.hide();
            traceList.closed();
          },
        },
      );
    },
    inspecting: () => panel.inspector.kind() === 'trace',
  });
  const traceList = createTraceList(elements, api, scope, {
    showTrace: (traceId, name) => traceView.show(traceId, name),
    showRequest: (requestId, name) => traceView.showRequest(requestId, name),
    showContext: panel.showContext,
    formatTime: panel.formatTime,
    startReceiver: () => api.postMessage({ type: 'toggleOtlp', enabled: true }),
    receiver: panel.receiver,
    reveal: () => panel.views.show('traces'),
    visible: () => panel.views.active() === 'traces',
    rail: panel.rail,
  });
  /** Analyze's Requests button: the operation's requests, and its slowest trace when it has one. */
  function openOperation(operation: string, traceId?: string) {
    traceList.select(operation);
    if (traceId) traceView.show(traceId, operation);
  }
  return { traceView, traceList, openOperation };
}
