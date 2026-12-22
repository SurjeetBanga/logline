// The summary a search may end in, such as `| count by route`: where it starts, and what it says. Apart from
// aggregate.ts, which computes it, so the Logs panel's script can check a search without the host's RE2.

/** What a stage computes, over each group's logs or over one numeric field of them. */
export const AGGREGATE_FUNCTIONS = ['count', 'sum', 'avg', 'min', 'max', 'p50', 'p95', 'p99'] as const;
export type AggregateFunction = (typeof AGGREGATE_FUNCTIONS)[number];
/** The most fields a stage groups by. */
export const MAX_BY_FIELDS = 3;

/** One summary stage, as `| p95(durationMs) by service` says it. */
export interface Stage {
  fn: AggregateFunction;
  /** The numeric field; none for `count`. */
  field?: string;
  by: string[];
}

/** One search term, without altering quoted literals or whitespace inside ranges. */
export const TERM = /(?:"(?:\\.|[^"\\])*"?|\[[^\]"\r\n]*\]|[^\s"[]|\[)+/g;

const isFunction = (name: string): name is AggregateFunction =>
  (AGGREGATE_FUNCTIONS as readonly string[]).includes(name.toLowerCase());

/**
 * Whether what follows a standalone `|` is a stage, well formed or not. Anything else is text to search for, as
 * a `|` always was: `id | name`, `count | total rows`. A function Logline has is one when nothing, `(`, or `by`
 * follows it; any other name only in the shape of a call that ends the search, so `| median(x)` can be answered.
 */
function startsStage(text: string, nextIsStage: boolean): boolean {
  const name = /^\s*([A-Za-z_]\w*)/.exec(text);
  if (!name) return false;
  const rest = text.slice(name[0].length);
  if (!isFunction(name[1])) return /^\([^()]*\)\s*(?:$|by(?:\s|$))/i.test(rest);
  return /^\s*(?:$|\(|by(?:\s|$))/i.test(rest) || (nextIsStage && /^\s*\|/.test(rest));
}

/** Where a search's stage starts, at its `|`, or -1 when it has none. */
export function stageIndex(query: string): number {
  if (!query.includes('|')) return -1;
  let found = -1;
  const pipes = [...query.matchAll(TERM)].filter((term) => term[0] === '|');
  // From the end, since a function before another stage starts one too: that search has two, which is an error.
  for (const pipe of pipes.reverse()) {
    const after = pipe.index + 1;
    if (startsStage(query.slice(after), found >= 0 && query.indexOf('|', after) === found)) found = pipe.index;
  }
  return found;
}

/** Whether a token of `queryTokens` is the search's stage. */
export const isStageToken = (token: string): boolean => /^\|\s/.test(token);

/** A search without its stage: the filters, for whatever only chooses logs. */
export function filterText(query: string): string {
  const start = stageIndex(query);
  return start < 0 ? query : query.slice(0, start).trim();
}

/** A search with its filters changed, and the stage it ends in, if any, still at the end. */
export function changeFilters(query: string, change: (filters: string) => string): string {
  const start = stageIndex(query);
  return start < 0 ? change(query) : `${change(filterText(query))} ${query.slice(start).trim()}`.trim();
}

const FUNCTION_LIST = `${AGGREGATE_FUNCTIONS.slice(0, -1).join(', ')}, or ${AGGREGATE_FUNCTIONS.at(-1)}`;
// A field as a search names it, or quoted when its name has other characters.
const FIELD = /\s*(?:"((?:\\.|[^"\\])+)"|@?([A-Za-z_][\w.@/-]*))\s*/y;

/** Read a stage, with or without its `|`. The error is shown to whoever typed it. */
export function parseStage(text: string): { stage: Stage; error?: never } | { stage?: never; error: string } {
  let at = 0;
  const take = (pattern: RegExp): RegExpExecArray | undefined => {
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (match) at = pattern.lastIndex;
    return match ?? undefined;
  };
  const field = (): string | undefined => {
    const match = take(FIELD);
    if (!match) return undefined;
    if (match[1] === undefined) return match[2];
    try {
      return JSON.parse(`"${match[1]}"`) as string;
    } catch {
      return match[1];
    }
  };
  const name = take(/\s*\|?\s*([A-Za-z_]\w*)\s*/y)?.[1];
  if (!name) return { error: `Start the summary with ${FUNCTION_LIST}.` };
  if (!isFunction(name)) return { error: `Unknown function "${name.slice(0, 40)}". Use ${FUNCTION_LIST}.` };
  const fn = name.toLowerCase() as AggregateFunction;
  const stage: Stage = { fn, by: [] };
  if (take(/\(/y)) {
    const named = field();
    if (named !== undefined) stage.field = named;
    if (stage.field !== undefined && take(/,/y))
      return { error: `${fn} takes ${fn === 'count' ? 'no field' : `one field, such as ${fn}(durationMs)`}.` };
    if (!take(/\s*\)\s*/y))
      return {
        error: text.includes(')', at)
          ? `${fn} cannot read that field name. Put a name with other characters in double quotes.`
          : `Close the parenthesis after ${fn}.`,
      };
  }
  if (fn === 'count' && stage.field !== undefined) {
    const wanted = stage.field.slice(0, 40);
    return { error: `count takes no field. To count the logs that have ${wanted}, search exists:${wanted} | count.` };
  }
  if (fn !== 'count' && stage.field === undefined) return { error: `${fn} needs a field, such as ${fn}(durationMs).` };
  if (take(/by(?=\s|"|$)/iy)) {
    do {
      const by = field();
      if (by === undefined) return { error: 'Name the field to group by, such as by service.' };
      if (!stage.by.includes(by)) stage.by.push(by);
    } while (take(/,/y));
    if (stage.by.length > MAX_BY_FIELDS) return { error: `Group by at most ${MAX_BY_FIELDS} fields.` };
  }
  if (text[at] === '|') return { error: 'A search can end in only one summary.' };
  if (at < text.length)
    return {
      error: stage.by.length
        ? 'Separate the fields after by with commas, and put filters before the |.'
        : `After ${stageText(stage)}, only by and its fields can follow. Put filters before the |.`,
    };
  return { stage };
}

/** Why a search's stage cannot be read, or undefined when it can or there is none. */
export function stageError(query: string): string | undefined {
  const start = stageIndex(query);
  return start < 0 ? undefined : parseStage(query.slice(start)).error;
}

const fieldText = (name: string) => (/^[A-Za-z_][\w.@/-]*$/.test(name) ? name : JSON.stringify(name));

/** A stage as it is typed after its `|`, such as `p95(durationMs) by service`. */
export function stageText({ fn, field, by }: Stage): string {
  return `${fn}${field === undefined ? '' : `(${fieldText(field)})`}${by.length ? ` by ${by.map(fieldText).join(', ')}` : ''}`;
}
