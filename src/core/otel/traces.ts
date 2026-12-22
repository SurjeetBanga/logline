import { genAiOperation, readGenAiCall, type GenAiCall, type GenAiKind } from './gen-ai';
import { isGenAiContentKey, spanDurationMs, SPAN_KINDS, type AttrValue, type Span } from './otlp';
import { getField } from '../query/query';
import { sharedPrefixOf } from '../shared-session';
import type { LogEvent } from '../types';

// Approximate retained size of a span: its strings and attribute JSON, plus overhead.
function spanBytes(span: Span): number {
  let bytes = 256 + (span.name.length + span.service.length) * 2 + JSON.stringify(span.attributes).length * 2;
  for (const event of span.events) bytes += 64 + event.name.length * 2 + JSON.stringify(event.attributes).length * 2;
  // Two ids and their object.
  bytes += (span.links?.length ?? 0) * 160;
  return bytes;
}

/** Spans grouped by trace, bounded by count and approximate size; the oldest received spans go first. */
export class SpanStore {
  // Span ids per trace make duplicate checks constant time in traces with many spans.
  private readonly traces = new Map<string, { spans: Span[]; ids: Set<string> }>();
  private queue: ({ span: Span; bytes: number; genAi: boolean } | undefined)[] = [];
  private head = 0;
  private count = 0;
  private bytes = 0;
  private genAi = 0;
  /** Bumps whenever spans are added or removed, for change detection. */
  revision = 0;
  /** Bumps only when GenAI spans are added or removed, so the AI calls view ignores other traffic. */
  genAiRevision = 0;

  constructor(
    public maxSpans = 20000,
    public maxBytes = 64 * 1024 * 1024,
  ) {}

  get size(): number {
    return this.count;
  }

  /** Retained GenAI spans: model calls, tool executions, and agent runs. */
  get genAiCount(): number {
    return this.genAi;
  }

  add(span: Span): boolean {
    let trace = this.traces.get(span.traceId);
    // Exporters retry failed batches, which can resend spans already stored.
    if (trace?.ids.has(span.spanId)) return false;
    const bytes = spanBytes(span);
    if (bytes > this.maxBytes) return false;
    if (!trace) {
      trace = { spans: [], ids: new Set() };
      this.traces.set(span.traceId, trace);
    }
    trace.spans.push(span);
    trace.ids.add(span.spanId);
    const genAi = genAiOperation(span) !== undefined;
    this.queue.push({ span, bytes, genAi });
    this.count++;
    this.bytes += bytes;
    if (genAi) {
      this.genAi++;
      this.genAiRevision++;
    }
    while (this.count > this.maxSpans || this.bytes > this.maxBytes) this.evict();
    this.revision++;
    return true;
  }

  trace(traceId: string): readonly Span[] {
    return this.traces.get(traceId.toLowerCase())?.spans ?? [];
  }

  /** Every retained trace with its spans; without `shared`, only those received here, not opened from a session. */
  *entries(shared = true): IterableIterator<[string, readonly Span[]]> {
    for (const [traceId, trace] of this.traces)
      if (shared || !sharedPrefixOf(trace.spans[0]?.sessionId)) yield [traceId, trace.spans];
  }

  get traceCount(): number {
    return this.traces.size;
  }

  clear(): void {
    this.traces.clear();
    this.queue = [];
    this.head = 0;
    this.count = 0;
    this.bytes = 0;
    this.genAi = 0;
    this.revision++;
    this.genAiRevision++;
  }

  private evict(): void {
    const entry = this.queue[this.head];
    this.queue[this.head++] = undefined;
    if (this.head > 1024 && this.head * 2 > this.queue.length) {
      this.queue = this.queue.slice(this.head);
      this.head = 0;
    }
    if (!entry) return;
    const { span } = entry;
    this.count--;
    this.bytes -= entry.bytes;
    if (entry.genAi) {
      this.genAi--;
      this.genAiRevision++;
    }
    const trace = this.traces.get(span.traceId);
    if (!trace) return;
    // Spans leave in arrival order, so the evicted span is normally first.
    const index = trace.spans.indexOf(span);
    if (index !== -1) trace.spans.splice(index, 1);
    trace.ids.delete(span.spanId);
    if (!trace.spans.length) this.traces.delete(span.traceId);
  }
}

