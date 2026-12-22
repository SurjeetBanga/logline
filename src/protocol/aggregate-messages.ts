import { AGGREGATE_LIMITS, type AggregateResult } from '../core/query/aggregate';

/** The summary a search ends in, such as `level:error | count by route`, over the logs its filters match. */
export interface AggregateRequest {
  type: 'aggregate';
  requestId?: number;
  /** The whole search, its stage included. */
  query?: string;
  serverId?: string;
  sessionId?: string;
  levels?: string[];
  from?: number;
  to?: number;
  /** Groups to list: `AGGREGATE_LIMITS.groups` unless given, and at most `AGGREGATE_LIMITS.maxGroups`. */
  limit?: number;
}

/** The answer to an `aggregate` request: `result`, or why the search could not be summarized. */
export interface AggregateMessage {
  type: 'aggregate';
  requestId?: number;
  result?: AggregateResult;
  error?: string;
}

/** Check an `aggregate` message from the panel; `filter` is its query, source, run, and levels, already read. */
export function parseAggregateRequest(
  msg: Record<string, unknown>,
  filter: Pick<AggregateRequest, 'query' | 'serverId' | 'sessionId' | 'levels'>,
): AggregateRequest {
  const time = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
  const count = (value: unknown) =>
    Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : undefined;
  const limit = count(msg.limit);
  return {
    type: 'aggregate',
    ...filter,
    from: time(msg.from),
    to: time(msg.to),
    requestId: count(msg.requestId),
    ...(limit ? { limit: Math.min(limit, AGGREGATE_LIMITS.maxGroups) } : {}),
  };
}
