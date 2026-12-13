import { maskVariables } from './mask-variables';
import { requestOperation } from './otel/traces';
import { getField } from './query/query';
import type { LogEvent } from './types';

/** How one request operation, such as `GET /orders/*`, performed over the analysed range. */
export interface OperationStat {
  operation: string;
  count: number;
  /** Events logged as errors or with a status of 500 or more. */
  errors: number;
  /** Request durations in ms; left out when no event of the operation has one. */
  p50?: number;
  p95?: number;
  totalMs: number;
  /** This operation's part of all request time, 0 to 1. */
  share: number;
  /** Events by status class. */
  status: { ok: number; client: number; server: number };
  /** A search that finds this operation's events, when its route is a path. */
  query?: string;
  /** The slowest event, with its trace when it has one. */
  slowest?: { id: number; ms: number; traceId?: string };
}

/** How many operations an analysis keeps, whatever a reader asks to see. */
export const OPERATION_LIMIT = 50;

interface Group {
  count: number;
  errors: number;
  durations: number[];
  totalMs: number;
  status: OperationStat['status'];
  /** The slowest event, or request, and its duration; an event's trace is looked up only for the operations sent. */
  slowest?: LogEvent | { id: number; traceId?: string };
  slowestMs: number;
}

/** `GET /orders/123` as `GET /orders/*`: path segments that are numbers or hex ids are starred. */
export function operationKey(operation: string): string {
  return operation
    .split('/')
    .map((part) => (maskVariables(part, '*', '*', '*') === '*' ? '*' : part))
    .join('/');
}

/** Whether the event could name a request: a `/` in its message, or a field that is a path or a URL. Most events do not. */
function mayBeRequest(event: LogEvent): boolean {
  if (event.message?.includes('/')) return true;
  const fields = event.fields;
  for (const key in fields) {
    const value = fields[key];
    if (typeof value === 'string' && (value.charCodeAt(0) === 47 || value.includes('://'))) return true;
  }
  return false;
}

/** A search for an operation's events, `path:/orders/*`, when its route is a path. */
export function operationQuery(operation: string): string | undefined {
  const route = operation.slice(operation.indexOf(' ') + 1);
  return route.startsWith('/') && /^[^\s"'()\\]+$/.test(route) ? `path:${route}` : undefined;
}

// Analysis runs again on every refresh, over mostly the same retained events, so each event's operation
// (or that it names none) is remembered with the event, and released with it.
const eventOperations = new WeakMap<LogEvent, string | null>();

function eventOperation(event: LogEvent): string | null {
  let key = eventOperations.get(event);
  if (key === undefined) {
    const operation = mayBeRequest(event) ? requestOperation(event) : undefined;
    key = operation ? operationKey(operation) : null;
    eventOperations.set(event, key);
  }
  return key;
}

/** The operation an event names, `GET /orders/*`, or undefined when it names none. */
export function operationOf(event: LogEvent): string | undefined {
  return eventOperation(event) ?? undefined;
}

/**
 * Collects the request operations of the events it is given, one at a time, as the analysis loop visits them, or
 * of whole requests, as the Requests tab counts them.
 */
export function createRequestTracker() {
  const groups = new Map<string, Group>();
  let allMs = 0;
  function count(
    key: string,
    error: boolean,
    status: number | undefined,
    duration: number | undefined,
    slowest: NonNullable<Group['slowest']>,
  ): void {
    let group = groups.get(key);
    if (!group) {
      group = {
        count: 0,
        errors: 0,
        durations: [],
        totalMs: 0,
        status: { ok: 0, client: 0, server: 0 },
        slowestMs: -Infinity,
      };
      groups.set(key, group);
    }
    group.count++;
    if (error || (status !== undefined && status >= 500)) group.errors++;
    if (status !== undefined) {
      if (status >= 500) group.status.server++;
      else if (status >= 400) group.status.client++;
      else if (status >= 200) group.status.ok++;
    }
    if (duration === undefined) return;
    group.durations.push(duration);
    group.totalMs += duration;
    allMs += duration;
    if (duration > group.slowestMs) {
      group.slowest = slowest;
      group.slowestMs = duration;
    }
  }
  return {
    /** Counts an event under its operation, and returns the operation, if it has one. */
    add(event: LogEvent, error: boolean, status: number | undefined, duration: number | undefined): string | undefined {
      const key = eventOperation(event);
      if (key) count(key, error, status, duration, event);
      return key ?? undefined;
    },
    /** Counts one request, of any number of events, under an operation already worked out. */
    addRequest(
      operation: string,
      error: boolean,
      status: number | undefined,
      duration: number | undefined,
      request: { id: number; traceId?: string },
    ): void {
      count(operation, error, status, duration, request);
    },
    /** How many events an operation has. */
    count: (operation: string) => groups.get(operation)?.count ?? 0,
    /** The `limit` operations with the most request time, and how many there are, up to the most kept. */
    result(limit: number): { total: number; operations: OperationStat[] } {
      const ranked = [...groups]
        .sort((a, b) => b[1].totalMs - a[1].totalMs || b[1].count - a[1].count || a[0].localeCompare(b[0]))
        .slice(0, OPERATION_LIMIT);
      // Only the operations sent are summarised: sorting every kept operation's durations would be wasted.
      const operations = ranked.slice(0, limit).map(([operation, group]): OperationStat => {
        const slowest = group.slowest;
        const traceId = slowest && ('level' in slowest ? getField(slowest, 'traceId') : slowest.traceId);
        const sorted = Float64Array.from(group.durations).sort();
        const at = (share: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
        const query = operationQuery(operation);
        return {
          operation,
          count: group.count,
          errors: group.errors,
          ...(sorted.length ? { p50: at(0.5), p95: at(0.95) } : {}),
          totalMs: group.totalMs,
          share: allMs ? group.totalMs / allMs : 0,
          status: group.status,
          ...(query ? { query } : {}),
          ...(slowest
            ? { slowest: { id: slowest.id, ms: group.slowestMs, ...(traceId ? { traceId: String(traceId) } : {}) } }
            : {}),
        };
      });
      return { total: ranked.length, operations };
    },
  };
}
