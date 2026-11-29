import type { HostMessage } from '../../protocol/messages';
import { completeQuery } from '../../core/query/query-completion';
import { queryError } from '../../core/query/query-validation';
import { queryTokens } from '../../core/query/query-tokens';
import type { SavedSearch } from '../../storage/saved-searches';
import type { Elements } from '../dom';
import { emptyMessage, setLabel } from '../dom';
import { EventScope } from '../event-scope';
import type { Popover } from '../popovers';
import type { ViewerState } from '../state';
import { LEVELS } from '../state';
import { createSuggestionList } from '../suggestion-list';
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
  },
  scope: EventScope,
) {
  const { filterChanged, updateScopeSelection = () => {}, suggest = () => {} } = actions;
  // Picking a value, such as `appname:"prod"`, applies it as Enter would; a field name such as `appname:` stays to
  // be finished, with suggestions for its values.
  const suggestions = createSuggestionList(elements.search, elements.fieldSuggestions, scope, {
    anchor: elements.searchEditor,
    pick: (item) => {
      elements.search.value = item.value;
      setError();
      if (item.value.trimEnd().endsWith(':')) suggest();
      else applyDraft();
    },
  });
  const MAX_QUERY_LENGTH = 256;
  let appliedQuery = queryTokens(elements.search.value.trim())
    .map((value) => (value.toLowerCase() === 'or' ? 'OR' : value))
    .join(' ')
    .slice(0, MAX_QUERY_LENGTH);
  let editingIndex: number | undefined;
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

  function validDraft(input: string, canStartWithOr = Boolean(appliedQuery)): { values: string[]; error?: string } {
    const value = input.trim();
    if (!value) return { values: [] };
    let escaped = false;
    let quoted = false;
    let brackets = 0;
    for (const character of value) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (character === '\\') {
        escaped = true;
        continue;
      }
      if (character === '"') quoted = !quoted;
      else if (!quoted && character === '[') brackets++;
      else if (!quoted && character === ']') brackets--;
      if (brackets < 0) return { values: [], error: 'Close the filter range before applying it.' };
    }
    if (quoted) return { values: [], error: 'Close the quoted filter before applying it.' };
    if (brackets !== 0) return { values: [], error: 'Close the filter range before applying it.' };
    const values = tokens(value);
    if (!values.length) return { values: [], error: 'Enter a filter term.' };
    if (
      (values[0] === 'OR' && !canStartWithOr) ||
      values.at(-1) === 'OR' ||
      values.some((item, index) => item === 'OR' && values[index - 1] === 'OR')
    )
      return { values: [], error: 'OR must have a filter on both sides.' };
    return { values };
  }

  function setError(error?: string) {
    elements.searchError.textContent = error ?? '';
    elements.searchError.hidden = !error;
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

  function renderChips() {
    const values = tokens(appliedQuery);
    let editingInput: HTMLInputElement | undefined;
    elements.searchChips.replaceChildren(
      ...values.map((value, index) => {
        if (value === 'OR') {
          const separator = document.createElement('span');
          separator.className = 'search-or';
          separator.textContent = 'OR';
          separator.setAttribute('aria-hidden', 'true');
          return separator;
        }
        const chip = document.createElement('span');
        chip.className = `filter-chip${value.startsWith('-') ? ' exclude' : ''}${editingIndex === index ? ' editing' : ''}`;
        chip.title = value;
        if (editingIndex === index) {
          const input = document.createElement('input');
          input.type = 'text';
          input.className = 'filter-chip-input';
          input.value = value;
          input.maxLength = MAX_QUERY_LENGTH;
          input.title = `Edit filter: ${value}`;
          input.setAttribute('aria-label', `Edit filter: ${value}`);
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
          const label = document.createElement('button');
          label.type = 'button';
          label.className = 'filter-chip-label';
          label.textContent = value;
          label.title = `Edit filter: ${value}`;
          label.setAttribute('aria-label', `Edit filter: ${value}`);
          scope.listen(label, 'click', (event) => {
            event.stopPropagation();
            beginEdit(index);
          });
          chip.append(label);
        }
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'filter-chip-remove';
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
        remove.title = `Remove filter: ${value}`;
        remove.setAttribute('aria-label', `Remove filter: ${value}`);
        scope.listen(remove, 'click', (event) => {
          event.stopPropagation();
          removeAt(index);
        });
        chip.append(remove);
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
    if (editingInput) {
      editingInput.focus();
      editingInput.select?.();
    }
  }

  function query() {
    return appliedQuery;
  }

  /** Replace the applied filter; with `keepDraft`, what is typed but not yet entered stays in the box. */
  function setQuery(value: string, notify = false, keepDraft = false) {
    const normalized = tokens(value).join(' ').slice(0, MAX_QUERY_LENGTH);
    const regexError = queryError(normalized);
    if (regexError) {
      setError(regexError);
      return false;
    }
    appliedQuery = normalized;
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
    const values = cleanQuery(tokens(appliedQuery).filter((_, itemIndex) => itemIndex !== index));
    setQuery(values.join(' '), true);
    elements.search.focus();
  }

  function applyValue(value: string, replacingIndex?: number) {
    const result = validDraft(value, replacingIndex === undefined && Boolean(appliedQuery));
    if (result.error) {
      setError(result.error);
      return false;
    }
    if (!result.values.length) return false;
    const current = tokens(appliedQuery);
    const next =
      replacingIndex === undefined
        ? [...current, ...result.values]
        : [...current.slice(0, replacingIndex), ...result.values, ...current.slice(replacingIndex + 1)];
    const normalized = cleanQuery(next).join(' ');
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
    const actions = document.createElement('div');
    actions.className = 'level-actions';
    for (const [label, value] of [
      ['All', true],
      ['None', false],
    ] as const) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      scope.listen(button, 'click', (event) => {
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
      const label = document.createElement('label');
      const input = document.createElement('input');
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

  let savedSearchSignature: string | undefined;

  function renderSearchState(searches: { saved: SavedSearch[] }) {
    const signature = JSON.stringify(searches.saved ?? []);
    if (signature === savedSearchSignature) return;
    savedSearchSignature = signature;
    const makeButton = (item: SavedSearch, label: string, removable = false) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'search-item';
      button.textContent = label;
      button.title = item.query || item.serverId || '';
      scope.listen(button, 'click', () => {
        // A saved query that no longer validates is reported by setQuery.
        // Leave every other filter as is rather than restoring half a search.
        if (!setQuery(item.query || '')) return;
        state.selectedServer = item.serverId || '';
        // Saved searches do not encode a run scope. Do not silently retain a
        // previously selected run while restoring one.
        state.selectedSession = '';
        state.checkedLevels = new Set(Array.isArray(item.levels) ? item.levels : LEVELS);
        updateScopeSelection();
        buildLevelMenu();
        updateLevelButtonLabel();
        for (const popover of popovers) popover.close();
        elements.search.focus();
        state.before = undefined;
        filterChanged();
      });
      if (!removable) return button;
      const row = document.createElement('div');
      row.className = 'search-item-row';
      row.append(button);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'search-remove';
      remove.textContent = '×';
      remove.title = 'Delete saved search';
      remove.setAttribute('aria-label', `Delete saved search: ${item.name}`);
      scope.listen(remove, 'click', (event) => {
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
    suggestions.show(completeQuery(data.input, data.fields, data.values).map((value) => ({ value })));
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
  scope.listen(elements.searchClear, 'click', (event) => {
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
    appendQuery: (value: string) => setQuery(`${appliedQuery} ${value}`, true),
    clear,
  };
}