export interface TraceRow {
  spanId: string;
  parentSpanId?: string;
  name: string;
  service: string;
  kind: string;
  /** Milliseconds from the start of the trace. */
  offsetMs: number;
  durationMs: number;
  /** Time not covered by any child span: work the operation did itself. */
  selfMs: number;
  depth: number;
  error: boolean;
  statusMessage?: string;
  /** On the chain of spans that determined when the trace finished. */
  critical: boolean;
  attributes: Record<string, AttrValue>;
  events: { offsetMs: number; name: string }[];
  /** For a GenAI span, what to show beside its name: the model or tool, and its tokens. */
  genAi?: {
    kind: GenAiKind;
    label: string;
    inputTokens?: number;
    outputTokens?: number;
    /** For an agent run, the model calls beneath it in the trace and their tokens. */
    modelCalls?: { calls: number; inputTokens: number; outputTokens: number };
  };
}

/** Everything kept about one span, for the details under its row in the waterfall. */
export interface SpanDetail {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  service: string;
  kind: string;
  /** The instrumentation library that made the span. */
  scope?: string;
  startMs: number;
  durationMs: number;
  /** Time not covered by any child span. */
  selfMs: number;
  error: boolean;
  statusMessage?: string;
  /** Every attribute kept, less prompts and responses, which the AI calls view shows. */
  attributes: Record<string, AttrValue>;
  /** Events with their attributes; `offsetMs` is from the start of the span. */
  events: { offsetMs: number; name: string; attributes: Record<string, AttrValue> }[];
}

const withoutGenAiContent = (attributes: Record<string, AttrValue>) =>
  Object.fromEntries(Object.entries(attributes).filter(([key]) => !isGenAiContentKey(key)));

/** One span of a trace in full, or nothing once it is no longer retained. */
export function spanDetail(spans: readonly Span[], spanId: string): SpanDetail | undefined {
  const span = spans.find((candidate) => candidate.spanId === spanId);
  if (!span) return undefined;
  const children = spans.filter((candidate) => candidate.parentSpanId === spanId && candidate !== span);
  return {
    traceId: span.traceId,
    spanId: span.spanId,
    ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
    name: span.name,
    service: span.service,
    kind: SPAN_KINDS[span.kind] ?? 'unspecified',
    ...(span.scope ? { scope: span.scope } : {}),
    startMs: span.startMs,
    durationMs: spanDurationMs(span),
    selfMs: selfTimeMs(span, children),
    error: span.status.code === 2,
    ...(span.status.message ? { statusMessage: span.status.message } : {}),
    attributes: withoutGenAiContent(span.attributes),
    events: span.events.map((event) => ({
      offsetMs: roundMs(event.timeMs - span.startMs),
      name: event.name,
      attributes: withoutGenAiContent(event.attributes),
    })),
  };
}

export interface TraceLogInput {
  id: number;
  level: string;
  message: string;
  timeMs?: number;
  spanId?: string;
  server?: string;
}
export interface TraceLog {
  id: number;
  level: string;
  message: string;
  offsetMs?: number;
  spanId?: string;
  /** The log's span was received but is not among the rows, because the trace has more spans than the display limit. */
  spanOmitted?: true;
  server?: string;
}

/** Spans of one operation in one service, ranked by the time they spent themselves. */
export interface TraceHotspot {
  service: string;
  name: string;
  count: number;
  selfMs: number;
  /** Share of the self time of every span in the trace, from 0 to 1. */
  share: number;
  errors: number;
}

export interface TraceView {
  traceId: string;
  startMs?: number;
  durationMs: number;
  services: string[];
  spans: TraceRow[];
  errors: number;
  /** Spans beyond the display limit. */
  omitted: number;
  /** Operations that spent the most time themselves, most first. */
  hotspots: TraceHotspot[];
  logs: TraceLog[];
  /** More logs matched the trace than were read, so `logs` holds the newest of them. */
  logsLimited?: true;
}

