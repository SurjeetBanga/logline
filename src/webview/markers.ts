import type { Marker } from '../core/markers';
import { addFilterTerm } from './search/cell-filter';
import type { Elements } from './dom';
import type { EventScope } from './event-scope';
import type { WebviewApi } from './types';

/**
 * Markers in the Logs table: dividers the host keeps, which Add marker and the `m` key ask for. Right-clicking one
 * offers removing it, or narrowing the search to the logs after it.
 */
export function createMarkers(
  elements: Elements,
  scope: EventScope,
  api: WebviewApi,
  /** Draws the markers between rows. */
  draw: (markers: Marker[]) => void,
  /** The search applied now, and applying another. */
  search: { query(): string; apply(query: string): void },
) {
  let markers: Marker[] = [];
  const menu = elements.markerMenu;
  let open: Marker | undefined;
  const add = () => {
    api.postMessage({ type: 'addMarker' });
    api.postMessage({ type: 'panelAction', action: 'marker_add' });
  };
  function close(restore = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    if (restore)
      elements.logs.querySelector<HTMLElement>(`[data-marker="${open?.id}"]`)?.focus({ preventScroll: true });
    open = undefined;
  }
  function show(row: HTMLElement, x: number, y: number) {
    open = markers.find((marker) => String(marker.id) === row.dataset.marker);
    if (!open) return;
    menu.hidden = false;
    menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8))}px`;
    elements.markerRemove.focus({ preventScroll: true });
  }
  scope.click(elements.addMarker, add);
  // `m` adds one while focus is in the table, which has no text field of its own.
  scope.listen(elements.logs, 'keydown', (event) => {
    const target = event.target as HTMLElement;
    const row = target.closest<HTMLElement>('tr.marker-row');
    if (row && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
      const bounds = row.getBoundingClientRect();
      event.preventDefault();
      show(row, bounds.left + 16, bounds.bottom);
    } else if (row && event.key === 'Delete') api.postMessage({ type: 'removeMarker', id: Number(row.dataset.marker) });
    else if (event.key === 'm' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      add();
    }
  });
  scope.listen(elements.logs, 'contextmenu', (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('tr.marker-row');
    if (!row) return;
    event.preventDefault();
    show(row, event.clientX, event.clientY);
  });
  scope.click(elements.markerRemove, () => {
    const marker = open;
    close();
    if (marker) api.postMessage({ type: 'removeMarker', id: marker.id });
  });
  scope.click(elements.markerAfter, () => {
    const marker = open;
    close();
    if (!marker) return;
    const choice = addFilterTerm(search.query(), `timestamp:[${new Date(marker.at).toISOString()} TO *]`);
    if (choice.query === undefined) return;
    search.apply(choice.query);
    api.postMessage({ type: 'panelAction', action: 'marker_logs_after' });
  });
  scope.listen(menu, 'keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      (document.activeElement === elements.markerRemove ? elements.markerAfter : elements.markerRemove).focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === 'Tab') close(true);
  });
  scope.click(document, (event) => {
    if (!menu.contains(event.target as Node)) close();
  });
  scope.listen(document, 'scroll', () => close(), { capture: true });
  menu.hidden = true;
  return {
    /** The markers a snapshot carries; none when it has none. */
    receive(next: Marker[] = []) {
      markers = next;
      if (open && !markers.some((marker) => marker.id === open!.id)) close();
      draw(markers);
    },
  };
}
