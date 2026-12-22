import { operationOf } from './analysis-requests';
import { durationOf, isErrorEvent, statusOf } from './log-analysis';
import { fromAgentSession } from './agents/agent-session';
import type { LogStore } from './log-store';
import { getField } from './query/query';
import { fromSharedSession } from './shared-session';
import type { LogEvent } from './types';

// The requests a local app served, by operation, kept up to date as events arrive: what the Overview's
// Requests section lists. Each event is read once, so it costs nothing to keep while the app runs.

/** One operation, such as `GET /orders/*`, as it was last served. */
export interface RecentRequest {
  operation: string;
  /** Events that named it. */
  count: number;
  /** Of them, errors or with a status of 500 or more. */
  errors: number;
  /** The newest event's status and duration, when it had them. */
  status?: number;
  ms?: number;
  /** The slowest duration seen. */
  slowestMs?: number;
  /** When it was last served, in ms since the epoch. */
  at: number;
  /** The newest event, to show. */
  eventId: number;
  /** The newest event's trace, when it had one. */
  traceId?: string;
}

// An access line a dev server prints, such as `GET /orders/1 200 12.3 ms`, `GET /api 200 in 34ms`, or
// `"GET /orders/1 HTTP/1.1" 500 12`: the status after the method and route, and a duration with its unit.
const ACCESS_STATUS = /\b[A-Z]{3,7} \S+(?: HTTP\/[\d.]+"?)? ([1-5]\d\d)\b/;
const ACCESS_MS = /\b(\d+(?:\.\d+)?) ?(ms|s)\b/;

/** The status and duration an access line names in its message, for an event without them as fields. */
export function accessLine(message: string | undefined): { status?: number; ms?: number } {
  if (!message) return {};
  const status = ACCESS_STATUS.exec(message);
  if (!status) return {};
  const duration = ACCESS_MS.exec(message.slice(status.index + status[0].length));
  const ms = duration ? Number(duration[1]) * (duration[2] === 's' ? 1000 : 1) : undefined;
  return { status: Number(status[1]), ...(ms !== undefined ? { ms } : {}) };
}

/** The most operations kept; the least recently served give way. */
export const RECENT_OPERATIONS_MAX = 200;
/** A request this slow or slower counts as slow. */
export const SLOW_MS = 1000;

export class RecentRequests {
  private readonly byOperation = new Map<string, RecentRequest>();
  /** The newest event read from a store, and how many events that store had taken in all. */
  private lastId = -1;
  private taken = 0;

  /**
   * Read the events the store took since the last call, oldest first. Clearing the store clears what was read; events
   * the store evicted for newer ones are not taken back, so an operation stays listed after its oldest logs are gone.
   */
  catchUp(store: LogStore): void {
    const { total, retained } = store.stats();
    if (total < this.taken || retained === 0) this.clear();
    this.taken = total;
    // By id, not by count: the store's `discarded` also counts the events it evicted, so counts stop moving once it is full.
    for (const event of store.eventsAfter(this.lastId)) {
      this.lastId = event.id;
      this.add(event);
    }
  }

  /** Read one event; one that names no request is skipped. */
  add(event: LogEvent): void {
    // An agent's session quotes paths and requests in its prompts and tool calls; it is not the app serving them.
    // Nor is a teammate's session what the app here served.
    if (fromAgentSession(event) || fromSharedSession(event)) return;
    const operation = operationOf(event);
    if (!operation) return;
    const line = statusOf(event) === undefined || durationOf(event) === undefined ? accessLine(event.message) : {};
    const status = statusOf(event) ?? line.status;
    const ms = durationOf(event) ?? line.ms;
    const error = isErrorEvent(event, status) || (status !== undefined && status >= 500);
    const known = this.byOperation.get(operation);
    // Re-inserted, so the map stays in the order operations were last served.
    if (known) this.byOperation.delete(operation);
    const traceId = getField(event, 'traceId');
    this.byOperation.set(operation, {
      operation,
      count: (known?.count ?? 0) + 1,
      errors: (known?.errors ?? 0) + (error ? 1 : 0),
      ...(status !== undefined ? { status } : {}),
      ...(ms !== undefined ? { ms } : {}),
      ...(ms !== undefined || known?.slowestMs !== undefined
        ? { slowestMs: Math.max(ms ?? 0, known?.slowestMs ?? 0) }
        : {}),
      at: event.timestampMs ?? Date.now(),
      eventId: event.id,
      ...(traceId !== undefined && traceId !== null && traceId !== '' ? { traceId: String(traceId) } : {}),
    });
    if (this.byOperation.size > RECENT_OPERATIONS_MAX)
      this.byOperation.delete(this.byOperation.keys().next().value as string);
  }

  /** The operations, most recently served first. */
  list(): RecentRequest[] {
    return [...this.byOperation.values()].reverse();
  }

  find(operation: string): RecentRequest | undefined {
    return this.byOperation.get(operation);
  }

  clear(): void {
    this.byOperation.clear();
    this.lastId = -1;
    this.taken = 0;
  }

  get size(): number {
    return this.byOperation.size;
  }
}

/** Whether a request failed: its newest status was 500 or more, or it logged errors. */
export const failed = (request: RecentRequest) =>
  (request.status !== undefined && request.status >= 500) || request.errors > 0;

/** Whether a request is slow: its newest or slowest duration reached SLOW_MS. */
export const slow = (request: RecentRequest) => (request.slowestMs ?? 0) >= SLOW_MS;
