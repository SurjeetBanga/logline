import { operationQuery } from './analysis-requests';
import type { LogEvent } from './types';

/** A field value far more common among the focus events, such as the errors, than among the rest. */
export interface ContrastItem {
  field: string;
  /** The field as Analyze names it, such as `Source` for `serverId`. */
  label: string;
  value: string;
  /** The value as shown, such as a source's name, when it is not the value itself. */
  valueLabel?: string;
  /**
   * The share of the focus events with this value, and of the rest, 0 to 1. Each is measured on up to 2,000 of
   * them, spread evenly, except that the rest's share of a facet, the operation, or the source counts every event.
   */
  focusShare: number;
  restShare: number;
  /** How many times more common the value is in the focus: `focusShare / max(restShare, 1%)`. */
  lift: number;
  /** A Logs search for the events with this value. */
  query?: string;
}

/** What sets the focus events apart from the rest of the logs. */
export interface Contrast {
  /** Compared with the rest: the errors, or the events in a window of time. */
  focus: 'errors' | 'window';
  focusCount: number;
  items: ContrastItem[];
}

/** What the analysis has already counted over every event, which spares contrast counting it again. */
export interface ContrastTotals {
  /** The value counts of each field broken down in Top values, `serverId` among them when there are sources. */
  facets: { field: string; label: string; counts: Map<string, number>; labels?: Map<string, string> }[];
  /** How many events an operation has, of all of them. */
  operation: (operation: string) => number;
  /** Fields no breakdown looks at, such as ids, durations, and timestamps. */
  skip: (field: string) => boolean;
}

/** The most other fields followed among the focus events. */
const MAX_FIELDS = 30;
/** More values than this among the focus events make a field an identifier, not a category. */
const MAX_VALUES = 50;
/** A field must be on this share of the focus events. */
const MIN_PRESENT = 0.2;
/** A value must be on this share of the focus events, and on at least `MIN_EVENTS` of them. */
const MIN_SHARE = 0.3;
const MIN_EVENTS = 5;
/** And this many times more common there than among the rest. */
const MIN_LIFT = 2;
/** The least share of the rest a lift divides by, so a value missing from it is not infinitely common. */
const FLOOR = 0.01;
const MAX_ITEMS = 8;
/** How many of the focus events, and of the other logs, spread evenly, show how common a value is among them. */
const SAMPLE = 2000;
/** A field a search can name without quoting. */
const PLAIN_FIELD = /^[A-Za-z_][A-Za-z0-9_.]*$/;

interface Field {
  label: string;
  /** How many focus events have the field. */
  present: number;
  /** The focus events with each value; none once the field has too many or prose. */
  values?: Map<string, number>;
  /** A facet's counts over every event. */
  totals?: Map<string, number>;
  labels?: Map<string, string>;
}

/** A value that passed the focus thresholds: how many focus events have it, and how many of `of` other logs. */
interface Pair {
  item: Omit<ContrastItem, 'focusShare' | 'restShare' | 'lift'>;
  focus: number;
  rest: number;
  of: number;
  /** The most of `of` that leave the value twice as common among the focus. */
  cap: number;
}

const bump = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;
const text = (value: unknown) => (typeof value === 'string' ? value : String(value));

/**
 * Collects the focus events as the analysis loop visits them: the errors, or those in `window` when it is given.
 * The rest of the logs are every other event. Its result names the field values far more common in the focus.
 */
