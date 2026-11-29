import type { LogEvent } from '../types';
import type { Shape } from './field-shapes';

/** A retained event in the ring, with its estimated size. */
export interface Slot {
  event: LogEvent;
  bytes: number;
  /** The field names of the event, shared by the events of its source that have the same ones. */
  shape?: Shape;
}

// A small append-only deque of slot refs for one server, oldest first. Eviction
// from the main ring always removes the globally oldest surviving event, which
// is always that event's own server's oldest surviving entry too, so `shift()`
// here stays correct without re-scanning anything.
export class ServerIndex {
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

export function findServerKey(index: Map<string, ServerIndex>, value: string): string | undefined {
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

/** The indexes of a server id, compared without case: differently cased ids each have one. */
export function indexesOf(index: Map<string, ServerIndex>, serverId: string): ServerIndex[] {
  const wanted = serverId.toLowerCase();
  return [...index].filter(([key]) => key.toLowerCase() === wanted).map(([, server]) => server);
}

// First event after an id boundary in any chronological, randomly accessible
// sequence (the ring or a server's deque). IDs can have gaps after dropped lines.
export function upperBound(length: number, eventAt: (offset: number) => LogEvent, id: number): number {
  let low = 0;
  let high = length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (eventAt(middle).id <= id) low = middle + 1;
    else high = middle;
  }
  return low;
}

// Server indexes are chronological deques. A mixed-case server id can have
// more than one deque; merge those few ordered streams without rebuilding a
// ring-sized temporary array for exports and analysis.
export function* indexedEvents(indexes: ServerIndex[]): Generator<LogEvent> {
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

/** The events of these indexes, newest first. */
export function* indexedEventsReverse(indexes: ServerIndex[]): Generator<LogEvent> {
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
