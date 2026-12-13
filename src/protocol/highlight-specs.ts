import { HIGHLIGHT_QUERY_MAX, HIGHLIGHTS_MAX } from '../core/highlight-limits';
import type { HighlightSpec } from '../core/highlights';

/** The highlight rules of a request: searches and field values, at most `HIGHLIGHTS_MAX`, each bounded. */
export function highlightSpecs(value: unknown): HighlightSpec[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const specs: HighlightSpec[] = [];
  for (const item of value) {
    if (specs.length >= HIGHLIGHTS_MAX) break;
    if (typeof item === 'string') specs.push(item.slice(0, HIGHLIGHT_QUERY_MAX));
    else if (item && typeof item.field === 'string' && typeof item.value === 'string')
      specs.push({ field: item.field.slice(0, HIGHLIGHT_QUERY_MAX), value: item.value.slice(0, HIGHLIGHT_QUERY_MAX) });
  }
  return specs;
}
