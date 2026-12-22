import { getField } from './query/query';
import { parseSearch, rowFilter } from './store/search-plan';
import type { ChangeScopeLike } from './store/types';
import type { LogEvent } from './types';
import { usesChangedScope } from './query/query';

import { HIGHLIGHTS_MAX } from './highlight-limits';

/** A rule that colors the rows whose `field` is exactly `value`, however it is written in a search. */
export interface ValueHighlight {
  field: string;
  value: string;
}
/** A highlight rule: a search, or one field's value. */
export type HighlightSpec = string | ValueHighlight;

/**
 * Which highlight rule a row takes: the first whose query matches it, as the search box would, a summary stage aside.
 * A query that does not parse matches nothing. Undefined when there are no rules.
 */
export function highlighter(
  queries: readonly HighlightSpec[] | undefined,
  scope?: ChangeScopeLike,
): ((event: LogEvent) => number | undefined) | undefined {
  if (!queries?.length) return undefined;
  const rules = queries.slice(0, HIGHLIGHTS_MAX).map((query) => {
    if (typeof query !== 'string') {
      const { field, value } = query;
      return (event: LogEvent) => {
        const found = getField(event, field);
        return found !== undefined && found !== null && String(found) === value;
      };
    }
    try {
      const { parsed } = parseSearch(query);
      // A summary such as `| count` on its own chooses no rows, rather than all of them.
      return parsed.length ? rowFilter({}, Infinity, parsed, scope) : () => false;
    } catch {
      return () => false;
    }
  });
  return (event) => {
    const index = rules.findIndex((matches) => matches(event));
    return index < 0 ? undefined : index;
  };
}

/** Whether the rules' matches change with the diff, as a `changed:` term's do. */
export function highlightsUseChanges(queries: readonly HighlightSpec[] | undefined): boolean {
  return (queries ?? []).some((query) => {
    if (typeof query !== 'string') return false;
    try {
      return usesChangedScope(parseSearch(query).parsed);
    } catch {
      return false;
    }
  });
}
