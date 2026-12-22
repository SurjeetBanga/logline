import type { AggregateGroup, AggregateResult } from '../../core/query/aggregate';
import type { Stage } from '../../core/query/stage';
import type { Table } from '../analysis/analysis-copy';
import { count, plural } from '../analysis/chart-parts';
import { addFilterTerm, type FilterChoice } from '../search/cell-filter';
import { timeZoneOption } from '../time';

// What a summary says, apart from how it is drawn: its numbers, its notes, and the filters behind each group.

const decimals = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const small = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 });
const number = (value: number) => (Math.abs(value) < 1 ? small : decimals).format(value);

// `durationMs` with its other names, and any name that ends in the unit, such as `queryMs` or `db.time_ms`.
const MILLISECONDS = /(?:Ms|MS|[_.]ms|[Mm]illis(?:econds)?)$|^(?:ms|duration|responseTime)$/;

/** A value as the function gave it: `42`, `333 ms`, or `2.71 s`; a dash for none. */
export function valueText(value: number | null | undefined, { fn, field = '' }: Pick<Stage, 'fn' | 'field'>): string {
  if (value === null || value === undefined) return '–';
  if (fn === 'count' || !MILLISECONDS.test(field)) return number(value);
  if (Math.abs(value) < 999.5) return `${Math.abs(value) < 10 ? number(value) : count(Math.round(value))} ms`;
  const seconds = value / 1000;
  return `${seconds.toLocaleString(undefined, Math.abs(seconds) < 100 ? { minimumSignificantDigits: 3, maximumSignificantDigits: 3 } : { maximumFractionDigits: 0 })} s`;
}

/** `a`, `a or b`, or `a, b or c`. */
const either = (names: string[]) => names.join(', ').replace(/, ([^,]*)$/, ' or $1');

/** What the result covers: the logs counted, and those that match but are left out. */
export function coverage(result: AggregateResult): string {
  const { counted, lacking, untracked, missing } = result;
  const without = lacking
    ? ` ${count(lacking)} more ${lacking === 1 ? 'matches but has' : 'match but have'} no ${either(missing.map(({ field }) => field))}.`
    : '';
  const beyond = untracked
    ? ` ${count(untracked)} more ${untracked === 1 ? 'is' : 'are'} in groups past the first ${count(result.totalGroups)}, which are not counted.`
    : '';
  return `${plural(counted, 'log')} counted.${without}${beyond}`;
}

/** Why there is nothing to show, or undefined when there is. */
export function nothing(result: AggregateResult): string | undefined {
  const { counted, matched, missing, stage } = result;
  if (counted || (!matched && !stage.by.length && stage.fn === 'count')) return undefined;
  if (!matched) return 'No logs match this search.';
  const fields = either(missing.map(({ field }) => field));
  return matched === 1
    ? `1 log matches, but it has no ${fields}.`
    : `${count(matched)} logs match, but none has ${missing.length > 1 ? 'every field the summary needs' : fields}.`;
}

/** The groups listed of those found, and what the others hold; undefined when all are listed. */
export function unlisted({ groups, omitted, totalGroups, untracked }: AggregateResult): string | undefined {
  if (!omitted) return undefined;
  const rest = `The other ${count(omitted.groups)} ${omitted.groups === 1 ? 'holds' : 'hold'} ${plural(omitted.events, 'log')}.`;
  return `${count(groups.length)} of ${untracked ? 'at least ' : ''}${count(totalGroups)} groups. ${rest}`;
}

/** The rows as they are listed, with plain numbers. */
export function summaryTable({ stage, groups }: AggregateResult): Table {
  // A count's own column is its logs.
  const logs = stage.fn !== 'count';
  return {
    head: [...stage.by, functionText(stage), ...(logs ? ['Logs'] : [])],
    rows: groups.map(({ values, value, events }) => [...values, value ?? '', ...(logs ? [events] : [])]),
  };
}

/** The stage without its `by`, such as `p95(durationMs)`: what its value's column is called. */
export const functionText = ({ fn, field }: Pick<Stage, 'fn' | 'field'>) =>
  field === undefined ? fn : `${fn}(${field})`;

const DAY = 24 * 60 * 60 * 1000;

/** Both ends of a time range, to the second when it is short and with the date when it is long. */
export function rangeText(from: number, to: number, timezone: string): [from: string, to: string] {
  const options: Intl.DateTimeFormatOptions = {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    ...(to - from < 3 * 60 * 1000 ? { second: '2-digit' } : {}),
    ...(to - from >= DAY ? { month: 'short', day: 'numeric' } : {}),
    ...timeZoneOption(timezone),
  };
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat(undefined, options);
  } catch {
    // A timezone setting the browser does not know.
    format = new Intl.DateTimeFormat(undefined, { ...options, timeZone: undefined });
  }
  return [format.format(from), format.format(to)];
}

// What a search can filter on by name; these names mean something else in a filter.
const FILTERABLE = /^(?!(?:exists|last|changed|time|timestamp)$)[A-Za-z_][\w.]*$/i;
/** The longest value the host sends whole. */
const WHOLE = 200;

/** A value as an expression, without spaces or quotes, which would end a term. */
const literal = (value: string) =>
  value
    .replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
    .replace(/[\s"]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);

/**
 * The search with one group's filters added before its summary, so its rows are that group's logs, or why there can be
 * none. A field filter finds its text anywhere in a value, so where `service:pay` would also find another group's
 * `payments`, or groups are unlisted and may hold one, the whole value is matched instead.
 */
export function groupSearch(query: string, result: AggregateResult, group: AggregateGroup): FilterChoice {
  const { stage, groups, omitted, untracked, missing } = result;
  const terms: string[] = [];
  for (const [at, field] of stage.by.entries()) {
    if (!FILTERABLE.test(field)) return { reason: `A search cannot filter on the field ${JSON.stringify(field)}.` };
    const value = group.values[at];
    const lower = value.toLowerCase();
    const alike =
      Boolean(omitted || untracked) ||
      groups.some(({ values }) => values[at] !== value && values[at].toLowerCase().includes(lower));
    if (value.length >= WHOLE) terms.push(`${field}:/^${literal(value)}/`);
    else if (!value || alike) terms.push(`${field}:/^${literal(value)}$/`);
    else terms.push(`${field}:${JSON.stringify(value)}`);
    // A log without the field reads as empty too.
    if (!value) terms.push(`exists:${field}`);
  }
  // The group's logs that had no number were not counted in it.
  if (stage.field !== undefined && missing.some(({ field }) => field === stage.field) && FILTERABLE.test(stage.field))
    terms.push(`exists:${stage.field}`);
  return addFilterTerm(query, terms.join(' '));
}
