import { HIGHLIGHT_QUERY_MAX, HIGHLIGHTS_MAX } from '../core/highlight-limits';
import { queryError } from '../core/query/query-validation';
import type { Elements } from './dom';
import { create } from './dom';
import type { EventScope } from './event-scope';
import type { createPopovers } from './popovers';
import type { ViewerState } from './state';

/** The colors a highlight rule can take; each is the editor's chart color of the same name. */
export const HIGHLIGHT_COLORS = ['yellow', 'blue', 'green', 'purple', 'red', 'orange'] as const;
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number];
/** Rows matching `query`, as the search box matches, are shown in `color`. */
export interface HighlightRule {
  query: string;
  color: HighlightColor;
}

/** The rules of saved state; anything that is not a rule is dropped. */
export function parseHighlights(value: unknown): HighlightRule[] {
  const rules: HighlightRule[] = [];
  if (Array.isArray(value))
    for (const item of value) {
      const { query, color } = (item ?? {}) as Partial<HighlightRule>;
      if (
        rules.length < HIGHLIGHTS_MAX &&
        typeof query === 'string' &&
        query.trim() &&
        query.length <= HIGHLIGHT_QUERY_MAX &&
        HIGHLIGHT_COLORS.includes(color as HighlightColor)
      )
        rules.push({ query, color: color as HighlightColor });
    }
  return rules;
}

/**
 * The Highlights panel beside Columns: the rules, with a color to change and a button to remove each, and
 * ways to add one: the applied search, or a query typed here.
 */
export function createHighlights(
  elements: Elements,
  state: ViewerState,
  scope: EventScope,
  createPopover: ReturnType<typeof createPopovers>['createPopover'],
  /** The search applied now. */
  search: () => string,
  /** A rule was added or removed, so rows are asked for again. */
  changed: () => void,
  /** A rule's color changed; rows are drawn again. */
  recolored: () => void,
  /** A rule was added, for usage counts. */
  added: () => void,
) {
  createPopover(
    elements.highlightsButton.closest<HTMLElement>('.popover-container')!,
    elements.highlightsButton,
    elements.highlightsPanel,
  );
  /** Why a query cannot become a rule, or undefined when it can. */
  function problem(input: string): string | undefined {
    const query = input.trim();
    if (!query) return 'Type a search to highlight.';
    if (state.highlights.length >= HIGHLIGHTS_MAX) return `At most ${HIGHLIGHTS_MAX} highlights. Remove one first.`;
    if (state.highlights.some((rule) => rule.query === query)) return 'This search is already highlighted.';
    if (query.length > HIGHLIGHT_QUERY_MAX) return `A highlight can be at most ${HIGHLIGHT_QUERY_MAX} characters.`;
    return queryError(query);
  }
  function add(input: string): string | undefined {
    const error = problem(input);
    if (error) return error;
    const color =
      HIGHLIGHT_COLORS.find((color) => !state.highlights.some((rule) => rule.color === color)) ??
      HIGHLIGHT_COLORS[state.highlights.length % HIGHLIGHT_COLORS.length];
    state.highlights.push({ query: input.trim(), color });
    render();
    changed();
    added();
    return undefined;
  }
  function render() {
    const { highlights } = state;
    elements.highlightList.replaceChildren(
      ...highlights.map((rule, index) => {
        const row = create('div', 'highlight-row');
        const swatch = create('button', 'hl-swatch');
        swatch.dataset.hl = rule.color;
        swatch.dataset.index = String(index);
        swatch.title = swatch.ariaLabel = `Color: ${rule.color}. Click for the next color.`;
        const text = create('span', 'highlight-query', rule.query);
        text.title = rule.query;
        const remove = create('button', 'highlight-remove', '×');
        remove.dataset.index = String(index);
        remove.title = remove.ariaLabel = `Remove highlight ${rule.query}`;
        row.append(swatch, text, remove);
        return row;
      }),
    );
    const full = highlights.length >= HIGHLIGHTS_MAX;
    elements.highlightAddSearch.disabled = Boolean(problem(search()));
    elements.highlightAdd.disabled = full;
    elements.highlightInput.disabled = full;
    elements.highlightMessage.textContent = full ? problem('x')! : '';
  }
  function addTyped() {
    const error = add(elements.highlightInput.value);
    if (error) elements.highlightMessage.textContent = error;
    else elements.highlightInput.value = '';
  }
  scope.click(elements.highlightsButton, render);
  scope.click(elements.highlightAddSearch, () => add(search()));
  scope.click(elements.highlightAdd, addTyped);
  scope.listen(elements.highlightInput, 'keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    addTyped();
  });
  scope.listen(elements.highlightInput, 'input', () => {
    elements.highlightMessage.textContent = '';
  });
  scope.click(elements.highlightList, (event) => {
    // The row clicked is replaced below; the popover would take it for a click outside itself.
    event.stopPropagation();
    const target = event.target as HTMLElement;
    const swatch = target.closest<HTMLElement>('.hl-swatch');
    const remove = target.closest<HTMLElement>('.highlight-remove');
    const rule = state.highlights[Number((swatch ?? remove)?.dataset.index)];
    if (!rule) return;
    if (swatch) {
      rule.color = HIGHLIGHT_COLORS[(HIGHLIGHT_COLORS.indexOf(rule.color) + 1) % HIGHLIGHT_COLORS.length];
      render();
      recolored();
    } else {
      state.highlights.splice(state.highlights.indexOf(rule), 1);
      render();
      changed();
    }
  });
  render();
  return { add, problem, render };
}
