import type { HostMessage } from '../../protocol/messages';
import { completeQuery, completionTarget } from '../../core/query/query-completion';
import { queryError, regexTerm } from '../../core/query/query-validation';
import { queryTokens } from '../../core/query/query-tokens';
import { changeFilters, filterText, isStageToken } from '../../core/query/stage';
import type { SavedSearch } from '../../storage/saved-searches';
import type { Elements } from '../dom';
import { create, emptyMessage, setLabel } from '../dom';
import { icon } from './source-rail';
import { EventScope } from '../event-scope';
import type { Popover } from '../popovers';
import type { ViewerState } from '../state';
import { LEVELS } from '../state';
import { stageSuggestions } from '../summary/suggestions';
import { createSuggestionList, type Suggestion } from '../suggestion-list';
import type { ViewerActions, WebviewApi } from '../types';

export function createSearch(
  elements: Elements,
  state: ViewerState,
  api: WebviewApi,
  popovers: Popover[],
  actions: Pick<ViewerActions, 'filterChanged'> & {
    updateScopeSelection?: () => void;
    /** Ask for suggestions for what is typed, as after a field name is picked. */
    suggest?: () => void;
    /** Whether `changed:true` can be answered, in a git repository. */
    changesAvailable?: () => boolean;
  },
  scope: EventScope,
) {
  const {
    filterChanged,
    updateScopeSelection = () => {},
    suggest = () => {},
    changesAvailable = () => false,
  } = actions;
  // Picking a value, such as `appname:"prod"`, applies it as Enter would; a field name such as `appname:` stays to
  // be finished, with suggestions for its values, as does a summary such as `| sum(`.
  const suggestions = createSuggestionList(elements.search, elements.fieldSuggestions, scope, {
    anchor: elements.searchEditor,
    pick: (item) => {
      elements.search.value = item.value;
      setError();
      if (item.unfinished || item.value.trimEnd().endsWith(':')) suggest();
      else applyDraft();
    },
  });
  const MAX_QUERY_LENGTH = 256;
  let appliedQuery = queryTokens(elements.search.value.trim())
    .map((value) => (value.toLowerCase() === 'or' ? 'OR' : value))
    .join(' ')
    .slice(0, MAX_QUERY_LENGTH);
  let editingIndex: number | undefined;
  /** The name of the applied filter, while it is the one that was named. */
  let named: { query: string; label: string } | undefined;
  // A checkbox per level (any combination, Kayak-filter style) rather than a
  // single "at least X" choice, so e.g. Info + Error but not Warn is possible.

  const LEVEL_LABELS: Record<string, string> = {
    trace: 'Trace',
    debug: 'Debug',
    info: 'Info',
    warn: 'Warn',
    error: 'Error',
    fatal: 'Fatal',
    unclassified: 'Unclassified',
  };

  function tokens(query: string) {
    return queryTokens(query.trim()).map((value) => (value.toLowerCase() === 'or' ? 'OR' : value));
  }

  /** Tokens as the filters of a search, and the summary it ends in, if any. */
  function parts(values: string[]): { filters: string[]; stage: string[] } {
    return { filters: values.filter((value) => !isStageToken(value)), stage: values.filter(isStageToken) };
  }

  function validDraft(input: string, canStartWithOr = Boolean(appliedQuery)): { values: string[]; error?: string } {
    const value = input.trim();
    if (!value) return { values: [] };
    let escaped = false;
    let quoted = false;
    let brackets = 0;
    for (const token of queryTokens(value)) {
      // The brackets of a regular expression are no range; whether it is valid is checked once it is applied.
      const ranges = !regexTerm(token);
      for (const character of token) {
        if (escaped) {
          escaped = false;
          continue;
        }
        if (character === '\\') {
          escaped = true;
          continue;
        }
        if (character === '"') quoted = !quoted;
        else if (!quoted && ranges && character === '[') brackets++;
        else if (!quoted && ranges && character === ']') brackets--;
        if (brackets < 0) return { values: [], error: 'Close the filter range before applying it.' };
      }
    }
    if (quoted) return { values: [], error: 'Close the quoted filter before applying it.' };
    if (brackets !== 0) return { values: [], error: 'Close the filter range before applying it.' };
    const values = tokens(value);
    if (!values.length) return { values: [], error: 'Enter a filter term.' };
    const { filters } = parts(values);
    if (
      (filters[0] === 'OR' && !canStartWithOr) ||
      filters.at(-1) === 'OR' ||
      filters.some((item, index) => item === 'OR' && filters[index - 1] === 'OR')
    )
      return { values: [], error: 'OR must have a filter on both sides.' };
    return { values };
  }

  function setError(error?: string, unapplied = true) {
    elements.searchError.textContent = error ?? '';
    elements.searchError.hidden = !error;
    // The summary shown is of the search applied last, not of what is typed.
    if (error && unapplied && filterText(appliedQuery) !== appliedQuery)
      elements.searchError.append(
        create('span', 'search-error-note', 'The last result stays below until the search is fixed.'),
      );
  }

  function cleanQuery(values: string[]) {
    const cleaned: string[] = [];
    values.forEach((value, index) => {
      if (value === 'OR' && (index === 0 || index === values.length - 1 || values[index - 1] === 'OR')) return;
      cleaned.push(value);
    });
    if (cleaned.at(-1) === 'OR') cleaned.pop();
    if (cleaned[0] === 'OR') cleaned.shift();
    return cleaned;
  }

  /** One chip that names the whole filter, such as an error group chosen in Needs attention. */
  function namedChip(label: string): HTMLElement {
    const chip = create('span', 'filter-chip named');
    chip.title = appliedQuery;
    const name = create('button', 'filter-chip-label', label);
    name.title = `${appliedQuery}\nChoose to edit the filter`;
    name.ariaLabel = `Filter: ${label}. Choose to edit it`;
    scope.click(name, (event) => {
      event.stopPropagation();
      named = undefined;
      renderChips();
    });
    const remove = removeButton('Remove filter: ' + label, () => setQuery('', true));
    chip.append(name, remove);
    return chip;
  }

  function removeButton(title: string, removed: () => void): HTMLElement {
    const remove = create('button', 'filter-chip-remove');
    // A drawn cross centres exactly; the × glyph sits on the text baseline and looks off-centre.
    const cross = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [key, value] of Object.entries({
      viewBox: '0 0 16 16',
      width: '10',
      height: '10',
      'aria-hidden': 'true',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.6',
      'stroke-linecap': 'round',
    }))
      cross.setAttribute(key, value);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M4 4l8 8M12 4l-8 8');
    cross.append(path);
    remove.append(cross);
    remove.title = title;
    remove.ariaLabel = title;
    scope.click(remove, (event) => {
      event.stopPropagation();
      removed();
    });
    return remove;
  }

  function renderChips() {
    const values = tokens(appliedQuery);
    let editingInput: HTMLInputElement | undefined;
    const label = named?.query === appliedQuery && appliedQuery ? named.label : undefined;
    elements.searchChips.replaceChildren(
      ...(label ? [namedChip(label)] : []),
      ...(label ? [] : values).map((value, index) => {
        if (value === 'OR') {
          const separator = create('span', 'search-or', 'OR');
          separator.ariaHidden = 'true';
          return separator;
        }
        const chip = create(
          'span',
          `filter-chip${value.startsWith('-') ? ' exclude' : isStageToken(value) ? ' summary' : ''}${editingIndex === index ? ' editing' : ''}`,
        );
        chip.title = value;
        if (editingIndex === index) {
          const input = create('input');
          input.type = 'text';
          input.className = 'filter-chip-input';
          input.value = value;
          input.maxLength = MAX_QUERY_LENGTH;
          input.title = `Edit filter: ${value}`;
          input.ariaLabel = `Edit filter: ${value}`;
          scope.listen(input, 'input', () => setError());
          scope.listen(input, 'keydown', (event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              applyValue(input.value, index);
            } else if (event.key === 'Escape') {
              event.preventDefault();
              cancelEdit();
            }
          });
          editingInput = input;
          chip.append(input);
        } else {
          const label = create('button', 'filter-chip-label', value);
          label.title = `Edit filter: ${value}`;
          label.ariaLabel = `Edit filter: ${value}`;
          scope.click(label, (event) => {
            event.stopPropagation();
            beginEdit(index);
          });
          chip.append(label);
        }
        chip.append(removeButton(`Remove filter: ${value}`, () => removeAt(index)));
        return chip;
      }),
    );
    const editorClasses = elements.searchEditor.className
      .split(' ')
      .filter(Boolean)
      .filter((value) => value !== 'has-chips');
    if (values.some((value) => value !== 'OR')) editorClasses.push('has-chips');
    elements.searchEditor.className = editorClasses.join(' ');
    elements.searchClear.hidden = values.every((value) => value === 'OR');
    // A summary on its own chooses no logs to chart or highlight.
    elements.searchChart.hidden = elements.searchHighlight.hidden = parts(values).filters.every(
      (value) => value === 'OR',
    );
    if (editingInput) {
      editingInput.focus();
      editingInput.select?.();
    }
  }

  function query() {
    return appliedQuery;
  }

  /**
   * Replace the applied filter; with `keepDraft`, what is typed but not yet entered stays in the box. With `name`, one
   * chip names the whole filter until it changes.
   */
  function setQuery(value: string, notify = false, keepDraft = false, name?: string) {
    const normalized = tokens(value).join(' ').slice(0, MAX_QUERY_LENGTH);
    const regexError = queryError(normalized);
    if (regexError) {
      setError(regexError);
      return false;
    }
    appliedQuery = normalized;
    named = name ? { query: normalized, label: name } : named?.query === normalized ? named : undefined;
    editingIndex = undefined;
    // Keep the serialized value until focus moves into the editor. This makes
    // the state inspectable to assistive tooling and lets the native input
    // remain a useful fallback while the chips are being rendered.
    if (!keepDraft) {
      elements.search.value = appliedQuery;
      setError();
      clearAutocomplete();
    }
    renderChips();
    if (notify) filterChanged();
    return true;
  }

  function beginEdit(index: number) {
    editingIndex = index;
    setError();
    renderChips();
  }

  function cancelEdit() {
    editingIndex = undefined;
    setError();
    renderChips();
    elements.search.focus();
  }

  function removeAt(index: number) {
    const { filters, stage } = parts(tokens(appliedQuery).filter((_, itemIndex) => itemIndex !== index));
    setQuery([...cleanQuery(filters), ...stage].join(' '), true);
    elements.search.focus();
  }

  function applyValue(value: string, replacingIndex?: number) {
    const current = parts(tokens(appliedQuery));
    const result = validDraft(value, replacingIndex === undefined && current.filters.length > 0);
    if (result.error) {
      setError(result.error);
      return false;
    }
    if (!result.values.length) return false;
    // New filters go before the summary the search ends in, and a new summary replaces it.
    const added = parts(result.values);
    const editsStage = replacingIndex === current.filters.length;
    const filters =
      replacingIndex === undefined || editsStage
        ? [...current.filters, ...added.filters]
        : [...current.filters.slice(0, replacingIndex), ...added.filters, ...current.filters.slice(replacingIndex + 1)];
    const stage = added.stage.length || editsStage ? added.stage : current.stage;
    const normalized = [...cleanQuery(filters), ...stage].join(' ');
    if (normalized.length > MAX_QUERY_LENGTH) {
      setError(`Filters cannot exceed ${MAX_QUERY_LENGTH} characters.`);
      return false;
    }
    if (!setQuery(normalized, true)) return false;
    elements.search.value = '';
    return true;
  }

  function applyDraft() {
    return applyValue(elements.search.value);
  }

  function clear() {
    if (!appliedQuery && !elements.search.value) return;
    setQuery('', true);
    elements.search.focus();
  }

  function updateLevelButtonLabel() {
    if (state.checkedLevels.size === LEVELS.length) setLabel(elements.levelButton, 'All levels');
    else if (state.checkedLevels.size === 0) setLabel(elements.levelButton, 'No levels');
    else if (state.checkedLevels.size === 1)
      setLabel(elements.levelButton, `${LEVEL_LABELS[[...state.checkedLevels][0]]} only`);
    else setLabel(elements.levelButton, `${state.checkedLevels.size} levels`);
  }

  function setAllLevels(value: boolean) {
    state.checkedLevels = value ? new Set(LEVELS) : new Set();
    buildLevelMenu();
    updateLevelButtonLabel();
    filterChanged();
  }

  function buildLevelMenu() {
    const actions = create('div', 'level-actions');
    for (const [label, value] of [
      ['All', true],
      ['None', false],
    ] as const) {
      const button = create('button', '', label);
      scope.click(button, (event) => {
        // buildLevelMenu() below replaces this button's DOM node, detaching it
        // before the document-level click listener runs in the bubble phase —
        // without stopping propagation here, container.contains(event.target)
        // would then see a detached node and incorrectly close the popover.
        event.stopPropagation();
        setAllLevels(value);
      });
      actions.append(button);
    }
    const labels = LEVELS.map((level) => {
      const label = create('label');
      const input = create('input');
      input.type = 'checkbox';
      input.checked = state.checkedLevels.has(level);
      scope.listen(input, 'change', () => {
        if (input.checked) state.checkedLevels.add(level);
        else state.checkedLevels.delete(level);
        updateLevelButtonLabel();
        filterChanged();
      });
      label.append(input, document.createTextNode(' ' + LEVEL_LABELS[level]));
      return label;
    });
    elements.levelMenu.replaceChildren(actions, ...labels);
  }

  // Omitting `levels` entirely (the default, everything checked) lets the
  // store skip building a filter set at all; an empty array is a distinct,
  // deliberate "nothing checked", which is a real choice, not "no filter".

  /** Check these levels; the caller asks for the rows. */
  function setLevels(levels: readonly string[] = LEVELS) {
    state.checkedLevels = new Set(levels);
    buildLevelMenu();
    updateLevelButtonLabel();
  }

  /** Restore a saved search: its query, source, and levels. */
  function applySaved(item: SavedSearch) {
    // A saved query that no longer validates is reported by setQuery.
    // Leave every other filter as is rather than restoring half a search.
    if (!setQuery(item.query || '')) return;
    state.selectedServer = item.serverId || '';
    // Saved searches do not encode a run scope. Do not silently retain a
    // previously selected run while restoring one.
    state.selectedSession = '';
    updateScopeSelection();
    setLevels(Array.isArray(item.levels) ? item.levels : LEVELS);
    for (const popover of popovers) popover.close();
    elements.search.focus();
    state.before = undefined;
    filterChanged();
  }

  let savedSearchSignature: string | undefined;

  function renderSearchState(searches: { saved: SavedSearch[] }) {
    const signature = JSON.stringify(searches.saved ?? []);
    if (signature === savedSearchSignature) return;
    savedSearchSignature = signature;
    const makeButton = (item: SavedSearch, label: string, removable = false) => {
      const button = create('button', 'search-item', label);
      button.title = item.query || item.serverId || '';
      scope.click(button, () => applySaved(item));
      if (!removable) return button;
      const row = create('div', 'search-item-row');
      row.append(button);
      const watch = create('button', item.watch ? 'search-remove search-watch on' : 'search-remove search-watch');
      watch.append(icon('watch', 13));
      watch.title = item.watch ? 'Stop watching' : 'Watch: count new logs that match';
      watch.ariaLabel = `${item.watch ? 'Stop watching' : 'Watch'} saved search: ${item.name}`;
      watch.setAttribute('aria-pressed', String(item.watch === true));
      scope.click(watch, (event) => {
        event.stopPropagation();
        api.postMessage({ type: 'watchSavedSearch', id: item.id, watch: !item.watch });
      });
      row.append(watch);
      const remove = create('button', 'search-remove', '×');
      remove.title = 'Delete saved search';
      remove.ariaLabel = `Delete saved search: ${item.name}`;
      scope.click(remove, (event) => {
        event.stopPropagation();
        api.postMessage({ type: 'deleteSavedSearch', id: item.id });
      });
      row.append(remove);
      return row;
    };
    const savedItems = (searches.saved ?? []).map((item) => makeButton(item, item.name, true));
    elements.savedSearchList?.replaceChildren(
      ...(savedItems.length ? savedItems : [emptyMessage('Save a search to reuse it here.')]),
    );
  }

  function renderAutocomplete(data: Extract<HostMessage, { type: 'autocomplete' }>) {
    // A reply that lands after the box was left would open a list nothing closes until the box is left again.
    if (document.activeElement !== elements.search) return suggestions.hide();
    const target = completionTarget(data.input);
    const items: Suggestion[] = stageSuggestions(target, completeQuery(data.input, data.fields, data.values));
    // Offered while its start is typed, in a git repository only.
    const typed = target.value.toLowerCase();
    const changed = target.prefix + 'changed:true';
    if (
      changesAvailable() &&
      !target.stage &&
      !target.negate &&
      (target.field === 'changed' ? 'true'.startsWith(typed) : typed.length > 0 && 'changed:true'.startsWith(typed)) &&
      data.input !== changed &&
      !items.some((item) => item.value === changed)
    )
      items.unshift({ value: changed, detail: 'Logs from code changed since the last commit' });
    suggestions.show(items);
  }

  function clearAutocomplete() {
    suggestions.hide();
  }

  scope.listen(elements.search, 'keydown', (event) => {
    // With a suggestion highlighted, Enter picks it rather than applying what is typed; Escape closes the list.
    if (suggestions.keydown(event)) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      applyDraft();
    } else if (event.key === 'Escape' && editingIndex !== undefined) {
      event.preventDefault();
      cancelEdit();
    } else if (event.key === 'Backspace' && !elements.search.value && editingIndex === undefined) {
      const values = tokens(appliedQuery);
      let index = values.length - 1;
      while (index >= 0 && values[index] === 'OR') index--;
      if (index >= 0) {
        event.preventDefault();
        removeAt(index);
      }
    }
  });
  scope.listen(elements.search, 'focus', () => {
    if (editingIndex === undefined && elements.search.value === appliedQuery) elements.search.value = '';
  });
  scope.listen(elements.search, 'input', () => {
    setError();
  });
  scope.click(elements.searchClear, (event) => {
    event.stopPropagation();
    clear();
  });

  renderChips();
  return {
    updateLevelButtonLabel,
    buildLevelMenu,
    renderSearchState,
    renderAutocomplete,
    clearAutocomplete,
    query,
    draft: () => elements.search.value,
    /**
     * Apply what was typed but not yet entered, as Run and Tail do before they search. False when it is not a
     * valid filter, which then says why.
     */
    applyPending(): boolean {
      const draft = elements.search.value.trim();
      if (!draft || (editingIndex === undefined && draft === appliedQuery)) return true;
      return applyDraft();
    },
    setQuery,
    setLevels,
    /** Add filters to the search, before the summary it ends in. */
    appendQuery: (value: string) =>
      setQuery(
        changeFilters(appliedQuery, (filters) => `${filters} ${value}`),
        true,
      ),
    clear,
    /** Says under the search box why something done with the search could not be. */
    showError: (message: string) => setError(message, false),
  };
}
