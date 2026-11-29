import { mergeSortedKeys, sortedKeys, type SortKey } from '../event-order';
import type { LogEvent } from '../types';

export const PAGE_SIZE = 1000;
/** The most a newest-first read returns: what the trace list and a production comparison read at once. */
export const MAX_REVERSE_PAGE = 5000;

/** The fields of an event a page sends, without its raw text. */
export const pickFields = ({
  id,
  timestamp,
  timestampMs,
  level,
  message,
  isJson,
  truncated,
  stream,
  fields,
  serverId,
  server,
  sessionId,
  taskName,
  taskType,
  taskState,
  dependencies,
  dependencyState,
  exitReason,
  location,
  attachedTo,
}: LogEvent): LogEvent => ({
  id,
  timestamp,
  timestampMs,
  level,
  message,
  isJson,
  truncated,
  stream,
  fields,
  serverId,
  server,
  sessionId,
  taskName,
  taskType,
  taskState,
  dependencies,
  dependencyState,
  exitReason,
  ...(location ? { location } : {}),
  ...(attachedTo !== undefined ? { attachedTo } : {}),
});
export const identity = <T>(value: T): T => value;

/** How many pages `matched` events fill, at least one. */
export function pageCount(matched: number): number {
  return Math.max(1, Math.ceil(matched / PAGE_SIZE));
}

/** A requested page number within `pages`; anything but an integer is the first page. */
export function clampPage(page: number, pages: number): number {
  return Math.max(0, Math.min(pages - 1, Number.isInteger(page) ? page : 0));
}

// One filter's match set, kept between refreshes. `matches` is oldest-first;
// `start` skips the prefix that has since been evicted from the ring.
export interface PageCache {
  key: string;
  matches: (LogEvent | undefined)[];
  start: number;
  lastId: number;
}

// One sorted view, kept between refreshes like PageCache. New matches are
// merged in rather than re-sorting every retained event on each tick. `stale`
// counts evictions since the last read; the evicted entries are filtered out
// lazily, and the cache is dropped if they would pin too many released events.
export interface SortedCache {
  key: string;
  /** The matches in order, each with the value it is sorted by, read once. */
  keys: SortKey[];
  lastId: number;
  stale: number;
}

/**
 * The matches from `start` on, sorted: the cached order brought up to date
 * when there is one, or sorted afresh. `oldestId` is the oldest retained id.
 */
export function sortMatches(
  cached: SortedCache | undefined,
  matches: (LogEvent | undefined)[],
  start: number,
  oldestId: number,
  sort: string,
  direction: 'asc' | 'desc',
): SortKey[] {
  if (!cached) return sortedKeys(matches.slice(start) as LogEvent[], sort, direction);
  // Evictions only ever remove the oldest ids, and new matches only ever
  // append to the end of `matches`, so both ends are cheap to reconcile.
  const retained = cached.stale ? cached.keys.filter((entry) => entry.event.id >= oldestId) : cached.keys;
  let first = matches.length;
  while (first > start && matches[first - 1]!.id > cached.lastId) first--;
  return first < matches.length
    ? mergeSortedKeys(retained, matches.slice(first) as LogEvent[], sort, direction)
    : retained;
}
