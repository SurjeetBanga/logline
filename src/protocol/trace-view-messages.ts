// Views drawn from the retained spans: the service map, one trace's flame graph, and two traces compared.
import type { FlameGraph } from '../core/otel/flame-graph';
import type { MapPart, ServiceMap } from '../core/otel/service-map';
import type { CompareCandidates, TraceComparison } from '../core/otel/trace-compare';
import { isTraceId } from '../core/request-list';
import type { Filter } from './messages';

export type TraceViewRequest =
  /**
   * Which services called which, over every retained trace, or with a filter over the traces with a log or a span
   * that it matches. A matched trace is read whole, so a service's calls show even when the filter names only it.
   */
  | ({ type: 'serviceMap'; requestId?: number } & Filter)
  | { type: 'flameGraph'; traceId: string }
  /** What `b` did differently from `a`: every difference is `b` less `a`. */
  | { type: 'compareTraces'; a: string; b: string }
  /** Traces of the same operation to compare one with. */
  | { type: 'compareCandidates'; traceId: string };

/** The answer to each request, by the same type; ids are in lower case, as the span store keeps them. */
export type TraceViewMessage =
  | { type: 'serviceMap'; requestId?: number; map: ServiceMap }
  | { type: 'flameGraph'; graph: FlameGraph }
  | { type: 'compareTraces'; comparison: TraceComparison }
  | ({ type: 'compareCandidates' } & CompareCandidates);

/** What a failed request was for, in a `viewError`. */
export type TraceViewType = TraceViewRequest['type'];

/** A search longer than this is not one a person typed. */
const MAX_QUERY = 16384;
const MAX_LEVELS = 32;
/** A source or node id longer than this is not one that was sent. */
const MAX_ID = 4096;

const textOf = (value: unknown, limit: number) =>
  typeof value === 'string' && value && value.length <= limit ? value : undefined;

/** A map's filter, its values checked, or undefined when its search cannot be read. */
function parseMapFilter(msg: Record<string, unknown>): Filter | undefined {
  // A search that cannot be read is refused rather than answered with a map of everything.
  if (typeof msg.query === 'string' && msg.query.length > MAX_QUERY) return undefined;
  const query = textOf(msg.query, MAX_QUERY);
  const serverId = textOf(msg.serverId, MAX_ID);
  const sessionId = textOf(msg.sessionId, 128);
  // No levels at all matches nothing, as elsewhere; leaving them out matches every level.
  const levels = Array.isArray(msg.levels)
    ? msg.levels.filter((level): level is string => typeof level === 'string').slice(0, MAX_LEVELS)
    : undefined;
  return {
    ...(query ? { query } : {}),
    ...(serverId ? { serverId } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(levels ? { levels } : {}),
  };
}

/** The part of a service map whose requests are asked for, with the map's filter. */
export function parseMapPart(value: unknown): (MapPart & Filter) | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const part = value as Record<string, unknown>;
  const to = textOf(part.to, MAX_ID);
  const from = textOf(part.from, MAX_ID);
  const filter = parseMapFilter(part);
  return to && filter ? { ...(from ? { from } : {}), to, ...filter } : undefined;
}

/** A trace view request from the panel, its values checked, or undefined when it is not one or lacks a trace. */
export function parseTraceViewRequest(msg: Record<string, unknown>): TraceViewRequest | undefined {
  const trace = (key: string) => {
    const value = textOf(msg[key], 128);
    return isTraceId(value) ? value : undefined;
  };
  switch (msg.type) {
    case 'serviceMap': {
      const filter = parseMapFilter(msg);
      if (!filter) return undefined;
      const requestId =
        Number.isSafeInteger(msg.requestId) && (msg.requestId as number) >= 0 ? msg.requestId : undefined;
      return {
        type: msg.type,
        ...filter,
        ...(requestId !== undefined ? { requestId: requestId as number } : {}),
      };
    }
    case 'flameGraph':
    case 'compareCandidates': {
      const traceId = trace('traceId');
      return traceId ? { type: msg.type, traceId } : undefined;
    }
    case 'compareTraces': {
      const a = trace('a'),
        b = trace('b');
      return a && b ? { type: msg.type, a, b } : undefined;
    }
    default:
      return undefined;
  }
}
