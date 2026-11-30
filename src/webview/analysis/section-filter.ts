import { create } from '../dom';

/** What the rows of a list can be sorted by: the most occurrences, the newest group, or the latest seen. */
export type SortKey = 'count' | 'first' | 'last';
const SORTS: [SortKey, string][] = [
  ['count', 'Count'],
  ['first', 'Newest'],
  ['last', 'Last seen'],
];

/**
 * A filter box and a sort switch for the lists of error groups and patterns. What was typed and chosen is kept
 * by list id, so the redraw as logs arrive keeps it; `redraw` draws the Analyze tab again.
 */
export function createFilters(redraw: () => void) {
  const text = new Map<string, string>();
  const sorts = new Map<string, SortKey>();

  /** The filter box and sort switch, to put above a list's rows. */
  function tools(id: string, placeholder: string): HTMLElement {
    const bar = create('div');
    bar.className = 'section-tools';
    const input = create('input');
    input.type = 'text';
    input.className = 'section-filter';
    input.placeholder = placeholder;
    input.setAttribute('aria-label', placeholder);
    input.dataset.filter = id;
    input.value = text.get(id) ?? '';
    input.addEventListener('input', () => {
      text.set(id, input.value);
      redraw();
    });
    const group = create('div');
    group.className = 'section-sort';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Sort by');
    for (const [key, label] of SORTS) {
      const button = create('button');
      button.type = 'button';
      button.textContent = label;
      button.dataset.sort = `${id}|${key}`;
      button.setAttribute('aria-pressed', String((sorts.get(id) ?? 'count') === key));
      button.addEventListener('click', () => {
        sorts.set(id, key);
        redraw();
      });
      group.append(button);
    }
    bar.append(input, group);
    return bar;
  }

  /** The rows that match the filter, in the chosen order. */
  function apply<T extends { first?: number; last?: number }>(
    id: string,
    items: readonly T[],
    haystack: (item: T) => string,
  ): T[] {
    const words = (text.get(id) ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const rows = words.length
      ? items.filter((item) => {
          const hay = haystack(item).toLowerCase();
          return words.every((word) => hay.includes(word));
        })
      : [...items];
    const key = sorts.get(id);
    if (key && key !== 'count') rows.sort((a, b) => (b[key] ?? -Infinity) - (a[key] ?? -Infinity));
    return rows;
  }

  const active = (id: string) => !!text.get(id)?.trim();
  return { tools, apply, active };
}