export function createContrast(window?: { from: number; to: number }) {
  const focus: LogEvent[] = [];
  const operations: (string | undefined)[] = [];
  /** Where each focus event is among all of them, in order. */
  const at: number[] = [];
  let seen = 0;

  function add(event: LogEvent, error: boolean, operation: string | undefined) {
    const index = seen++;
    if (window) {
      const time = event.timestampMs;
      if (time === undefined || time < window.from || time > window.to) return;
    } else if (!error) return;
    focus.push(event);
    operations.push(operation);
    at.push(index);
  }

  /** Up to `SAMPLE` of the other logs, as `sampler` takes them, found by stepping over the focus events. */
  function restSample(events: LogEvent[], rest: number): LogEvent[] {
    const step = Math.ceil(rest / SAMPLE);
    const sample: LogEvent[] = [];
    let skipped = 0;
    for (let start = 0; start < rest; start += step) {
      const other = start + offset(start, step);
      if (other >= rest) break;
      // The other log `other` is the event after it and the focus events before it.
      while (skipped < at.length && at[skipped] <= other + skipped) skipped++;
      sample.push(events[other + skipped]);
    }
    return sample;
  }

  /**
   * Counts the fields of up to `SAMPLE` of the focus events: the facets, then the first others they have, while
   * they look like categories.
   */
  function focusFields(totals: ContrastTotals) {
    const fields = new Map<string, Field | null>();
    for (const facet of totals.facets)
      fields.set(facet.field, {
        label: facet.label,
        present: 0,
        values: new Map(),
        totals: facet.counts,
        labels: facet.labels,
      });
    const source = fields.get('serverId');
    fields.delete('serverId');
    const operation = new Map<string, number>();
    const level = new Map<string, number>();
    let others = 0;
    let counted = 0;
    const take = sampler(focus.length);
    for (let index = 0; index < focus.length; index++) {
      if (!take()) continue;
      counted++;
      const event = focus[index];
      if (source && event.serverId !== undefined) bump(source.values!, event.serverId);
      const key = operations[index];
      if (key) bump(operation, key);
      if (window && event.level) bump(level, String(event.level));
      const record = event.fields;
      for (const name in record) {
        let field = fields.get(name);
        if (field === undefined) {
          field = others < MAX_FIELDS && !totals.skip(name) ? { label: name, present: 0, values: new Map() } : null;
          if (field) others++;
          fields.set(name, field);
        }
        if (!field?.values) continue;
        const raw = record[name];
        const value = text(raw);
        field.present++;
        bump(field.values, value);
        // Facets are categories already; any other field stops being followed once it looks like ids or prose.
        if (
          !field.totals &&
          ((raw !== null && typeof raw === 'object') || value.length > 80 || field.values.size > MAX_VALUES)
        )
          field.values = undefined;
      }
    }
    return { fields, source, operation, level, counted };
  }

  function result(events: LogEvent[], totals: ContrastTotals): Contrast | undefined {
    const focusCount = focus.length;
    const restCount = events.length - focusCount;
    if (focusCount < MIN_EVENTS || restCount <= 0) return undefined;
    const { fields, source, operation, level, counted } = focusFields(totals);
    /** How many focus events have a value, from how many of those counted do. */
    const scale = focusCount / counted;
    let sample: LogEvent[] | undefined;
    const pairs: Pair[] = [];
    /** Values whose count among the other logs the analysis has not counted already. */
    const scans: Scan[] = [];
    const consider = (
      field: string,
      label: string,
      counts: Map<string, number>,
      total?: (value: string) => number,
      labels?: Map<string, string>,
    ) => {
      const unknown: Pair[] = [];
      for (const [value, count] of counts) {
        if (count * scale < MIN_EVENTS || count < counted * MIN_SHARE) continue;
        const query =
          field === 'operation'
            ? operationQuery(value)
            : PLAIN_FIELD.test(field)
              ? `${field}:${JSON.stringify(value)}`
              : undefined;
        const valueLabel = labels?.get(value);
        const pair: Pair = {
          item: {
            field,
            label,
            value,
            ...(valueLabel && valueLabel !== value ? { valueLabel } : {}),
            ...(query ? { query } : {}),
          },
          focus: count,
          rest: total ? total(value) - Math.round(count * scale) : 0,
          of: restCount,
          cap: Infinity,
        };
        if (!total) {
          sample ??= restSample(events, restCount);
          pair.of = sample.length;
          pair.cap = Math.floor((pair.of * count) / counted / MIN_LIFT);
          unknown.push(pair);
        }
        pairs.push(pair);
      }
      if (unknown.length) scans.push({ field, pairs: unknown });
    };
    if (source)
      consider('serverId', source.label, source.values!, (value) => source.totals!.get(value) ?? 0, source.labels);
    consider('operation', 'operation', operation, totals.operation);
    if (window) consider('level', 'level', level);
    for (const [name, field] of fields) {
      if (!field?.values) continue;
      if (field.totals) {
        consider(name, field.label, field.values, (value) => field.totals!.get(value) ?? 0);
        continue;
      }
      // A nested value is also under its bare name; the bare one is enough.
      const bare = name.slice(name.lastIndexOf('.') + 1);
      if (field.present < counted * MIN_PRESENT || (bare !== name && fields.get(bare)?.values)) continue;
      consider(name, name, field.values);
    }
    if (sample) countRest(sample, scans);
    const items = pairs
      .map(({ item, focus: count, rest, of }) => {
        const focusShare = count / counted;
        const restShare = Math.max(0, rest) / of;
        return { ...item, focusShare, restShare, lift: focusShare / Math.max(restShare, FLOOR) };
      })
      .filter((item) => item.lift >= MIN_LIFT)
      .sort(
        (a, b) =>
          b.focusShare - b.restShare - (a.focusShare - a.restShare) ||
          b.lift - a.lift ||
          a.field.localeCompare(b.field) ||
          a.value.localeCompare(b.value),
      )
      .slice(0, MAX_ITEMS)
      .map((item) => ({
        ...item,
        focusShare: round(item.focusShare, 3),
        restShare: round(item.restShare, 3),
        lift: round(item.lift, 1),
      }));
    return items.length ? { focus: window ? 'window' : 'errors', focusCount, items } : undefined;
  }

  return { add, result };
}

/**
 * Takes one of each run of `step` items it is called for, in turn, so that `count` of them give up to `SAMPLE`;
 * reading every event's fields would cost more than the rest of the analysis. Which one of each run is scrambled,
 * so logs that repeat in a cycle, such as every tenth, are not all taken or all missed.
 */
function sampler(count: number): () => boolean {
  const step = Math.ceil(count / SAMPLE);
  let seen = 0;
  let pick = 0;
  return () => {
    const place = seen % step;
    if (!place) pick = offset(seen, step);
    seen++;
    return place === pick;
  };
}

/** Which item of the run of `step` from `start` a sample takes. */
const offset = (start: number, step: number) => (Math.imul(start + 1, 0x9e3779b1) >>> 16) % step;

/** A field whose values' counts among the other logs are not known: `level`, or one of the event's fields. */
interface Scan {
  field: string;
  pairs: Pair[];
}

/** Counts the values in the sample of the other logs. One stops being counted once it is too common to stand out. */
function countRest(sample: LogEvent[], scans: Scan[]): void {
  // One field at a time, so each walk reads the same key from every event.
  for (const { field, pairs } of scans) {
    const level = field === 'level';
    for (let index = 0; index < sample.length && pairs.length; index++) {
      const event = sample[index];
      const raw = level ? event.level : event.fields?.[field];
      if (raw === undefined) continue;
      const value = text(raw);
      for (let next = 0; next < pairs.length; next++) {
        const pair = pairs[next];
        if (pair.item.value !== value) continue;
        if (++pair.rest > pair.cap) pairs.splice(next, 1);
        break;
      }
    }
  }
}
