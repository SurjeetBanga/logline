import { hasChangedScope, withChangedScope } from '../../core/query/changed-query';
import type { Elements } from '../dom';
import type { EventScope } from '../event-scope';
import type { Popover } from '../popovers';
import type { ViewerState } from '../state';
import type { WebviewApi } from '../types';

/**
 * What can be done with the current filter: copy or export its results, save it, break on it, and
 * narrow it to code changed since the last commit.
 */
export function createFilterActions(
  elements: Elements,
  state: ViewerState,
  api: WebviewApi,
  scope: EventScope,
  numberFormat: Intl.NumberFormat,
  popovers: Popover[],
  search: { query(): string; setQuery(query: string, notify?: boolean): void },
  /** Whether a filter, level, source, or run narrows the logs. */
  hasActiveFilter: () => boolean,
) {
  // Files changed since the last commit; undefined outside a git repository.
  let changedFiles: number | undefined;

  // Shown in a git repository, and whenever the filter already uses it so it can be turned off.
  function updateChangesControl() {
    const on = hasChangedScope(search.query());
    const button = elements.changedOnly;
    button.hidden = changedFiles === undefined && !on;
    button.setAttribute('aria-pressed', String(on));
    const tooLong = !on && withChangedScope(search.query(), true).length > 256;
    button.disabled = tooLong;
    button.title = tooLong
      ? 'The filter is too long to add changed:true. Remove a filter first.'
      : changedFiles === undefined
        ? 'Not in a git repository, so no code counts as changed. Click to remove the filter.'
        : `${on ? 'Showing' : 'Show'} only logs from code changed since the last commit (${numberFormat.format(changedFiles)} ${changedFiles === 1 ? 'file' : 'files'}): the statement that logged them, or a stack frame in their exception, is on a changed line`;
  }

  scope.listen(elements.copyResults, 'click', () => {
    if (!hasActiveFilter()) return;
    api.postMessage({
      type: 'copyFiltered',
      query: search.query(),
      levels: state.currentLevels(),
      serverId: state.selectedServer || undefined,
      sessionId: state.selectedSession || undefined,
    });
  });

  scope.listen(elements.saveSearch, 'click', () => {
    for (const popover of popovers) popover.close();
    elements.saveSearchName.value = search.query() || '';
    elements.saveSearchDialog.showModal();
    elements.saveSearchName.select?.();
  });

  scope.listen(elements.saveSearchCancel, 'click', () => elements.saveSearchDialog.close());

  scope.listen(elements.saveSearchForm, 'submit', (event) => {
    event.preventDefault();
    const name = elements.saveSearchName.value;
    elements.saveSearchDialog.close();
    api.postMessage({
      type: 'saveSearch',
      name,
      query: search.query(),
      levels: state.currentLevels(),
      serverId: state.selectedServer || undefined,
    });
  });

  scope.listen(elements.changedOnly, 'click', () => {
    search.setQuery(withChangedScope(search.query(), !hasChangedScope(search.query())), true);
  });

  function exportRequest(type: 'export' | 'exportForAI') {
    api.postMessage({
      type,
      query: search.query(),
      levels: state.currentLevels(),
      serverId: state.selectedServer || undefined,
      sessionId: state.selectedSession || undefined,
    });
  }

  scope.listen(elements.export, 'click', () => exportRequest('export'));

  scope.listen(elements.breakOnLogs, 'click', () =>
    api.postMessage({ type: 'breakOnQuery', query: search.query(), levels: state.currentLevels() }),
  );

  /** How many files changed since the last commit, from a snapshot; undefined outside a git repository. */
  function changesReceived(files: number | undefined): void {
    changedFiles = files;
    updateChangesControl();
  }
  // A tuple, not an object: the minified panel script keeps property names, and the viewer names these.
  return [updateChangesControl, changesReceived] as const;
}
