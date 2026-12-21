import type { LogEvent } from '../../core/types';

/** A run of rows that look the same, shown as one. */
export interface Repeat {
  /** How many rows it stands for. */
  count: number;
  /** When the first and last of them were logged. */
  firstMs?: number;
  lastMs?: number;
  /** What tells its rows apart from others, for expanding them. */
  key: string;
  /** The oldest of its rows, which follows the row before the run. */
  firstId: number;
}

/** The most of a message a row holds: past it, two rows may differ in what neither shows. */
const MESSAGE_LIMIT = 512;

/**
 * What makes two rows the same line said again: their message, level, source, run, and the fields shown as columns. A
 * row whose message is cut is never the same as another.
 */
export function repeatKey(event: LogEvent): string {
  const { id, level, message = '', serverId, sessionId, stream, fields } = event;
  return [
    level,
    serverId ?? stream ?? '',
    sessionId ?? '',
    message,
    fields ? JSON.stringify(fields) : '',
    message.length >= MESSAGE_LIMIT ? id : '',
  ].join('\u0000');
}

/**
 * Fold each run of consecutive rows that look the same into its newest row, in the order shown. `expanded`
 * holds the keys of runs to leave unfolded, and `held` the ids of rows in use, the open one first, then the picked
 * ones: a run that has one is shown by it, so it stays in place as more of the same arrive. Rows that are not
 * repeated stay as they are, so a page without repeats comes back as the same array.
 */
export function collapseRepeats(
  events: readonly LogEvent[],
  expanded: ReadonlySet<string> = new Set(),
  held: readonly number[] = [],
): { rows: LogEvent[]; repeats: Map<number, Repeat> } {
  const repeats = new Map<number, Repeat>();
  if (events.length < 2) return { rows: events as LogEvent[], repeats };
  const rows: LogEvent[] = [];
  let start = 0;
  while (start < events.length) {
    const key = repeatKey(events[start]);
    let end = start + 1;
    while (end < events.length && repeatKey(events[end]) === key) end++;
    if (end - start === 1 || expanded.has(key)) {
      for (let i = start; i < end; i++) rows.push(events[i]);
    } else {
      let newest = events[start];
      let oldest = events[start];
      for (let i = start + 1; i < end; i++) {
        const event = events[i];
        if (event.id > newest.id) newest = event;
        if (event.id < oldest.id) oldest = event;
      }
      const run = held.length ? events.slice(start, end) : [];
      const inUse = held.find((id) => run.some((event) => event.id === id));
      const shown = run.find((event) => event.id === inUse) ?? newest;
      repeats.set(shown.id, {
        count: end - start,
        firstMs: oldest.timestampMs,
        lastMs: newest.timestampMs,
        key,
        firstId: oldest.id,
      });
      rows.push(shown);
    }
    start = end;
  }
  return { rows: repeats.size ? rows : (events as LogEvent[]), repeats };
}

/**
 * How long after the row before it, in time order, each row was logged, by id. A folded run is measured
 * from its first row. The oldest row on the page has nothing before it, so it has no entry.
 */
export function timesSincePrevious(
  chronological: readonly LogEvent[],
  repeats: ReadonlyMap<number, Repeat>,
): Map<number, number> {
  const since = new Map<number, number>();
  let previous: number | undefined;
  for (const event of chronological) {
    const time = event.timestampMs;
    if (time === undefined || !Number.isFinite(time)) continue;
    if (previous !== undefined) since.set(event.id, Math.max(0, time - previous));
    previous = time;
  }
  // A folded run is shown by one of its rows, but follows the row before its first.
  for (const [id, repeat] of repeats) {
    const gap = since.get(repeat.firstId);
    if (gap === undefined) since.delete(id);
    else since.set(id, gap);
  }
  return since;
}

/** A gap between rows, short: `+2 ms`, `+1.204 s`, `+3 m 12 s`, `+1 h 4 m`. */
export function formatSince(ms: number): string {
  if (ms < 1000) return `+${Math.round(ms)} ms`;
  if (ms < 60000) return `+${(ms / 1000).toFixed(3).replace(/\.?0+$/, '')} s`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 3600) return `+${Math.floor(seconds / 60)} m ${seconds % 60} s`;
  if (seconds < 86400) return `+${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} m`;
  return `+${Math.floor(seconds / 86400)} d ${Math.floor((seconds % 86400) / 3600)} h`;
}
