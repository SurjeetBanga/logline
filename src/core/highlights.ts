import { parseSearch, rowFilter } from './store/search-plan';
import type { ChangeScopeLike } from './store/types';
import type { LogEvent } from './types';
import { usesChangedScope } from './query/query';

import { HIGHLIGHTS_MAX } from './highlight-limits';

/**
 * Which highlight rule a row takes: the first whose query matches it, as the search box would. A query that does not
 * parse matches nothing. Undefined when there are no rules.
 */
export function highlighter(
  queries: readonly string[] | undefined,
  scope?: ChangeScopeLike,
): ((event: LogEvent) => number | undefined) | undefined {
  if (!queries?.length) return undefined;
  const rules = queries.slice(0, HIGHLIGHTS_MAX).map((query) => {
    try {
      return rowFilter({}, Infinity, parseSearch(query).parsed, scope);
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
export function highlightsUseChanges(queries: readonly string[] | undefined): boolean {
  return (queries ?? []).some((query) => {
    try {
      return usesChangedScope(parseSearch(query).parsed);
    } catch {
      return false;
    }
  });
}
