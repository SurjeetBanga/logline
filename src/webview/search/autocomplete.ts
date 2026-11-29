import type { Elements } from '../dom';
import type { EventScope } from '../event-scope';
import type { ViewerState } from '../state';
import type { WebviewApi } from '../types';

/** Suggestions for what is typed in the search box, asked of the host once typing pauses. */
export function createAutocomplete(
  elements: Elements,
  state: ViewerState,
  api: WebviewApi,
  scope: EventScope,
  search: { draft(): string; clearAutocomplete(): void },
  typed: () => void,
) {
  let searchDebounce: ReturnType<typeof setTimeout> | undefined;
  let autocompleteDebounce: ReturnType<typeof setTimeout> | undefined;

  scope.listen(elements.search, 'input', () => {
    search.clearAutocomplete();
    typed();
    clearTimeout(searchDebounce);
    // Filtering is committed by the editor's Enter handler. Retain a short
    // draft timer for compatibility with hosts that expect input activity to
    // be coalesced alongside autocomplete requests.
    searchDebounce = setTimeout(() => {
      searchDebounce = undefined;
    }, 150);
    request();
  });

  // A request still waiting when the box is left would only bring suggestions for a box no longer in use.
  scope.listen(elements.search, 'blur', () => clearTimeout(autocompleteDebounce));

  /** Ask the host for suggestions for what is typed in the search box, once typing pauses. */
  function request(): void {
    clearTimeout(autocompleteDebounce);
    if (!search.draft().trim()) {
      search.clearAutocomplete();
      return;
    }
    autocompleteDebounce = setTimeout(() => {
      api.postMessage({ type: 'autocomplete', input: search.draft(), serverId: state.selectedServer || undefined });
    }, 150);
  }

  /** Drops the suggestions waiting to be asked for, such as when the search is replaced. */
  function cancel(): void {
    clearTimeout(searchDebounce);
    clearTimeout(autocompleteDebounce);
  }

  // A tuple, not an object: the minified panel script keeps property names, and the viewer names these.
  return [request, cancel] as const;
}
