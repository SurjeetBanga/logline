import type { Elements } from '../dom';
import type { EventScope } from '../event-scope';
import type { Popover } from '../popovers';
import type { ViewerState } from '../state';
import type { WebviewApi } from '../types';

/**
 * What can be done with the current filter: copy or export its results, save it, and break on it.
 */
export function createFilterActions(
  elements: Elements,
  state: ViewerState,
  api: WebviewApi,
  scope: EventScope,
  popovers: Popover[],
  search: { query(): string },
  /** Whether a filter, level, source, or run narrows the logs. */
  hasActiveFilter: () => boolean,
) {
  scope.click(elements.copyResults, () => {
    if (!hasActiveFilter()) return;
    api.postMessage({
      type: 'copyFiltered',
      query: search.query(),
      levels: state.currentLevels(),
      serverId: state.selectedServer || undefined,
      sessionId: state.selectedSession || undefined,
    });
  });

  scope.click(elements.saveSearch, () => {
    for (const popover of popovers) popover.close();
    elements.saveSearchName.value = search.query() || '';
    elements.saveSearchDialog.showModal();
    elements.saveSearchName.select?.();
  });

  scope.click(elements.saveSearchCancel, () => elements.saveSearchDialog.close());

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

  function exportRequest(type: 'export' | 'exportForAI') {
    api.postMessage({
      type,
      query: search.query(),
      levels: state.currentLevels(),
      serverId: state.selectedServer || undefined,
      sessionId: state.selectedSession || undefined,
    });
  }

  scope.click(elements.export, () => exportRequest('export'));

  scope.click(elements.breakOnLogs, () =>
    api.postMessage({ type: 'breakOnQuery', query: search.query(), levels: state.currentLevels() }),
  );
}
