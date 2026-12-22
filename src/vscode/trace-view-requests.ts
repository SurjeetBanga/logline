import type { HostMessage } from '../protocol/messages';
import type { TraceViewRequest } from '../protocol/trace-view-messages';
import type { TelemetryViews } from './telemetry-views';

export type TraceViews = Pick<TelemetryViews, 'serviceMap' | 'flameGraph' | 'compareTraces' | 'compareCandidates'>;

/** Answers a trace view request, or says why it could not, so that the view asking is never left waiting. */
export function answerTraceView(views: TraceViews, msg: TraceViewRequest): HostMessage {
  try {
    switch (msg.type) {
      case 'serviceMap': {
        const { type, requestId, ...filter } = msg;
        return { type, ...(requestId !== undefined ? { requestId } : {}), map: views.serviceMap(filter) };
      }
      case 'flameGraph':
        return { type: msg.type, graph: views.flameGraph(msg.traceId) };
      case 'compareTraces':
        return { type: msg.type, comparison: views.compareTraces(msg.a, msg.b) };
      case 'compareCandidates':
        return { type: msg.type, ...views.compareCandidates(msg.traceId) };
    }
  } catch (error) {
    const traceId = msg.type === 'serviceMap' ? undefined : msg.type === 'compareTraces' ? msg.b : msg.traceId;
    return {
      type: 'viewError',
      view: msg.type,
      ...(msg.type === 'serviceMap' && msg.requestId !== undefined ? { requestId: msg.requestId } : {}),
      ...(traceId ? { traceId: traceId.toLowerCase() } : {}),
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
