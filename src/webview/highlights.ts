import { HIGHLIGHT_QUERY_MAX, HIGHLIGHTS_MAX } from '../core/highlight-limits';
import type { HighlightSpec } from '../core/highlights';
import { queryError } from '../core/query/query-validation';
import { filterText } from '../core/query/stage';
import type { Elements } from './dom';
import { create } from './dom';
import type { EventScope } from './event-scope';
import type { ViewerState } from './state';

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;

/** The colors a highlight rule can take; each is the editor's chart color of the same name. */
export const HIGHLIGHT_COLORS = ['yellow', 'blue', 'green', 'purple', 'red', 'orange'] as const;
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number];
/** Rows matching `query`, as the search box matches, are shown in `color`. */
export interface SearchRule {
  kind?: 'search';
  query: string;
  color: HighlightColor;
}
/** Rows whose `field` is exactly `value` are shown in `color`: one value followed through the logs. */
export interface ValueRule {
  kind: 'value';
  field: string;
  value: string;
  color: HighlightColor;
}
export type HighlightRule = SearchRule | ValueRule;

/** What the host matches rows against. */
export function ruleSpec(rule: HighlightRule): HighlightSpec {
  return rule.kind === 'value' ? { field: rule.field, value: rule.value } : rule.query;
}
/** How the rule reads in the Highlights list. */
export function ruleLabel(rule: HighlightRule): string {
  return rule.kind === 'value' ? `${rule.field} = ${rule.value}` : rule.query;
}

/** The rules of saved state; anything that is not a rule is dropped. */
export function parseHighlights(value: unknown): HighlightRule[] {
  const rules: HighlightRule[] = [];
  if (Array.isArray(value))
    for (const item of value) {
      const { query, color, field, value, kind } = (item ?? {}) as Partial<Record<string, unknown>> as {
        query?: string;
        color?: string;
        field?: string;
        value?: string;
        kind?: string;
      };
      if (rules.length >= HIGHLIGHTS_MAX || !HIGHLIGHT_COLORS.includes(color as HighlightColor)) continue;
      if (kind === 'value') {
        if (
          typeof field === 'string' &&
          field &&
          typeof value === 'string' &&
          value &&
          value.length <= HIGHLIGHT_QUERY_MAX
        )
          rules.push({ kind: 'value', field, value, color: color as HighlightColor });
      } else if (typeof query === 'string' && query.trim() && query.length <= HIGHLIGHT_QUERY_MAX)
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
  /** The search applied now; the search box's marker clears it, or says why it cannot highlight it. */
  search: { query(): string; clear(): void; showError(message: string): void },
  /** A rule was added or removed, so rows are asked for again. */
  changed: () => void,
  /** A rule's color changed; rows are drawn again. */
  recolored: () => void,
  /** A rule was added, for usage counts: a search, or a cell's value. */
  added: (byValue: boolean) => void,
) {
  /** Why a query cannot become a rule, or undefined when it can. */
  function problem(input: string): string | undefined {
    const query = input.trim();
    if (!query) return 'Type a search to highlight.';
    if (state.highlights.length >= HIGHLIGHTS_MAX) return `At most ${HIGHLIGHTS_MAX} highlights. Remove one first.`;
    if (state.highlights.some((rule) => 'query' in rule && rule.query === query))
      return 'This search is already highlighted.';
    if (query.length > HIGHLIGHT_QUERY_MAX) return `A highlight can be at most ${HIGHLIGHT_QUERY_MAX} characters.`;
    return queryError(query);
  }
  /** Why a field's value cannot become a rule, or undefined when it can. */
  function valueProblem(field: string, value: string | number | boolean | undefined): string | undefined {
    if (value === undefined || String(value) === '') return 'This cell has no value to color by.';
    if (String(value).length > HIGHLIGHT_QUERY_MAX) return `A value can be at most ${HIGHLIGHT_QUERY_MAX} characters.`;
    if (state.highlights.length >= HIGHLIGHTS_MAX) return `At most ${HIGHLIGHTS_MAX} highlights. Remove one first.`;
    if (state.highlights.some((rule) => rule.kind === 'value' && rule.field === field && rule.value === String(value)))
      return 'Rows with this value are already colored.';
    return undefined;
  }
  function push(rule: DistributiveOmit<HighlightRule, 'color'>) {
    const color =
      HIGHLIGHT_COLORS.find((color) => !state.highlights.some((rule) => rule.color === color)) ??
      HIGHLIGHT_COLORS[state.highlights.length % HIGHLIGHT_COLORS.length];
    state.highlights.push({ ...rule, color } as HighlightRule);
    render();
    changed();
    added(rule.kind === 'value');
  }
  function add(input: string): string | undefined {
    const error = problem(input);
    if (error) return error;
    push({ query: input.trim() });
    return undefined;
  }
  function addValue(field: string, value: string | number | boolean | undefined): string | undefined {
    const error = valueProblem(field, value);
    if (error) return error;
    push({ kind: 'value', field, value: String(value) });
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
        const label = ruleLabel(rule);
        const text = create('span', 'highlight-query', label);
        text.title = label;
        const remove = create('button', 'highlight-remove', '×');
        remove.dataset.index = String(index);
        remove.title = remove.ariaLabel = `Remove highlight ${label}`;
        row.append(swatch, text, remove);
        return row;
      }),
    );
    const full = highlights.length >= HIGHLIGHTS_MAX;
    elements.highlightAddSearch.disabled = Boolean(problem(filterText(search.query())));
    elements.highlightAdd.disabled = full;
    elements.highlightInput.disabled = full;
    elements.highlightMessage.textContent = full ? problem('x')! : '';
    // The search box's marker, and a dot on View in the first rule's color while any rows are highlighted.
    elements.searchHighlight.title = full
      ? `At most ${HIGHLIGHTS_MAX} highlights. Remove one in View first.`
      : 'Highlight the rows this search matches instead of filtering to them';
    elements.viewHighlightDot.hidden = !highlights.length;
    if (highlights.length) elements.viewHighlightDot.dataset.hl = highlights[0].color;
    elements.viewButton.title = highlights.length
      ? `View: table columns and highlighted searches (${highlights.length} ${highlights.length === 1 ? 'highlight' : 'highlights'})`
      : 'View: table columns and highlighted searches';
  }
  function addTyped() {
    const error = add(elements.highlightInput.value);
    if (error) elements.highlightMessage.textContent = error;
    else elements.highlightInput.value = '';
  }
  scope.click(elements.viewButton, render);
  scope.click(elements.highlightAddSearch, () => add(filterText(search.query())));
  scope.click(elements.highlightAdd, addTyped);
  // The search box's marker: the applied search becomes a rule, unless it is one already, and the filter goes, so its
  // rows are colored among all the others.
  scope.click(elements.searchHighlight, () => {
    // Rows are what a rule colors, so the summary the search ends in is left out of it.
    const query = filterText(search.query()).trim();
    const error = state.highlights.some((rule) => 'query' in rule && rule.query === query) ? undefined : add(query);
    if (error) search.showError(error);
    else search.clear();
  });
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
  return { add, problem, addValue, valueProblem, render };
}
