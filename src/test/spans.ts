import type { Attributes, Span } from '../core/otel/otlp';

const KINDS = { internal: 1, server: 2, client: 3, producer: 4, consumer: 5 };

/** A span that ran from `from` to `to` in ms; `id` and `parent` are short names, and the trace is `t` unless given. */
export function testSpan(
  id: string,
  service: string,
  name: string,
  [from, to]: [number, number],
  more: {
    parent?: string;
    kind?: keyof typeof KINDS;
    error?: boolean;
    trace?: string;
    attributes?: Attributes;
    links?: Span['links'];
  } = {},
): Span {
  return {
    traceId: more.trace ?? 't',
    spanId: id,
    ...(more.parent ? { parentSpanId: more.parent } : {}),
    name,
    kind: KINDS[more.kind ?? 'internal'],
    startMs: from,
    endMs: to,
    service,
    attributes: more.attributes ?? {},
    events: [],
    ...(more.links ? { links: more.links } : {}),
    status: { code: more.error ? 2 : 0 },
  };
}

/** Spans by trace, as the span store gives them. */
export function byTrace(spans: readonly Span[]): [string, Span[]][] {
  const traces = new Map<string, Span[]>();
  for (const span of spans) traces.set(span.traceId, [...(traces.get(span.traceId) ?? []), span]);
  return [...traces];
}
