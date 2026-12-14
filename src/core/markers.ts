/** A divider the Logs panel draws between rows at a moment: a note about when something happened. Never an event. */
export interface Marker {
  id: number;
  /** When it was added, in epoch milliseconds. */
  at: number;
  label: string;
}

/** The most markers kept; the oldest go first. */
export const MARKERS_MAX = 50;
/** Automatic markers of one kind come no closer than this. */
export const MARKER_GAP_MS = 2000;

/** The markers of a window, oldest first. */
export class Markers {
  private items: Marker[] = [];
  private nextId = 1;
  private readonly lastAuto = new Map<string, number>();
  constructor(
    private readonly changed: () => void = () => {},
    private readonly now: () => number = Date.now,
  ) {}
  /** The markers, oldest first. */
  list(): readonly Marker[] {
    return this.items;
  }
  /**
   * Add a marker now. One with a `kind` is automatic: a kind that marked less than `MARKER_GAP_MS` ago is
   * skipped, so a burst of saves is one marker.
   */
  add(label: string, kind?: string): Marker | undefined {
    const at = this.now();
    if (kind !== undefined) {
      const last = this.lastAuto.get(kind);
      if (last !== undefined && at - last < MARKER_GAP_MS) return undefined;
      this.lastAuto.set(kind, at);
    }
    const marker = { id: this.nextId++, at, label: label.slice(0, 200) };
    this.items.push(marker);
    if (this.items.length > MARKERS_MAX) this.items.splice(0, this.items.length - MARKERS_MAX);
    this.changed();
    return marker;
  }
  remove(id: number): boolean {
    const index = this.items.findIndex((marker) => marker.id === id);
    if (index < 0) return false;
    this.items.splice(index, 1);
    this.changed();
    return true;
  }
  clear(): void {
    this.lastAuto.clear();
    if (!this.items.length) return;
    this.items = [];
    this.changed();
  }
}

/** A row of the table: an event, or a marker drawn between events. */
export type RowItem<E extends { timestampMs?: number }> = E | { marker: Marker };

/**
 * The rows with the markers placed among them by time. `rows` are in display order, oldest first or, with
 * `newestFirst`, newest first. A marker goes after the last row at or before its time (above it, newest first).
 * One older than every row is drawn at the oldest end only when `atOldest`, and one newer than every row at the
 * newest end only when `atNewest`, since otherwise its place is among rows on another page.
 */
export function placeMarkers<E extends { timestampMs?: number }>(
  rows: readonly E[],
  markers: readonly Marker[],
  newestFirst: boolean,
  atNewest: boolean,
  atOldest = false,
): RowItem<E>[] {
  if (!markers.length || !rows.length) return rows as RowItem<E>[];
  const count = rows.length;
  // A row without a time sits with the row before it, in time order.
  const times: number[] = [];
  let previous = -Infinity;
  for (let i = 0; i < count; i++) {
    const at = rows[newestFirst ? count - 1 - i : i].timestampMs;
    if (at !== undefined && at >= previous) previous = at;
    times.push(previous);
  }
  // Rows in time order are `times`; `slots[k]` holds the markers that come after the first k of them.
  const slots = new Map<number, Marker[]>();
  for (const marker of markers) {
    let low = 0;
    let high = count;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (times[middle] <= marker.at) low = middle + 1;
      else high = middle;
    }
    if ((low === 0 && !atOldest) || (low === count && !atNewest)) continue;
    (slots.get(low) ?? slots.set(low, []).get(low)!).push(marker);
  }
  if (!slots.size) return rows as RowItem<E>[];
  const items: RowItem<E>[] = [];
  const put = (k: number) => {
    const here = slots.get(k);
    if (here) for (const marker of newestFirst ? [...here].reverse() : here) items.push({ marker });
  };
  if (newestFirst) {
    put(count);
    for (let displayed = 0; displayed < count; displayed++) {
      items.push(rows[displayed]);
      put(count - 1 - displayed);
    }
  } else {
    for (let k = 0; k < count; k++) {
      put(k);
      items.push(rows[k]);
    }
    put(count);
  }
  return items;
}
