import { parseLogLine } from '../log-event';
import type { LogStore, PageOptions } from '../log-store';
import { textReader } from '../query/query';
import { sharedPrefixOf } from '../shared-session';
import { spanLine, type Span } from './otlp';
import type { SpanStore } from './traces';

/** A search, a source, a run, or levels, as the Logs table is filtered by. */
export type TraceScope = Pick<PageOptions, 'query' | 'serverId' | 'sessionId' | 'levels'>;

const traceIdOf = textReader('traceId');

/** Whether a scope leaves anything out. */
export function narrows({ query, serverId, sessionId, levels }: TraceScope): boolean {
  return !!query?.trim() || serverId !== undefined || sessionId !== undefined || levels !== undefined;
}

/**
 * The traces with a log or a span that a scope matches, each with all of its spans: a search for one service's
 * errors is answered with whole requests, not with calls cut off from who made them. Traces of a shared session are
 * among them only when the scope is one of that session's sources or runs.
 */
export function* tracesIn(
  scope: TraceScope,
  store: Pick<LogStore, 'exportEvents' | 'filterFor'>,
  spans: Pick<SpanStore, 'entries'>,
): Generator<[string, readonly Span[]]> {
  const matched = new Set<string>();
  for (const event of store.exportEvents(scope)) {
    const traceId = traceIdOf(event)?.toLowerCase();
    if (traceId) matched.add(traceId);
  }
  // Most spans have no row in the table, so each is matched as the row it would have.
  const matches = store.filterFor(scope);
  const now = new Date();
  const session = sharedPrefixOf(scope.serverId ?? scope.sessionId);
  const asRow = (span: Span) => ({
    ...parseLogLine(spanLine(span), 'otlp', 0, now),
    serverId: `${session}otel:${span.service}`,
    server: `OTel · ${span.service}`,
    ...(span.sessionId ? { sessionId: span.sessionId } : {}),
  });
  for (const [traceId, trace] of spans.entries(session !== ''))
    if (
      sharedPrefixOf(trace[0]?.sessionId) === session &&
      (matched.has(traceId) || trace.some((span) => matches(asRow(span))))
    )
      yield [traceId, trace];
}
