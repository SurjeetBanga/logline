import {
  createRequestTracker,
  OPERATION_LIMIT,
  operationKey,
  operationOf,
  type OperationStat,
} from './analysis-requests';
import { fromAgentSession } from './agents/agent-session';
import { durationOf, isErrorEvent, statusOf } from './log-analysis';
import type { LogStore } from './log-store';
import { requestOperation, type TraceSummary } from './otel/traces';
import { textReader } from './query/query';
import { accessLine } from './recent-requests';
import type { LogEvent } from './types';

// The Requests tab: the requests a running app served, from its logs alone or from its spans too. A request is a
// trace (its spans and the logs with its trace id), the logs that share a request id, or one log that names a
// request and carries neither id, such as an access line. Events are read once, as they arrive, so a refresh
// costs only the requests kept, not every retained log.

/** One request, newest first in the Requests tab. */
export interface RequestEntry {
  /** Its trace, which opens its waterfall, or its log timeline when it has no spans. */
  traceId?: string;
  /** For a request without a trace, the request id its logs share, which opens their timeline. */
  requestId?: string;
  /** The log that names its operation, or its first log: what a request with neither id opens. */
  eventId?: number;
  /** Such as `GET /orders/*`, when its logs or root span name one. */
  operation?: string;
  /** What to call it: its operation, else its root span or first log. */
  name: string;
  startMs?: number;
  durationMs?: number;
  /** Its HTTP status: from the log that names the request, else the last log that had one. */
  status?: number;
  /** Logs at error or fatal, with a status of 500 or more, or failed spans. */
  errors: number;
  logs: number;
  spans: number;
  service?: string;
  services: string[];
}

/** What the Requests tab shows: every operation, and the newest requests of the one chosen. */
export interface RequestList {
  /** Operations with the most request time first, counting each request once. */
  operations: OperationStat[];
  /** How many operations there are, of which `operations` holds the first. */
  operationTotal: number;
  /** The newest requests of the chosen operation, or of all of them, newest first. */
  requests: RequestEntry[];
  /** How many requests there are to list, of which `requests` holds the newest. */
  total: number;
  /** Of every request kept, those with spans. */
  withSpans: number;
}

/** The most requests kept; the first seen give way. */
export const REQUESTS_KEPT = 20000;
/** The most services a request lists. */
const MAX_SERVICES = 8;

interface Unit {
  traceId?: string;
  requestId?: string;
  /** The first and last events read, to tell when the store no longer holds any of them. */
  firstId: number;
  lastId: number;
  operation?: string;
  namedId?: number;
  /** The first log's message, to name a request whose logs name no operation. */
  message: string;
  start: number;
  end: number;
  /** The status of the log that named the operation, and the last status of any log. */
  namedStatus?: number;
  status?: number;
  /** The longest duration a log gave. */
  ms?: number;
  errors: number;
  logs: number;
  services: string[];
}

/** Whether a log's request id can open its request: text up to 256 characters without control characters. */
export function isRequestId(value: string | undefined): value is string {
  return value !== undefined && /^[^\p{Cc}]{1,256}$/u.test(value);
}

