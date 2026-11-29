import { fieldValue, mergeSortedKeys, sortEvents, sortedKeys, type SortKey } from './event-order';
import {
  analyzeEvents,
  findPatterns,
  groupErrors,
  type AnalysisResult,
  type ErrorGroup,
  type LogPattern,
} from './log-analysis';
import { canonicalField, matchesQuery, parseQuery, usesChangedScope, type ParsedQuery } from './query/query';
import type { LogEvent } from './types';
import { completionTarget } from './query/query-completion';
import { displayText } from './display-text';

export type { AnalysisResult, ErrorGroup, LogPattern } from './log-analysis';

const PAGE_SIZE = 1000;
/** The most a newest-first read returns: what the trace list and a production comparison read at once. */
const MAX_REVERSE_PAGE = 5000;

interface Slot {
  event: LogEvent;
  bytes: number;
  /** The field names of the event, shared by the events of its source that have the same ones. */
  shape?: Shape;
}

/**
 * The field names an event has, in order. A source's events nearly always
 * share a few shapes, so each event counts toward its shape, and field names
 * are counted once per live shape instead of once per event.
 */
interface Shape {
  keys: string[];
  /** Retained events with this shape. */
  count: number;
  /** The source the shape belongs to; undefined for events without one. */
  index?: ServerIndex;
  /** Its name in the store's registry: the source and the field names. */
  id: string;
}

// The shapes a source used most recently, checked before the registry.
const RECENT_SHAPES = 4;

/** Whether an event's field names are exactly a shape's, in order. */
function hasShape(fields: Record<string, unknown>, shape: Shape): boolean {
  const keys = shape.keys;
  let i = 0;
  for (const key in fields) if (keys[i++] !== key) return false;
  return i === keys.length;
}

