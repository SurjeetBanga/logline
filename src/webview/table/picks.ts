import { create } from '../dom';
import type { EventScope } from '../event-scope';
import type { ViewerState } from '../state';
import type { WebviewApi } from '../types';

interface PickTable {
  neighbor(offset: number, from?: number): { id: number } | undefined;
  span(from: number, to: number): number[];
}

/**
 * Rows picked together: Cmd or Ctrl click adds or removes a row, Shift click picks every row from the last one, and
 * Shift with the arrow keys extends the pick. Picking closes the row open in the inspector. A bar floats over the
 * table to send the rows to an agent, copy them, or clear them, as Escape does. A plain click clears the pick and
 * opens the row as before.
 */
export function createPicks(
  logs: HTMLElement,
  view: HTMLElement,
  state: ViewerState,
  api: WebviewApi,
  scope: EventScope,
  table: PickTable,
  /** Rows were picked: the row open in the inspector closes. */
  onPick: () => void,
) {
  const picked = state.picked;
  let anchor: number | undefined;
  // On macOS a Ctrl click is a right click: it opens the context menu and the row gets no click.
  let ctrlDown: HTMLElement | undefined;
  let ctrlPicked = false;
  const bar = create('div', 'pick-bar');
  bar.role = 'toolbar';
  bar.ariaLabel = 'Picked rows';
  bar.hidden = true;
  const count = create('span', 'pick-count');
  const send = create('button', 'share-toggle primary', '✦ Send to agent');
  send.title = "Share these rows' runs and hand their event ids to an agent";
  const copy = create('button', 'share-toggle', 'Copy');
  copy.title = 'Copy these rows as JSON Lines, redacted';
  const clear = create('button', 'pick-clear', '×');
  clear.title = clear.ariaLabel = 'Clear the picked rows (Escape)';
  bar.append(count, send, copy, clear);
  view.append(bar);
  const ids = () => [...picked].sort((a, b) => a - b);
  scope.click(send, () => api.postMessage({ type: 'sendEvents', ids: ids() }));
  scope.click(copy, () => api.postMessage({ type: 'copyEvents', ids: ids() }));
  scope.click(clear, () => reset());
  scope.listen(bar, 'keydown', (event) => {
    if (event.key === 'Escape') reset();
  });
  // Shift click would also select the text between the rows.
  scope.listen(logs, 'mousedown', (event) => {
    const row = (event.target as HTMLElement).closest?.<HTMLElement>('tr.event-row') ?? undefined;
    ctrlDown = event.button === 0 && event.ctrlKey && !event.metaKey && !event.shiftKey ? row : undefined;
    ctrlPicked = false;
    if (event.shiftKey && row) event.preventDefault();
  });
  // Captured, so the row's context menu does not open instead.
  scope.listen(
    logs,
    'contextmenu',
    (event) => {
      const row = ctrlDown;
      ctrlDown = undefined;
      if (!row || !event.ctrlKey) return;
      event.preventDefault();
      event.stopPropagation();
      toggle(Number(row.dataset.id));
      ctrlPicked = true;
    },
    { capture: true },
  );

  /** Cmd or Ctrl click: adds the row, or takes it out again. */
  function toggle(id: number): void {
    start(id);
    if (!picked.delete(id)) picked.add(id);
    anchor = id;
    if (picked.size) pickChanged();
    else changed();
  }

  /** The pick grew or changed: the open row closes, and the rows show it. */
  function pickChanged(): void {
    onPick();
    changed();
  }

  /** Mark the rows shown as picked or not, and show the bar while any is. */
  function changed(): void {
    for (const row of logs.querySelectorAll<HTMLElement>('.event-row'))
      row.classList.toggle('picked', picked.has(Number(row.dataset.id)));
    bar.hidden = picked.size === 0;
    count.textContent = `${picked.size} selected`;
  }

  function reset(): void {
    if (!picked.size) return;
    picked.clear();
    anchor = undefined;
    changed();
  }

  /** The row an extended pick starts from: the last one picked, else the row open in the inspector. */
  function start(id: number): number {
    if (!picked.size && state.selected !== undefined && state.selected !== id) picked.add(state.selected);
    return anchor ?? state.selected ?? id;
  }

  return {
    /** A click on a row: true when it picked rows, which then do not open. */
    click(event: MouseEvent, row: HTMLElement): boolean {
      const id = Number(row.dataset.id);
      if (!event.shiftKey && !event.metaKey && !event.ctrlKey) {
        reset();
        return false;
      }
      // Its context menu event already picked it.
      if (ctrlPicked) {
        ctrlPicked = false;
        return true;
      }
      if (event.shiftKey) {
        anchor = start(id);
        for (const each of table.span(anchor, id)) picked.add(each);
        pickChanged();
      } else toggle(id);
      return true;
    },
    /** A key on a row: Shift with an arrow extends the pick, Escape clears it. True when it was handled. */
    key(event: KeyboardEvent): boolean {
      if (event.key === 'Escape' && picked.size) {
        reset();
        return true;
      }
      if (!event.shiftKey || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return false;
      const row = (event.target as HTMLElement).closest?.<HTMLElement>('tr.event-row');
      if (!row) return false;
      const id = Number(row.dataset.id);
      const next = table.neighbor(event.key === 'ArrowDown' ? 1 : -1, id);
      event.preventDefault();
      if (!next) return true;
      anchor ??= start(id);
      picked.add(id).add(next.id);
      pickChanged();
      logs.querySelector<HTMLElement>(`tr.event-row[data-id="${next.id}"] .message-button`)?.focus();
      return true;
    },
    /** Rows were drawn again: mark the picked ones. */
    changed,
  };
}