const MAX_ROW_ATTRIBUTES = 24;
const MAX_HOTSPOTS = 8;

/** Milliseconds to the microsecond. */
export const roundMs = (ms: number) => Math.round(ms * 1000) / 1000;

/**
 * A span's duration less the time its children cover. Children are clipped
 * to the span and overlapping ones count once, so parallel calls are not
 * subtracted twice and work that outlives its parent is not subtracted at all.
 */
export function selfTimeMs(
  span: Pick<Span, 'startMs' | 'endMs'>,
  children: readonly Pick<Span, 'startMs' | 'endMs'>[],
): number {
  const intervals = children
    .map((child) => [Math.max(child.startMs, span.startMs), Math.min(child.endMs, span.endMs)] as const)
    .filter(([start, end]) => end > start)
    .sort((a, b) => a[0] - b[0]);
  let covered = 0,
    start = -Infinity,
    end = -Infinity;
  for (const [childStart, childEnd] of intervals) {
    if (childStart > end) {
      if (end > start) covered += end - start;
      start = childStart;
      end = childEnd;
    } else if (childEnd > end) end = childEnd;
  }
  if (end > start) covered += end - start;
  return roundMs(Math.max(0, span.endMs - span.startMs - covered));
}

/**
 * Log entries for a trace view, oldest first, from events matching a trace
 * id. A span's own table row is left out when its span is drawn anyway.
 */
export function traceLogs(
  events: readonly LogEvent[],
  traceId: string,
  hasSpans: boolean,
  message: (event: LogEvent) => string = (event) => event.message ?? '',
): TraceLogInput[] {
  return correlatedLogs(
    events,
    'traceId',
    traceId,
    message,
    (event) => !(hasSpans && getField(event, 'kind') === 'span'),
  );
}

/**
 * Log entries for a request's timeline, oldest first, from the events whose `field` is `id`: a trace id, compared
 * without case, or a request id, compared exactly.
 */
export function correlatedLogs(
  events: readonly LogEvent[],
  field: 'traceId' | 'requestId',
  id: string,
  message: (event: LogEvent) => string = (event) => event.message ?? '',
  keep: (event: LogEvent) => boolean = () => true,
): TraceLogInput[] {
  const matches =
    field === 'traceId'
      ? (event: LogEvent) => String(getField(event, field) ?? '').toLowerCase() === id
      : (event: LogEvent) => String(getField(event, field) ?? '') === id;
  return events
    .filter((event) => matches(event) && keep(event))
    .sort((a, b) => a.id - b.id)
    .map((event) => {
      const spanId = getField(event, 'spanId');
      return {
        id: event.id,
        level: event.level,
        message: message(event),
        timeMs: event.timestampMs,
        spanId: typeof spanId === 'string' ? spanId.toLowerCase() : undefined,
        server: event.server,
      };
    });
}

/**
 * Arrange a trace's spans as a depth-first waterfall. Spans whose parent was
 * not received become roots. The critical path follows, from the root that
 * ends last, the child that ends last at each level.
 */