const pickFields = ({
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
const identity = <T>(value: T): T => value;

// A small append-only deque of slot refs for one server, oldest first. Eviction
// from the main ring always removes the globally oldest surviving event, which
// is always that event's own server's oldest surviving entry too, so `shift()`
// here stays correct without re-scanning anything.
class ServerIndex {
  items: (Slot | undefined)[] = [];
  start = 0;
  // How many of the source's live shapes have each field, so eviction can release
  // field names without scanning the ring.
  fields = new Map<string, number>();
  /** The source's most recently used shapes, newest first. */
  recent: Shape[] = [];
  // Session counts make agent sharing/status lookups constant time as well.
  sessions = new Map<string, number>();
  push(item: Slot) {
    this.items.push(item);
  }
  shift() {
    this.items[this.start] = undefined;
    this.start++;
    if (this.start > 1024 && this.start * 2 > this.items.length) {
      this.items = this.items.slice(this.start);
      this.start = 0;
    }
  }
  get length() {
    return this.items.length - this.start;
  }
  *iterateFromEnd(): Generator<Slot> {
    for (let i = this.items.length - 1; i >= this.start; i--) yield this.items[i]!;
  }
}

function findServerKey(index: Map<string, ServerIndex>, value: string): string | undefined {
  // Field searches use case-insensitive substring matching. Only use one
  // server's index when it contains every match; otherwise scan the ring.
  let match: string | undefined;
  for (const key of index.keys()) {
    if (!key.toLowerCase().includes(value)) continue;
    if (match !== undefined) return undefined;
    match = key;
  }
  return match;
}

// First event after an id boundary in any chronological, randomly accessible
// sequence (the ring or a server's deque). IDs can have gaps after dropped lines.
function upperBound(length: number, eventAt: (offset: number) => LogEvent, id: number): number {
  let low = 0;
  let high = length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (eventAt(middle).id <= id) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Answers `changed:true`, and changes its version whenever an answer could. */
export interface ChangeScopeLike {
  readonly version: string;
  matches(event: LogEvent): boolean;
}

export interface Stats {
  total: number;
  retained: number;
  discarded: number;
  truncated: number;
  bytes: number;
  maxBytes: number;
  maxRows: number;
}

export interface PageOptions {
  query?: string;
  // A server selected in the UI is an exact identity filter. This stays
  // separate from query text, where serverId:foo intentionally remains a
  // substring search for compatibility with the search language.
  serverId?: string;
  // Omitted = no filter (all levels). An empty array deliberately matches
  // nothing — that's a real, distinct choice from "not filtering at all".
  levels?: string[];
  page?: number;
  before?: number;
  /** Sort by a field; omitted keeps capture order. */
  sort?: string;
  sortDirection?: 'asc' | 'desc';
  /** Restrict analysis/export helpers to one capture session. */
  sessionId?: string;
  /** Restrict a scan to a set of capture sessions. `[]` matches nothing. */
  sessionIds?: readonly string[];
  /** Internal readers can retain the complete event payload, including raw text. */
  full?: boolean;
  from?: number;
  to?: number;
}

// One filter's match set, kept between refreshes. `matches` is oldest-first;
// `start` skips the prefix that has since been evicted from the ring.
interface PageCache {
  key: string;
  matches: (LogEvent | undefined)[];
  start: number;
  lastId: number;
}

// One sorted view, kept between refreshes like PageCache. New matches are
// merged in rather than re-sorting every retained event on each tick. `stale`
// counts evictions since the last read; the evicted entries are filtered out
// lazily, and the cache is dropped if they would pin too many released events.
interface SortedCache {
  key: string;
  /** The matches in order, each with the value it is sorted by, read once. */
  keys: SortKey[];
  lastId: number;
  stale: number;
}

export interface PageResult extends Stats {
  events: LogEvent[];
  page: number;
  pages: number;
  matched: number;
}

export interface SuggestedValue {
  value: string;
  count: number;
}
const BUILTIN_FIELDS = [
  'id',
  'level',
  'message',
  'timestamp',
  'timestampMs',
  'stream',
  'server',
  'serverId',
  'sessionId',
  'taskName',
  'taskType',
  'taskState',
  'dependencies',
  'dependencyState',
  'exitReason',
  'traceId',
  'spanId',
  'parentSpanId',
  'requestId',
  'status',
  'statusCode',
  'durationMs',
];

const fieldCollator = new Intl.Collator(undefined, { numeric: true });

// Approximate UTF-16 storage plus per-record overhead, not total process RSS.
/** A value of the autocompleted field, how many retained events have it, and its lowercase text. */
interface TalliedValue {
  text: string;
  lower: string;
  count: number;
}
/** One field's values across retained events, of every source or of one (lowercase). */
interface ValueTally {
  field: string;
  server: string | undefined;
  /** In the order first seen. */
  counts: Map<string, TalliedValue>;
  /** Whether a count changed since the last suggestions. */
  changed: boolean;
  /** `counts`, most frequent first and equal counts first seen first; only while no count changed. */
  ranked?: TalliedValue[];
  /** Events added or evicted since the last suggestions. */
  untouched: number;
}

function tallyEvent(tally: ValueTally, event: LogEvent, delta: 1 | -1): void {
  if (tally.server !== undefined && event.serverId?.toLowerCase() !== tally.server) return;
  const value = fieldValue(event, tally.field);
  if (value === undefined) return;
  const text = displayText(value, 'null');
  const entry = tally.counts.get(text);
  if (delta > 0) {
    if (entry) entry.count++;
    else tally.counts.set(text, { text, lower: text.toLowerCase(), count: 1 });
  } else if (entry && --entry.count === 0) tally.counts.delete(text);
  tally.changed = true;
}

export class LogStore {
  maxRows: number;
  maxBytes: number;
  slots!: (Slot | undefined)[];
  head!: number;
  size!: number;
  bytes!: number;
  total!: number;
  discarded!: number;
  truncated!: number;
  columnCache!: Set<string>;
  /** How many live shapes, across sources, have each field. */
  private fieldCounts!: Map<string, number>;
  /** Live shapes by source and field names. */
  private shapes!: Map<string, Shape>;
  /** Recent shapes of events without a source. */
  private unsourcedShapes!: Shape[];
  private fieldNamesCache?: string[];
  serverIndex!: Map<string, ServerIndex>;
  private pageCache: PageCache | undefined;
  private sortedCache?: SortedCache;
  /** The values of the field being autocompleted, counted as events come and go. */
  private valueTally?: ValueTally;
  /** JSON error id to the id of the crash attached to it, while both are retained. */
  private attached!: Map<number, number>;
  /** Which events came from changed code; without one, none did. */
  changeScope?: ChangeScopeLike;

  constructor(maxRows = 100000, maxBytes = 100 * 1024 * 1024) {
    this.maxRows = maxRows;
    this.maxBytes = maxBytes;
    this.clear();
  }

  clear(): void {
    this.slots = Array<Slot | undefined>(this.maxRows);
    this.head = 0;
    this.size = 0;
    this.bytes = 0;
    this.total = 0;
    this.discarded = 0;
    this.truncated = 0;
    this.columnCache = new Set();
    this.fieldCounts = new Map();
    this.shapes = new Map();
    this.unsourcedShapes = [];
    this.fieldNamesCache = undefined;
    this.serverIndex = new Map();
    this.pageCache = undefined;
    this.sortedCache = undefined;
    this.valueTally = undefined;
    this.attached = new Map();
  }

  private evictOldest(): void {
    const evicted = this.slots[this.head]!;
    if (this.valueTally) this.noteTally(evicted.event, -1);
    this.bytes -= evicted.bytes;
    const serverId = evicted.event.serverId;
    const index = serverId === undefined ? undefined : this.serverIndex.get(serverId);
    const shape = evicted.shape;
    if (shape && --shape.count === 0) this.releaseShape(shape);
    // Release cached event references immediately, even while the viewer is hidden.
    const cache = this.pageCache;
    if (cache?.matches[cache.start]?.id === evicted.event.id) cache.matches[cache.start++] = undefined;
    if (evicted.event.attachedTo !== undefined) this.attached.delete(evicted.event.attachedTo);
    const sorted = this.sortedCache;
    if (sorted && ++sorted.stale * 4 > sorted.keys.length) this.sortedCache = undefined;
    if (serverId !== undefined) {
      const sessionKey = evicted.event.sessionId ?? '*';
      const sessionCount = index?.sessions.get(sessionKey);
      if (sessionCount !== undefined) {
        if (sessionCount > 1) index!.sessions.set(sessionKey, sessionCount - 1);
        else index!.sessions.delete(sessionKey);
      }
      index?.shift();
      if (index?.length === 0) this.serverIndex.delete(serverId);
    }
    this.slots[this.head] = undefined;
    this.head = (this.head + 1) % this.maxRows;
    this.size--;
    this.discarded++;
  }

  private insertSlot(slot: Slot): void {
    this.slots[(this.head + this.size) % this.maxRows] = slot;
    const serverId = slot.event.serverId;
    let index: ServerIndex | undefined;
    if (serverId !== undefined) {
      index = this.serverIndex.get(serverId);
      if (!index) {
        index = new ServerIndex();
        this.serverIndex.set(serverId, index);
      }
      index.push(slot);
      const sessionKey = slot.event.sessionId ?? '*';
      index.sessions.set(sessionKey, (index.sessions.get(sessionKey) ?? 0) + 1);
    }
    const shape = this.shapeOf(slot.event.fields, index, serverId);
    slot.shape = shape;
    if (shape && shape.count++ === 0) this.holdShape(shape);
    if (slot.event.attachedTo !== undefined) this.attached.set(slot.event.attachedTo, slot.event.id);
    this.size++;
    this.bytes += slot.bytes;
    if (this.valueTally) this.noteTally(slot.event, 1);
  }

  /** Keep the autocompleted field's counts current; drop them once a ring's worth of events passed unasked. */
  private noteTally(event: LogEvent, delta: 1 | -1): void {
    const tally = this.valueTally!;
    if (++tally.untouched > this.maxRows) this.valueTally = undefined;
    else tallyEvent(tally, event, delta);
  }

  /** The shape of an event's fields: one of its source's recent ones, a known one, or a new one. */
  private shapeOf(
    fields: Record<string, unknown> | undefined,
    index: ServerIndex | undefined,
    serverId: string | undefined,
  ): Shape | undefined {
    if (!fields) return undefined;
    const recent = index ? index.recent : this.unsourcedShapes;
    for (let i = 0; i < recent.length; i++) {
      const shape = recent[i];
      if (!hasShape(fields, shape)) continue;
      if (i) {
        recent.splice(i, 1);
        recent.unshift(shape);
      }
      return shape;
    }
    const keys: string[] = [];
    for (const key in fields) keys.push(key);
    if (!keys.length) return undefined;
    // Sources and events without one are named apart, so a source named '' is not mistaken for none.
    const id = `${serverId === undefined ? '-' : `+${serverId}`}\u0000${keys.join('\u0000')}`;
    let shape = this.shapes.get(id);
    if (!shape) shape = { keys, count: 0, index, id };
    recent.unshift(shape);
    if (recent.length > RECENT_SHAPES) recent.pop();
    return shape;
  }

  /** A shape's first retained event: its fields become known for the store and its source. */
  private holdShape(shape: Shape): void {
    if (!this.shapes.has(shape.id)) this.shapes.set(shape.id, shape);
    for (const key of shape.keys) {
      const count = this.fieldCounts.get(key);
      if (count === undefined) {
        this.columnCache.add(key);
        this.fieldNamesCache = undefined;
      }
      this.fieldCounts.set(key, (count ?? 0) + 1);
      if (shape.index) shape.index.fields.set(key, (shape.index.fields.get(key) ?? 0) + 1);
    }
  }

  /** A shape's last retained event left: release the fields no other live shape has. */
  private releaseShape(shape: Shape): void {
    if (this.shapes.get(shape.id) === shape) this.shapes.delete(shape.id);
    for (const key of shape.keys) {
      const count = this.fieldCounts.get(key)! - 1;
      if (count) this.fieldCounts.set(key, count);
      else {
        this.fieldCounts.delete(key);
        this.columnCache.delete(key);
        this.fieldNamesCache = undefined;
      }
      if (shape.index) {
        const serverCount = shape.index.fields.get(key)! - 1;
        if (serverCount) shape.index.fields.set(key, serverCount);
        else shape.index.fields.delete(key);
      }
    }
  }

  add(event: LogEvent): void {
    this.total++;
    if (event.truncated) this.truncated++;
    let bytes = 256;
    for (const key in event) {
      const value = (event as unknown as Record<string, unknown>)[key];
      if (typeof value === 'string') bytes += value.length * 2;
    }
    // Flattened fields retain their own keys, values and property slots. Raw
    // text alone significantly undercounts wide records and nested aliases.
    for (const key in event.fields) {
      const value = event.fields[key];
      bytes += 32 + key.length * 2 + (typeof value === 'string' ? value.length * 2 : 8);
    }
    for (const dependency of event.dependencies ?? []) bytes += 8 + dependency.length * 2;
    if (event.location) bytes += 48 + event.location.file.length * 2;
    if (bytes > this.maxBytes) {
      this.discarded++;
      return;
    }
    while (this.size && (this.size === this.maxRows || this.bytes + bytes > this.maxBytes)) this.evictOldest();
    // Created with every property it will have, so V8 keeps them in the object itself.
    this.insertSlot({ event, bytes, shape: undefined });
  }

  // Ids increase monotonically along the ring, so the newest page can be found
  // without scanning every retained event.
  find(id: number): LogEvent | undefined {
    let low = 0;
    let high = this.size - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const event = this.slots[(this.head + middle) % this.maxRows]!.event;
      if (event.id === id) return event;
      if (event.id < id) low = middle + 1;
      else high = middle - 1;
    }
    return undefined;
  }

  /** The retained crash or stack trace attached to an event, if any (see crash-attach.ts). */
  attachedCrash(id: number): LogEvent | undefined {
    const crash = this.attached.get(id);
    return crash === undefined ? undefined : this.find(crash);
  }

  /** Retained events with an id above `id`, oldest first. */
  *eventsAfter(id: number): Generator<LogEvent> {
    const eventAt = (offset: number) => this.slots[(this.head + offset) % this.maxRows]!.event;
    for (let offset = upperBound(this.size, eventAt, id); offset < this.size; offset++) yield eventAt(offset);
  }

  // Neighbours are in capture order within the same process session, including
  // both streams and every level. Query filters intentionally do not apply.
  context(id: number): { events: LogEvent[]; server?: string; missing: boolean } {
    const anchor = this.find(id);
    if (!anchor) return { events: [], missing: true };
    const earlier: LogEvent[] = [];
    const later: LogEvent[] = [];
    // Unknown session boundaries cannot safely include neighbouring events.
    if (anchor.sessionId !== undefined) {
      const index = anchor.serverId === undefined ? undefined : this.serverIndex.get(anchor.serverId);
      const length = index?.length ?? this.size;
      const eventAt = index
        ? (offset: number) => index.items[index.start + offset]!.event
        : (offset: number) => this.slots[(this.head + offset) % this.maxRows]!.event;
      const after = upperBound(length, eventAt, id);
      // Seek to the anchor and stop as soon as each side has enough context.
      for (let i = after - 2; i >= 0 && earlier.length < 25; i--) {
        const event = eventAt(i);
        if (event.serverId === anchor.serverId && event.sessionId === anchor.sessionId) earlier.push(event);
      }
      for (let i = after; i < length && later.length < 25; i++) {
        const event = eventAt(i);
        if (event.serverId === anchor.serverId && event.sessionId === anchor.sessionId) later.push(event);
      }
    }
    return { events: [...earlier.reverse(), anchor, ...later].map(pickFields), server: anchor.server, missing: false };
  }

  // Re-home retained events into a new ring, dropping the oldest that no longer
  // fit. Used when the retention settings change without a window reload.
  resize(maxRows: number, maxBytes: number): void {
    const kept: Slot[] = [];
    for (let i = 0; i < this.size; i++) kept.push(this.slots[(this.head + i) % this.maxRows]!);
    const { total, discarded, truncated } = this;
    this.maxRows = maxRows;
    this.maxBytes = maxBytes;
    this.clear();
    this.total = total;
    this.discarded = discarded;
    this.truncated = truncated;
    for (const slot of kept) {
      if (slot.bytes > this.maxBytes) {
        this.discarded++;
        continue;
      }
      while (this.size && (this.size === this.maxRows || this.bytes + slot.bytes > this.maxBytes)) this.evictOldest();
      this.insertSlot(slot);
    }
  }

  /**
   * Drop every retained event of a source, and of the container sources split
   * from it (`<source>::<service>`), compacting the ring once. Totals keep
   * counting them as received; they are not discarded for space.
   */
  removeSource(serverId: string): number {
    const belongs = (id: string | undefined) => id === serverId || (id?.startsWith(`${serverId}::`) ?? false);
    return this.removeWhere((event) => belongs(event.serverId));
  }

  /** Drop the logs of these runs; returns how many were removed. */
  removeSessions(sessionIds: ReadonlySet<string>): number {
    return this.removeWhere((event) => event.sessionId !== undefined && sessionIds.has(event.sessionId));
  }

  /**
   * Compact the ring in place, releasing only what the removed events held: the other sources keep their
   * indexes and shapes, so removing a small source costs one pass rather than re-adding every event.
   */
  private removeWhere(removes: (event: LogEvent) => boolean): number {
    const max = this.maxRows;
    let kept = 0;
    // The removed slots of each source, so only those sources' indexes change.
    let removed: Map<string, Set<Slot>> | undefined;
    for (let read = 0; read < this.size; read++) {
      const slot = this.slots[(this.head + read) % max]!;
      if (!removes(slot.event)) {
        if (kept !== read) this.slots[(this.head + kept) % max] = slot;
        kept++;
        continue;
      }
      this.bytes -= slot.bytes;
      const shape = slot.shape;
      if (shape && --shape.count === 0) this.releaseShape(shape);
      if (slot.event.attachedTo !== undefined) this.attached.delete(slot.event.attachedTo);
      const serverId = slot.event.serverId;
      const index = serverId === undefined ? undefined : this.serverIndex.get(serverId);
      if (index) {
        removed ??= new Map();
        let slots = removed.get(serverId!);
        if (!slots) removed.set(serverId!, (slots = new Set()));
        slots.add(slot);
        const sessionKey = slot.event.sessionId ?? '*';
        const count = index.sessions.get(sessionKey) ?? 0;
        if (count > 1) index.sessions.set(sessionKey, count - 1);
        else index.sessions.delete(sessionKey);
      }
    }
    const count = this.size - kept;
    if (!count) return 0;
    for (let i = kept; i < this.size; i++) this.slots[(this.head + i) % max] = undefined;
    this.size = kept;
    for (const [serverId, slots] of removed ?? []) {
      const index = this.serverIndex.get(serverId)!;
      if (slots.size === index.length) {
        this.serverIndex.delete(serverId);
        continue;
      }
      index.items = index.items.slice(index.start).filter((slot) => !slots.has(slot!));
      index.start = 0;
    }
    this.pageCache = undefined;
    this.sortedCache = undefined;
    this.valueTally = undefined;
    return count;
  }

  page({
    query = '',
    serverId,
    levels,
    page = 0,
    before = Infinity,
    sort,
    sortDirection = 'asc',
    sessionId,
    sessionIds,
    from,
    to,
    full = false,
  }: PageOptions = {}): PageResult {
    if (!Number.isFinite(before)) before = Infinity;
    // `levels` omitted means no filter (every level shown, the default —
    // matches the fast path below); an empty array is a deliberate "nothing
    // checked", which matches nothing.
    const levelSet = levels ? new Set(levels) : undefined;
    const levelMatches = (eventLevel: string) => !levelSet || levelSet.has(eventLevel);
    query = query.slice(0, 256);
    const parsedQuery: ParsedQuery = parseQuery(query);
    const invalidQuery = parsedQuery.flat().find((token) => token.regexError)?.regexError;
    if (invalidQuery) throw new Error(invalidQuery);
    const canUseIndex =
      !sort &&
      sessionId === undefined &&
      sessionIds === undefined &&
      from === undefined &&
      to === undefined &&
      !levelSet;
    if (!parsedQuery.length && canUseIndex) {
      if (serverId === undefined) {
        return this.indexedPage(
          this.size,
          (offset) => this.slots[(this.head + offset) % this.maxRows]!.event,
          page,
          before,
          full ? identity : pickFields,
        );
      }
      const wantedServer = serverId.toLowerCase();
      const keys = [...this.serverIndex.keys()].filter((key) => key.toLowerCase() === wantedServer);
      // The filter is case-insensitive: multiple differently cased IDs must
      // use the general path so no matching server is silently omitted.
      if (keys.length <= 1) {
        const index = this.serverIndex.get(keys[0]);
        return this.indexedPage(
          index?.length ?? 0,
          (offset) => index!.items[index!.start + offset]!.event,
          page,
          before,
          full ? identity : pickFields,
        );
      }
    }
    const soleToken = parsedQuery.length === 1 && parsedQuery[0].length === 1 ? parsedQuery[0][0] : undefined;
    if (
      serverId === undefined &&
      soleToken?.field === 'serverId' &&
      !soleToken.negate &&
      !soleToken.compare &&
      soleToken.regex === undefined &&
      soleToken.value &&
      canUseIndex
    ) {
      const key = findServerKey(this.serverIndex, soleToken.value);
      const index = key !== undefined ? this.serverIndex.get(key) : undefined;
      if (index)
        return this.indexedPage(
          index.length,
          (offset) => index.items[index.start + offset]!.event,
          page,
          before,
          full ? identity : pickFields,
        );
    }
    // A `last:5m` window slides with the wall clock, so its match set cannot be
    // carried between refreshes; every other filter is a pure function of the
    // retained events and is safe to keep.
    const relative = parsedQuery.some((group) => group.some((token) => token.canonical === 'last'));
    // A `changed:` term answers differently once the diff changes, so its
    // version is part of what the cached matches were computed for.
    const key = JSON.stringify([
      query,
      serverId?.toLowerCase() ?? null,
      levels ? [...levels].sort() : null,
      sessionId ?? null,
      sessionIds ? [...sessionIds].sort() : null,
      from ?? null,
      to ?? null,
      Number.isFinite(before) ? before : null,
      usesChangedScope(parsedQuery) ? (this.changeScope?.version ?? null) : null,
    ]);
    const { matches, start } = this.matchingEvents(
      key,
      !relative,
      this.filterFor({ before, sessionId, sessionIds, from, to, serverId, levelMatches, parsedQuery }),
      serverId,
    );
    const matched = matches.length - start;
    if (sort) {
      const sortKey = JSON.stringify([key, sort, sortDirection]);
      const cached = !relative && this.sortedCache?.key === sortKey ? this.sortedCache : undefined;
      let sorted: SortKey[];
      if (cached) {
        // Evictions only ever remove the oldest ids, and new matches only ever
        // append to the end of `matches`, so both ends are cheap to reconcile.
        const oldestId = this.size ? this.slots[this.head]!.event.id : Infinity;
        const retained = cached.stale ? cached.keys.filter((entry) => entry.event.id >= oldestId) : cached.keys;
        let first = matches.length;
        while (first > start && matches[first - 1]!.id > cached.lastId) first--;
        sorted =
          first < matches.length
            ? mergeSortedKeys(retained, matches.slice(first) as LogEvent[], sort, sortDirection)
            : retained;
      } else sorted = sortedKeys(matches.slice(start) as LogEvent[], sort, sortDirection);
      const lastId = matches.length > start ? matches[matches.length - 1]!.id : -1;
      this.sortedCache = relative ? undefined : { key: sortKey, keys: sorted, lastId, stale: 0 };
      const sortedPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
      page = Math.max(0, Math.min(sortedPages - 1, Number.isInteger(page) ? page : 0));
      const pick = full ? identity : pickFields;
      return {
        events: sorted.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((entry) => pick(entry.event)),
        page,
        pages: sortedPages,
        matched: sorted.length,
        ...this.stats(),
      };
    }
    const pages = Math.max(1, Math.ceil(matched / PAGE_SIZE));
    page = Math.max(0, Math.min(pages - 1, Number.isInteger(page) ? page : 0));
    // Each page is chronological; page zero is the newest page. `matches` is
    // oldest-first, so page N counts back from its end.
    const end = matched - page * PAGE_SIZE;
    const events = (matches.slice(start + Math.max(0, end - PAGE_SIZE), start + end) as LogEvent[]).map(
      full ? identity : pickFields,
    );
    return { events, page, pages, matched, ...this.stats() };
  }

  /**
   * Read a bounded newest-first page without building a complete match array.
   * At most `MAX_REVERSE_PAGE` events are read, whatever is asked for.
   */
  reversePage(
    { query = '', serverId, levels, before = Infinity, sessionId, sessionIds, from, to }: PageOptions = {},
    limit = 1000,
  ): { events: LogEvent[]; matched: number; hasMore: boolean } {
    if (!Number.isFinite(before)) before = Infinity;
    const levelSet = levels ? new Set(levels) : undefined;
    query = query.slice(0, 256);
    const parsedQuery: ParsedQuery = parseQuery(query);
    const invalidQuery = parsedQuery.flat().find((token) => token.regexError)?.regexError;
    if (invalidQuery) throw new Error(invalidQuery);
    const test = this.filterFor({
      before,
      sessionId,
      sessionIds,
      from,
      to,
      serverId,
      levelMatches: (level: string) => !levelSet || levelSet.has(level),
      parsedQuery,
    });
    const events: LogEvent[] = [];
    let matched = 0;
    const bounded = Math.max(1, Math.min(MAX_REVERSE_PAGE, Math.floor(limit)));
    for (const event of this.iterateEventsReverse(serverId)) {
      if (!test(event)) continue;
      matched++;
      if (events.length < bounded) events.push(event);
    }
    return { events, matched, hasMore: matched > events.length };
  }

  // Unfiltered pages only read their own rows. A frozen boundary is found
  // by binary search, so browsing history does not allocate a full match set.
  private indexedPage(
    length: number,
    eventAt: (offset: number) => LogEvent,
    page: number,
    before: number,
    project: (event: LogEvent) => LogEvent = pickFields,
  ): PageResult {
    const matched = before === Infinity ? length : upperBound(length, eventAt, before);
    const pages = Math.max(1, Math.ceil(matched / PAGE_SIZE));
    page = Math.max(0, Math.min(pages - 1, Number.isInteger(page) ? page : 0));
    const end = matched - page * PAGE_SIZE;
    const events: LogEvent[] = [];
    for (let i = Math.max(0, end - PAGE_SIZE); i < end; i++) events.push(project(eventAt(i)));
    return { events, page, pages, matched, ...this.stats() };
  }

  // Builds the row predicate once per query rather than re-deriving the
  // lowercased server id and level lookup for every event in the ring.
  private filterFor({
    before,
    sessionId,
    sessionIds,
    from,
    to,
    serverId,
    levelMatches,
    parsedQuery,
  }: {
    before: number;
    sessionId?: string;
    sessionIds?: readonly string[];
    from?: number;
    to?: number;
    serverId?: string;
    levelMatches: (level: string) => boolean;
    parsedQuery: ParsedQuery;
  }): (event: LogEvent) => boolean {
    const wantedServer = serverId?.toLowerCase();
    const wantedSessions = sessionIds === undefined ? undefined : new Set(sessionIds);
    const queryNow = parsedQuery.some((group) => group.some((token) => token.canonical === 'last'))
      ? Date.now()
      : undefined;
    const scope = this.changeScope;
    const changed = scope && ((event: LogEvent) => scope.matches(event));
    return (event) =>
      event.id <= before &&
      (sessionId === undefined || event.sessionId === sessionId) &&
      (wantedSessions === undefined || wantedSessions.has(event.sessionId ?? '*')) &&
      (from === undefined || (event.timestampMs ?? 0) >= from) &&
      (to === undefined || (event.timestampMs ?? 0) <= to) &&
      (wantedServer === undefined || event.serverId?.toLowerCase() === wantedServer) &&
      levelMatches(event.level) &&
      matchesQuery(event, parsedQuery, queryNow, changed);
  }

  // The retained set only ever changes at its two ends: new events are appended
  // and the oldest are evicted. So when the same filter is re-run — which is
  // what every refresh tick does while logs stream — only the events that
  // arrived since the last run need testing, instead of the whole ring.
  private matchingEvents(
    key: string,
    cacheable: boolean,
    test: (event: LogEvent) => boolean,
    serverId?: string,
  ): Pick<PageCache, 'matches' | 'start'> {
    const newestId = this.size ? this.slots[(this.head + this.size - 1) % this.maxRows]!.event.id : -1;
    const cache = cacheable && this.pageCache?.key === key ? this.pageCache : undefined;
    if (cache) {
      const oldestId = this.size ? this.slots[this.head]!.event.id : Infinity;
      while (cache.start < cache.matches.length && cache.matches[cache.start]!.id < oldestId)
        cache.matches[cache.start++] = undefined;
      if (cache.start > 1024 && cache.start * 2 > cache.matches.length) {
        cache.matches = cache.matches.slice(cache.start);
        cache.start = 0;
      }
      let fresh = 0;
      while (
        fresh < this.size &&
        this.slots[(this.head + this.size - 1 - fresh) % this.maxRows]!.event.id > cache.lastId
      )
        fresh++;
      for (let i = this.size - fresh; i < this.size; i++) {
        const event = this.slots[(this.head + i) % this.maxRows]!.event;
        if (test(event)) cache.matches.push(event);
      }
      cache.lastId = newestId;
      return { matches: cache.matches, start: cache.start };
    }
    const matches: LogEvent[] = [];
    for (const event of this.iterateEvents(serverId)) if (test(event)) matches.push(event);
    if (cacheable) this.pageCache = { key, matches, start: 0, lastId: newestId };
    return { matches, start: 0 };
  }

  // Return every retained event in chronological order for explicit exports.
  // The normal viewer uses page() so a large store never crosses the webview
  // boundary in one message; exports are user initiated and intentionally
  // operate on the bounded retained set.
  all(options: PageOptions = {}): LogEvent[] {
    const events = this.scan(options).map((event) => ({
      ...event,
      fields: event.fields ? { ...event.fields } : event.fields,
    }));
    return options.sort ? sortEvents(events, options.sort, options.sortDirection ?? 'asc') : events;
  }

  /** Fixed capture-order snapshot for streaming exports. Callers must not mutate events. */
  exportEvents(options: PageOptions = {}): readonly LogEvent[] {
    return this.scan(options);
  }

  // Chronological references to the matching retained events. all() copies these
  // for export callers that hand events on to redaction and serialization; the
  // in-process readers below only ever read them, and cloning 100k events (and
  // their field maps) just to count them was most of what made analysis stall.
  private scan({
    query = '',
    serverId,
    levels,
    before = Infinity,
    sessionId,
    sessionIds,
    from,
    to,
  }: PageOptions = {}): LogEvent[] {
    if (!Number.isFinite(before)) before = Infinity;
    const levelSet = levels ? new Set(levels) : undefined;
    query = query.slice(0, 256);
    const parsedQuery: ParsedQuery = parseQuery(query);
    const invalidQuery = parsedQuery.flat().find((token) => token.regexError)?.regexError;
    if (invalidQuery) throw new Error(invalidQuery);
    const test = this.filterFor({
      before,
      sessionId,
      sessionIds,
      from,
      to,
      serverId,
      levelMatches: (level: string) => !levelSet || levelSet.has(level),
      parsedQuery,
    });
    const events: LogEvent[] = [];
    for (const event of this.iterateEvents(serverId)) if (test(event)) events.push(event);
    return events;
  }

  // Server indexes are chronological deques. A mixed-case server id can have
  // more than one deque; merge those few ordered streams without rebuilding a
  // ring-sized temporary array for exports and analysis.
  private *iterateEvents(serverId?: string): Generator<LogEvent> {
    if (serverId === undefined) {
      for (let i = 0; i < this.size; i++) yield this.slots[(this.head + i) % this.maxRows]!.event;
      return;
    }
    const wanted = serverId.toLowerCase();
    const indexes = [...this.serverIndex].filter(([key]) => key.toLowerCase() === wanted).map(([, index]) => index);
    if (indexes.length === 0) return;
    if (indexes.length === 1) {
      const index = indexes[0];
      for (let i = index.start; i < index.items.length; i++) yield index.items[i]!.event;
      return;
    }
    const offsets = indexes.map((index) => index.start);
    while (true) {
      let selected = -1;
      let selectedId = Infinity;
      for (let i = 0; i < indexes.length; i++) {
        const slot = indexes[i].items[offsets[i]];
        if (slot && slot.event.id < selectedId) {
          selected = i;
          selectedId = slot.event.id;
        }
      }
      if (selected < 0) return;
      yield indexes[selected].items[offsets[selected]++]!.event;
    }
  }

  /** Retained events newest first, for a reader that stops early instead of paging. */
  newestFirst(): Generator<LogEvent> {
    return this.iterateEventsReverse();
  }

  private *iterateEventsReverse(serverId?: string): Generator<LogEvent> {
    if (serverId === undefined) {
      for (let i = this.size - 1; i >= 0; i--) yield this.slots[(this.head + i) % this.maxRows]!.event;
      return;
    }
    const wanted = serverId.toLowerCase();
    const indexes = [...this.serverIndex].filter(([key]) => key.toLowerCase() === wanted).map(([, index]) => index);
    const offsets = indexes.map((index) => index.items.length - 1);
    while (true) {
      let selected = -1;
      let selectedId = -1;
      for (let i = 0; i < indexes.length; i++) {
        const index = indexes[i];
        const slot = offsets[i] >= index.start ? index.items[offsets[i]] : undefined;
        if (slot && slot.event.id > selectedId) {
          selected = i;
          selectedId = slot.event.id;
        }
      }
      if (selected < 0) return;
      yield indexes[selected].items[offsets[selected]--]!.event;
    }
  }

  private filtered(options: PageOptions = {}): LogEvent[] {
    const events = this.scan(options);
    return options.sort ? sortEvents(events, options.sort, options.sortDirection ?? 'asc') : events;
  }

  /** Field names and the most common values for the current search input. */
  fieldSuggestions(input = '', serverId?: string): { fields: string[]; values: SuggestedValue[] } {
    const fields = new Set(BUILTIN_FIELDS);
    const top: TalliedValue[] = [];
    const target = completionTarget(input);
    const fieldPrefix = (target.field ?? target.value).toLowerCase();
    const valuePrefix = target.field ? target.value.toLowerCase() : '';
    // Field names are already maintained on ingest, so the common case — typing a
    // bare word — answers without touching the ring at all.
    const wantedServer = serverId?.toLowerCase();
    for (const key of this.columnKeys(serverId)) fields.add(key);
    if (target.field) {
      // Every keystroke after `field:` asks for the same field, so its values are
      // counted once and then kept current as events are added and evicted.
      let tally = this.valueTally;
      if (!tally || tally.field !== target.field || tally.server !== wantedServer) {
        tally = this.valueTally = {
          field: target.field,
          server: wantedServer,
          counts: new Map(),
          changed: false,
          untouched: 0,
        };
        for (let i = 0; i < this.size; i++) tallyEvent(tally, this.slots[(this.head + i) % this.maxRows]!.event, 1);
      }
      tally.untouched = 0;
      const wanted = (entry: TalliedValue) => entry.lower.startsWith(valuePrefix);
      if (tally.changed) {
        // Counts moved since the last keystroke, as while logs stream in: one pass keeps the 20 most
        // frequent matches, equal counts in the order first seen.
        for (const entry of tally.counts.values()) {
          if (!wanted(entry) || (top.length === 20 && entry.count <= top[19].count)) continue;
          let at = top.length;
          while (at > 0 && top[at - 1].count < entry.count) at--;
          top.splice(at, 0, entry);
          if (top.length > 20) top.pop();
        }
        tally.changed = false;
        tally.ranked = undefined;
      } else {
        // Typing with nothing new: rank once, then each keystroke stops at its 20th match.
        tally.ranked ??= [...tally.counts.values()].sort((a, b) => b.count - a.count);
        for (const entry of tally.ranked) {
          if (!wanted(entry)) continue;
          top.push(entry);
          if (top.length === 20) break;
        }
      }
    }
    return {
      fields: [...fields]
        .filter((field) => field.toLowerCase().startsWith(fieldPrefix))
        .sort()
        .slice(0, 40),
      values: top.map((entry) => ({ value: entry.text, count: entry.count })),
    };
  }

  errorGroups(options: PageOptions = {}, events?: LogEvent[]): ErrorGroup[] {
    return groupErrors(events ?? this.filtered(options));
  }

  patterns(options: PageOptions = {}, events?: LogEvent[], trendBuckets = 10): LogPattern[] {
    return findPatterns(events ?? this.filtered(options), options, trendBuckets);
  }

  analysis(options: PageOptions = {}): AnalysisResult {
    return analyzeEvents(this.filtered(options), options);
  }

  serverIds(): string[] {
    return [...this.serverIndex.keys()];
  }

  /** Exact source count for agent sharing; unlike viewer selection this is case-sensitive. */
  serverEventCount(serverId: string): number {
    return this.serverIndex.get(serverId)?.length ?? 0;
  }

  sessionEventCount(serverId: string, sessionId: string): number {
    const index = this.serverIndex.get(serverId);
    return index?.sessions.get(sessionId) ?? 0;
  }

  sessionIds(serverId?: string): string[] {
    const ids = new Set<string>();
    const indexes =
      serverId === undefined
        ? [...this.serverIndex.values()]
        : [this.serverIndex.get(serverId)].filter((index): index is ServerIndex => Boolean(index));
    for (const index of indexes) for (const id of index.sessions.keys()) ids.add(id);
    return [...ids];
  }

  serverLabel(serverId: string): string | undefined {
    const index = this.serverIndex.get(serverId);
    for (const slot of index?.iterateFromEnd() ?? []) return slot.event.server;
    return undefined;
  }

  stats(): Stats {
    return {
      total: this.total,
      retained: this.size,
      discarded: this.discarded,
      truncated: this.truncated,
      bytes: this.bytes,
      maxBytes: this.maxBytes,
      maxRows: this.maxRows,
    };
  }

  private *columnKeys(serverId?: string): Iterable<string> {
    if (serverId === undefined) {
      yield* this.columnCache;
      return;
    }
    const wanted = serverId.toLowerCase();
    for (const [key, index] of this.serverIndex) if (key.toLowerCase() === wanted) yield* index.fields.keys();
  }

  columnFields(serverId?: string): string[] {
    const fields = new Set<string>();
    for (const field of this.columnKeys(serverId)) {
      fields.add(field);
      if (fields.size === 200) break;
    }
    return [...fields].sort(fieldCollator.compare);
  }

  columns(serverId?: string): string[] {
    const known = this.columnFields(serverId);
    const preferred = [
      'service',
      'logger',
      'requestId',
      'traceId',
      'method',
      'path',
      'status',
      'statusCode',
      'durationMs',
      'host',
      'environment',
    ];
    const chosen: string[] = [];
    const groups = new Set<string>();
    for (const field of preferred) {
      const key = known.includes(field) ? field : known.find((key) => canonicalField(key) === canonicalField(field));
      if (key && !groups.has(canonicalField(key))) {
        chosen.push(key);
        groups.add(canonicalField(key));
      }
    }
    for (const key of known) {
      if (chosen.length >= 6) break;
      const canonical = canonicalField(key);
      if (
        groups.has(canonical) ||
        ['level', 'message'].includes(canonical) ||
        [
          '@timestamp',
          'ecs.version',
          'severityNumber',
          'SeverityNumber',
          'timeUnixNano',
          'observedTimeUnixNano',
          'body.stringValue',
          'Body.stringValue',
        ].includes(key)
      )
        continue;
      // Bare aliases of nested fields remain searchable, but need not duplicate
      // their dotted column in the small automatic selection.
      if (!key.includes('.') && known.some((other) => other.endsWith('.' + key))) continue;
      // Nor a dotted field whose bare alias a preferred field already chose.
      if (key.includes('.') && chosen.includes(key.slice(key.lastIndexOf('.') + 1))) continue;
      chosen.push(key);
      groups.add(canonical);
    }
    return chosen.slice(0, 6);
  }

  /** Every field observed in retained payloads, for sort and autocomplete controls. */
  fieldNames(): string[] {
    if (!this.fieldNamesCache) {
      const extra = [...this.columnCache]
        .filter((field) => !BUILTIN_FIELDS.includes(field))
        .sort(fieldCollator.compare);
      this.fieldNamesCache = [...BUILTIN_FIELDS, ...extra.slice(0, 200)].sort(fieldCollator.compare);
    }
    return this.fieldNamesCache.slice();
  }
}