/** Whether a trace id can open a trace: letters, digits, `_` and `-`, as OpenTelemetry and most tracers write it. */
export function isTraceId(value: string | undefined): value is string {
  return value !== undefined && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

const traceIdOf = textReader('traceId');
const requestIdOf = textReader('requestId');

/** The request a span's name gives, such as `GET /orders/{id}`, for a trace whose logs name none. */
function spanOperation(name: string): string | undefined {
  const operation = requestOperation({ id: 0, level: 'info', message: name });
  return operation ? operationKey(operation) : undefined;
}

/** Requests by trace id, request id, or log, kept up to date with a store as events arrive. */
export class RequestIndex {
  private readonly units = new Map<string, Unit>();
  private lastId = -1;
  private taken = 0;
  private generation: number | undefined;

  /**
   * Read the events the store took since the last call. Clearing the store, or a new `generation`, which says
   * events left it from the middle, as when a source is removed, starts again from what it retains.
   */
  catchUp(store: Pick<LogStore, 'stats' | 'eventsAfter'>, generation = 0): void {
    const { total, retained } = store.stats();
    if (total < this.taken || retained === 0 || generation !== this.generation) this.clear();
    this.generation = generation;
    this.taken = total;
    for (const event of store.eventsAfter(this.lastId)) {
      this.lastId = event.id;
      this.add(event);
    }
    // A request goes once the store has evicted all of its logs; requests are kept in the order they began.
    const oldest = store.eventsAfter(-Infinity).next().value?.id ?? Infinity;
    for (const [key, unit] of this.units) {
      if (unit.firstId >= oldest) break;
      if (unit.lastId < oldest) this.units.delete(key);
    }
  }

  /** Read one event; one with no trace id or request id that names no request is skipped. */
  add(event: LogEvent): void {
    // An agent's session quotes paths and requests in its prompts and tool calls; it is not the app serving them.
    if (fromAgentSession(event)) return;
    const traceId = event.fields && traceIdOf(event)?.toLowerCase();
    const requestId = !traceId && event.fields ? requestIdOf(event) : undefined;
    const operation = operationOf(event);
    if (!traceId && !requestId && !operation) return;
    const key = traceId ? `t:${traceId}` : requestId ? `r:${requestId}` : `e:${event.id}`;
    let unit = this.units.get(key);
    if (!unit) {
      unit = {
        ...(traceId ? { traceId } : requestId ? { requestId } : {}),
        firstId: event.id,
        lastId: event.id,
        message: event.message ?? '',
        start: NaN,
        end: NaN,
        errors: 0,
        logs: 0,
        services: [],
      };
      this.units.set(key, unit);
      if (this.units.size > REQUESTS_KEPT) this.units.delete(this.units.keys().next().value as string);
    }
    unit.lastId = event.id;
    const time = event.timestampMs;
    if (time !== undefined && Number.isFinite(time)) {
      if (!(time >= unit.start)) unit.start = time;
      if (!(time <= unit.end)) unit.end = time;
    }
    let status = statusOf(event);
    let ms = durationOf(event);
    // An access line, such as `GET /orders/1 200 12 ms`, gives its status and duration in its text.
    if (operation && (status === undefined || ms === undefined)) {
      const line = accessLine(event.message);
      status ??= line.status;
      ms ??= line.ms;
    }
    if (operation && unit.operation === undefined) {
      unit.operation = operation;
      unit.namedId = event.id;
    }
    if (status !== undefined) {
      unit.status = status;
      if (operation) unit.namedStatus = status;
    }
    if (ms !== undefined && !(ms <= (unit.ms ?? -Infinity))) unit.ms = ms;
    // A span's own row stands for its span, which the span store counts.
    if (event.fields?.kind === 'span') return;
    unit.logs++;
    if (isErrorEvent(event, status)) unit.errors++;
    if (event.server && unit.services.length < MAX_SERVICES && !unit.services.includes(event.server))
      unit.services.push(event.server);
  }

  /**
   * Every operation, counting each request once, and the newest requests of `operation`, or of every
   * operation without one.
   *
   * @param spanTraces The retained traces with spans, which fill in the requests their logs name and add those
   * without logs.
   */
  list(
    options: {
      operation?: string;
      /** The only traces to list requests of. */
      only?: ReadonlySet<string>;
      spanTraces?: readonly TraceSummary[];
      limit?: number;
      operations?: number;
    } = {},
  ): RequestList {
    const { operation, only, spanTraces = [], limit = 200 } = options;
    const spanned = new Map<string, TraceSummary>();
    for (const trace of spanTraces) if (trace.spans) spanned.set(trace.traceId, trace);
    const tracker = createRequestTracker();
    const chosen: { unit?: Unit; trace?: TraceSummary; start: number }[] = [];
    let withSpans = 0;
    const visit = (unit: Unit | undefined, trace: TraceSummary | undefined) => {
      const named = unit?.operation ?? (trace ? spanOperation(trace.name) : undefined);
      const start = trace?.startMs ?? unit?.start ?? NaN;
      if (trace) withSpans++;
      if (named) {
        const status = unit?.namedStatus ?? unit?.status;
        const error = errorsOf(unit, trace) > 0;
        const traceId = trace?.traceId ?? (isTraceId(unit?.traceId) ? unit.traceId : undefined);
        tracker.addRequest(named, error, status, requestDuration(unit, trace), {
          id: unit?.namedId ?? unit?.firstId ?? -1,
          ...(traceId ? { traceId } : {}),
        });
      }
      if ((operation === undefined || named === operation) && (!only || (trace && only.has(trace.traceId))))
        chosen.push({ unit, trace, start });
    };
    for (const unit of this.units.values()) {
      const trace = unit.traceId ? spanned.get(unit.traceId) : undefined;
      if (trace) spanned.delete(unit.traceId!);
      visit(unit, trace);
    }
    for (const trace of spanned.values()) visit(undefined, trace);
    // Newest first; a request without a time sorts last, and requests begun together by which began first.
    chosen.sort(
      (a, b) =>
        (Number.isNaN(b.start) ? -Infinity : b.start) - (Number.isNaN(a.start) ? -Infinity : a.start) ||
        (b.unit?.firstId ?? -1) - (a.unit?.firstId ?? -1),
    );
    const result = tracker.result(options.operations ?? OPERATION_LIMIT);
    return {
      operations: result.operations,
      operationTotal: result.total,
      requests: chosen.slice(0, limit).map(({ unit, trace }) => entry(unit, trace)),
      total: chosen.length,
      withSpans,
    };
  }

  clear(): void {
    this.units.clear();
    this.lastId = -1;
    this.taken = 0;
  }

  get size(): number {
    return this.units.size;
  }
}

/** A request's duration: its spans', else the longest a log gave, else how long its logs spanned. */
function requestDuration(unit: Unit | undefined, trace: TraceSummary | undefined): number | undefined {
  if (trace) return trace.durationMs;
  if (!unit) return undefined;
  if (unit.ms !== undefined) return unit.ms;
  return unit.logs > 1 && unit.end > unit.start ? unit.end - unit.start : undefined;
}

/** A trace's failed spans, else the errors its logs show. */
const errorsOf = (unit: Unit | undefined, trace: TraceSummary | undefined) => trace?.errors || unit?.errors || 0;

function entry(unit: Unit | undefined, trace: TraceSummary | undefined): RequestEntry {
  const operation = unit?.operation ?? (trace ? spanOperation(trace.name) : undefined);
  const start = trace?.startMs ?? (unit && Number.isFinite(unit.start) ? unit.start : undefined);
  const durationMs = requestDuration(unit, trace);
  const status = unit?.namedStatus ?? unit?.status;
  // Logs group by whatever ids they carry; a request opens by one only if the panel can ask for it, else by its log.
  const traceId = trace?.traceId ?? (isTraceId(unit?.traceId) ? unit.traceId : undefined);
  const services = trace?.services ?? unit?.services ?? [];
  const service = trace?.service ?? services[0];
  return {
    ...(traceId ? { traceId } : {}),
    ...(isRequestId(unit?.requestId) ? { requestId: unit.requestId } : {}),
    ...(unit ? { eventId: unit.namedId ?? unit.firstId } : {}),
    ...(operation ? { operation } : {}),
    name: operation ?? trace?.name ?? unit?.message ?? '',
    ...(start !== undefined ? { startMs: start } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(status !== undefined ? { status } : {}),
    errors: errorsOf(unit, trace),
    logs: unit?.logs ?? 0,
    spans: trace?.spans ?? 0,
    ...(service ? { service } : {}),
    services,
  };
}