export function buildTrace(
  traceId: string,
  spans: readonly Span[],
  logs: TraceLogInput[] = [],
  limit = 2000,
): TraceView {
  const byId = new Map(spans.map((span) => [span.spanId, span]));
  const children = new Map<string, Span[]>();
  const roots: Span[] = [];
  for (const span of spans) {
    if (span.parentSpanId && span.parentSpanId !== span.spanId && byId.has(span.parentSpanId)) {
      const list = children.get(span.parentSpanId) ?? [];
      list.push(span);
      children.set(span.parentSpanId, list);
    } else roots.push(span);
  }
  const byStart = (a: Span, b: Span) => a.startMs - b.startMs || a.endMs - b.endMs;
  roots.sort(byStart);
  for (const list of children.values()) list.sort(byStart);

  const critical = new Set<string>();
  let node = roots.reduce<Span | undefined>(
    (latest, span) => (!latest || span.endMs > latest.endMs ? span : latest),
    undefined,
  );
  while (node && !critical.has(node.spanId)) {
    critical.add(node.spanId);
    node = (children.get(node.spanId) ?? []).reduce<Span | undefined>(
      (latest, span) => (!latest || span.endMs >= latest.endMs ? span : latest),
      undefined,
    );
  }

  let startMs: number | undefined, endMs: number | undefined;
  for (const span of spans) {
    if (startMs === undefined || span.startMs < startMs) startMs = span.startMs;
    if (endMs === undefined || span.endMs > endMs) endMs = span.endMs;
  }
  // Without spans, the trace's logs alone set its time range.
  if (!spans.length)
    for (const log of logs) {
      if (log.timeMs === undefined) continue;
      if (startMs === undefined || log.timeMs < startMs) startMs = log.timeMs;
      if (endMs === undefined || log.timeMs > endMs) endMs = log.timeMs;
    }
  const selfMs = new Map(spans.map((span) => [span.spanId, selfTimeMs(span, children.get(span.spanId) ?? [])]));
  const calls = new Map<string, GenAiCall>();
  for (const span of spans) {
    const call = readGenAiCall(span);
    if (call) calls.set(span.spanId, call);
  }
  const rows: TraceRow[] = [];
  const visited = new Set<string>();
  // An explicit stack keeps malformed, deeply nested traces from overflowing the call stack.
  const stack: { span: Span; depth: number }[] = roots
    .slice()
    .reverse()
    .map((span) => ({ span, depth: 0 }));
  while (stack.length) {
    const { span, depth } = stack.pop()!;
    if (visited.has(span.spanId)) continue;
    visited.add(span.spanId);
    if (rows.length < limit)
      rows.push({
        spanId: span.spanId,
        parentSpanId: span.parentSpanId,
        name: span.name,
        service: span.service,
        kind: SPAN_KINDS[span.kind] ?? 'unspecified',
        offsetMs: span.startMs - (startMs ?? span.startMs),
        durationMs: spanDurationMs(span),
        selfMs: selfMs.get(span.spanId) ?? 0,
        depth,
        error: span.status.code === 2,
        statusMessage: span.status.message,
        critical: critical.has(span.spanId),
        // Prompts and responses are read in the AI calls view, not in a span's tooltip.
        attributes: Object.fromEntries(
          Object.entries(span.attributes)
            .filter(([key]) => !isGenAiContentKey(key))
            .slice(0, MAX_ROW_ATTRIBUTES),
        ),
        events: span.events
          .slice(0, 16)
          .map((event) => ({ offsetMs: event.timeMs - (startMs ?? event.timeMs), name: event.name })),
        ...genAiChip(span, calls, children),
      });
    for (const child of (children.get(span.spanId) ?? []).slice().reverse())
      stack.push({ span: child, depth: depth + 1 });
  }
  const shownIds = new Set(rows.map((row) => row.spanId));
  return {
    traceId,
    startMs,
    durationMs: startMs === undefined || endMs === undefined ? 0 : Math.round((endMs - startMs) * 1000) / 1000,
    services: [...new Set(spans.map((span) => span.service))].sort(),
    spans: rows,
    errors: spans.filter((span) => span.status.code === 2).length,
    omitted: Math.max(0, visited.size - rows.length),
    hotspots: hotspots(spans, selfMs),
    logs: logs.map(({ timeMs, ...log }) => ({
      ...log,
      offsetMs: timeMs === undefined || startMs === undefined ? undefined : timeMs - startMs,
      // A log of a received span that the rows leave out is not unlinked; it says so.
      ...(log.spanId && byId.has(log.spanId) && !shownIds.has(log.spanId) ? { spanOmitted: true as const } : {}),
    })),
  };
}

function genAiChip(
  span: Span,
  calls: ReadonlyMap<string, GenAiCall>,
  children: ReadonlyMap<string, Span[]>,
): Pick<TraceRow, 'genAi'> {
  const call = calls.get(span.spanId);
  if (!call) return {};
  const label =
    call.kind === 'tool' ? `tool · ${call.tool ?? call.name}` : (call.model ?? call.agent ?? call.operation);
  return {
    genAi: {
      kind: call.kind,
      label,
      ...(call.inputTokens !== undefined ? { inputTokens: call.inputTokens } : {}),
      ...(call.outputTokens !== undefined ? { outputTokens: call.outputTokens } : {}),
      ...(call.kind === 'agent' ? modelCallsBeneath(span, calls, children) : {}),
    },
  };
}

