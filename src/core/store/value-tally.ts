import { displayText } from '../display-text';
import { fieldValue } from '../event-order';
import type { LogEvent } from '../types';

/** A value of the autocompleted field, how many retained events have it, and its lowercase text. */
export interface TalliedValue {
  text: string;
  lower: string;
  count: number;
}

/** One field's values across retained events, of every source or of one (lowercase). */
export interface ValueTally {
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

/** An empty tally of a field's values, of every source or of one (lowercase). */
export function newTally(field: string, server: string | undefined): ValueTally {
  return { field, server, counts: new Map(), changed: false, untouched: 0 };
}

export function tallyEvent(tally: ValueTally, event: LogEvent, delta: 1 | -1): void {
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

/** The 20 most frequent values that start with a lowercase prefix, equal counts in the order first seen. */
export function topValues(tally: ValueTally, prefix: string): TalliedValue[] {
  const top: TalliedValue[] = [];
  const wanted = (entry: TalliedValue) => entry.lower.startsWith(prefix);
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
  return top;
}