/** The model calls an agent run made, directly or through nested agents and tools. */
function modelCallsBeneath(
  span: Span,
  calls: ReadonlyMap<string, GenAiCall>,
  children: ReadonlyMap<string, Span[]>,
): { modelCalls?: { calls: number; inputTokens: number; outputTokens: number } } {
  const totals = { calls: 0, inputTokens: 0, outputTokens: 0 };
  const seen = new Set([span.spanId]);
  const stack = [...(children.get(span.spanId) ?? [])];
  while (stack.length) {
    const child = stack.pop()!;
    if (seen.has(child.spanId)) continue;
    seen.add(child.spanId);
    const call = calls.get(child.spanId);
    if (call?.kind === 'model') {
      totals.calls++;
      totals.inputTokens += call.inputTokens ?? 0;
      totals.outputTokens += call.outputTokens ?? 0;
    }
    stack.push(...(children.get(child.spanId) ?? []));
  }
  return totals.calls ? { modelCalls: totals } : {};
}

/** Spans grouped by service and operation, covering every span, including those beyond the display limit. */
function hotspots(spans: readonly Span[], selfMs: ReadonlyMap<string, number>): TraceHotspot[] {
  const groups = new Map<string, TraceHotspot>();
  let total = 0;
  for (const span of spans) {
    const self = selfMs.get(span.spanId) ?? 0;
    total += self;
    const key = `${span.service}\u0000${span.name}`;
    const group = groups.get(key) ?? {
      service: span.service,
      name: span.name,
      count: 0,
      selfMs: 0,
      share: 0,
      errors: 0,
    };
    group.count++;
    group.selfMs += self;
    if (span.status.code === 2) group.errors++;
    groups.set(key, group);
  }
  return [...groups.values()]
    .filter((group) => group.selfMs > 0)
    .sort((a, b) => b.selfMs - a.selfMs || a.name.localeCompare(b.name))
    .slice(0, MAX_HOTSPOTS)
    .map((group) => ({
      ...group,
      selfMs: roundMs(group.selfMs),
      share: total > 0 ? Math.round((group.selfMs / total) * 1000) / 1000 : 0,
    }));
}

/** One row of the trace list: a request across services, from its spans or its logs. */
export interface TraceSummary {
  traceId: string;
  /** The root operation; without spans, the first request its logs name, else its first log message. */
  name: string;
  /** The service of the root span, or the source of the first log. */
  service?: string;
  services: string[];
  startMs?: number;
  durationMs: number;
  spans: number;
  logs: number;
  errors: number;
}

/**
 * Recent traces, newest first: every retained trace with spans, plus trace
 * ids that only appear in logs (JSON logs that carry a trace id).
 *
 * @param events Retained events that have a trace id, in any order.
 */
export function summarizeTraces(
  traces: Iterable<[string, readonly Span[]]>,
  events: readonly LogEvent[],
  limit = 200,
): TraceSummary[] {
  const summaries = new Map<string, TraceSummary>();
  for (const [traceId, spans] of traces) {
    if (!spans.length) continue;
    let root: Span | undefined;
    let start = Infinity,
      end = -Infinity,
      errors = 0;
    const ids = new Set<string>();
    const services = new Set<string>();
    for (const span of spans) {
      ids.add(span.spanId);
      services.add(span.service);
    }
    for (const span of spans) {
      if (span.startMs < start) start = span.startMs;
      if (span.endMs > end) end = span.endMs;
      if (span.status.code === 2) errors++;
      const isRoot = !span.parentSpanId || !ids.has(span.parentSpanId);
      if (isRoot && (!root || span.startMs < root.startMs)) root = span;
    }
    summaries.set(traceId, {
      traceId,
      name: root?.name ?? spans[0].name,
      service: root?.service,
      services: [...services].sort(),
      startMs: start,
      durationMs: Math.round((end - start) * 1000) / 1000,
      spans: spans.length,
      logs: 0,
      errors,
    });
  }
  const logOnly = new Map<
    string,
    { first: LogEvent; named?: { id: number; operation: string }; start: number; end: number; services: Set<string> }
  >();
  for (const event of events) {
    const value = getField(event, 'traceId');
    // A span's own table row is written with `kind` at the top, so its fields are read directly: most
    // logs have no `kind`, and looking for one under other names costs more than the rest of this loop.
    if (typeof value !== 'string' || !value || event.fields?.kind === 'span') continue;
    const traceId = value.toLowerCase();
    const known = summaries.get(traceId);
    const failed = event.level === 'error' || event.level === 'fatal';
    // Errors of a trace with spans come from span status; its logs are only counted.
    if (known?.spans) {
      known.logs++;
      continue;
    }
    const time = event.timestampMs ?? NaN;
    const entry = logOnly.get(traceId);
    if (!entry) {
      const operation = requestOperation(event);
      logOnly.set(traceId, {
        first: event,
        named: operation ? { id: event.id, operation } : undefined,
        start: time,
        end: time,
        services: new Set(event.server ? [event.server] : []),
      });
      summaries.set(traceId, {
        traceId,
        name: '',
        service: event.server,
        services: [],
        startMs: undefined,
        durationMs: 0,
        spans: 0,
        logs: 1,
        errors: failed ? 1 : 0,
      });
      continue;
    }
    const summary = summaries.get(traceId)!;
    summary.logs++;
    if (failed) summary.errors++;
    if (event.server) entry.services.add(event.server);
    if (time < entry.start || Number.isNaN(entry.start)) entry.start = time;
    if (time > entry.end || Number.isNaN(entry.end)) entry.end = time;
    if (event.id < entry.first.id) {
      entry.first = event;
      summary.service = event.server;
    }
    if (!entry.named || event.id < entry.named.id) {
      const operation = requestOperation(event);
      if (operation) entry.named = { id: event.id, operation };
    }
  }
  for (const [traceId, entry] of logOnly) {
    const summary = summaries.get(traceId)!;
    summary.name = entry.named?.operation ?? entry.first.message ?? '';
    summary.services = [...entry.services].sort();
    if (Number.isFinite(entry.start)) {
      summary.startMs = entry.start;
      summary.durationMs = Math.max(0, entry.end - entry.start);
    }
  }
  return [...summaries.values()]
    .sort((a, b) => (b.startMs ?? -Infinity) - (a.startMs ?? -Infinity) || a.traceId.localeCompare(b.traceId))
    .slice(0, limit);
}

const HTTP_METHOD = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|TRACE|CONNECT)$/i;
const MESSAGE_METHOD = /\b(?:http[._]?)?(?:request)?method[=:]\s*["']?([a-z]+)/i;
const MESSAGE_PATH =
  /\b(?:http[._]?)?(?:request)?(?:url|uri|path|route|target)[=:]\s*["']?((?:[a-z][a-z\d+.-]*:\/\/[^\s/"']*)?\/[^\s"',;]*)/i;
const MESSAGE_REQUEST = /\b(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\s+(\/[^\s"',;]*)/;

/**
 * The request a log names, such as `GET /api/orders`, from its fields or from
 * `requestUrl=…` style text in its message. Query strings are left out.
 */
export function requestOperation(event: LogEvent): string | undefined {
  const message = event.message ?? '';
  const request = MESSAGE_REQUEST.exec(message);
  const field = (name: string) => {
    const value = getField(event, name);
    return typeof value === 'string' && value ? value : undefined;
  };
  const path = field('path') ?? MESSAGE_PATH.exec(message)?.[1] ?? request?.[2];
  if (!path || !/^(\/|[a-z][a-z\d+.-]*:\/\/)/i.test(path)) return undefined;
  const method = [field('method'), MESSAGE_METHOD.exec(message)?.[1], request?.[1]].find(
    (value) => value && HTTP_METHOD.test(value),
  );
  const route = path.replace(/[?#].*$/, '') || '/';
  return method ? `${method.toUpperCase()} ${route}` : route;
}
