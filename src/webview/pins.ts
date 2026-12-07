import type { LogEvent } from '../core/types';
import type { Elements } from './dom';
import { create } from './dom';
import type { EventScope } from './event-scope';
import type { ViewerState } from './state';

/** The most rows that can be pinned. */
export const PINS_MAX = 50;
const MESSAGE_MAX = 200;

/** A row kept at the top of the table: enough to list it, and its id to open it. */
export interface Pin {
  id: number;
  time?: number;
  level: string;
  message: string;
  server?: string;
}

/** The pins of saved state; anything that is not a pin is dropped. */
export function parsePins(value: unknown): Pin[] {
  const pins: Pin[] = [];
  if (Array.isArray(value))
    for (const item of value) {
      const { id, time, level, message, server } = (item ?? {}) as Partial<Pin>;
      if (
        pins.length < PINS_MAX &&
        Number.isSafeInteger(id) &&
        typeof level === 'string' &&
        typeof message === 'string' &&
        !pins.some((pin) => pin.id === id)
      )
        pins.push({
          id: id!,
          ...(typeof time === 'number' && Number.isFinite(time) ? { time } : {}),
          level: level.slice(0, 20),
          message: message.slice(0, MESSAGE_MAX),
          ...(typeof server === 'string' && server ? { server } : {}),
        });
    }
  return pins;
}

/**
 * Pinned rows: a strip above the table that lists them whatever the filter or page, collapsed by its heading, with
 * each entry opening its event and a button to unpin it.
 */
export function createPins(
  elements: Elements,
  state: ViewerState,
  scope: EventScope,
  /** Shows an event in the inspector. */
  open: (id: number) => void,
  /** An event of the table, by id. */
  eventOf: (id: number) => LogEvent | undefined,
  /** The time of a pin, as the table shows times. */
  formatTime: (ms: number) => string,
  /** The strip changed and the state is kept; `marks` when rows redraw their pin marks too. */
  changed: (marks: boolean) => void,
  /** A row was pinned, for usage counts. */
  pinnedOne: () => void,
) {
  const pinned = (id: number) => state.pins.some((pin) => pin.id === id);
  function render() {
    const { pins, pinsCollapsed } = state;
    elements.pinStrip.hidden = !pins.length;
    elements.pinToggle.textContent = `Pinned (${pins.length})`;
    elements.pinToggle.ariaExpanded = String(!pinsCollapsed);
    elements.pinList.hidden = pinsCollapsed;
    elements.pinList.replaceChildren(
      ...pins.map((pin) => {
        const item = create('li', 'pin-entry');
        const show = create('button', 'pin-open');
        show.dataset.id = String(pin.id);
        const text = [pin.time === undefined ? '' : formatTime(pin.time), pin.level, pin.message]
          .filter(Boolean)
          .join(' · ');
        show.textContent = text;
        show.title = text;
        const remove = create('button', 'pin-remove', '×');
        remove.dataset.id = String(pin.id);
        remove.title = remove.ariaLabel = `Unpin: ${pin.message}`;
        item.append(show, remove);
        return item;
      }),
    );
  }
  /** Pins an event, or unpins it when it is pinned; false when the strip is full. */
  function toggle(event: LogEvent | undefined, id = event?.id): boolean {
    if (id === undefined) return true;
    if (pinned(id)) state.pins = state.pins.filter((pin) => pin.id !== id);
    else if (!event || state.pins.length >= PINS_MAX) return false;
    else {
      state.pins.push({
        id,
        ...(event.timestampMs === undefined ? {} : { time: event.timestampMs }),
        level: event.level,
        message: (event.message ?? '').slice(0, MESSAGE_MAX),
        ...(event.serverId ? { server: event.serverId } : {}),
      });
      pinnedOne();
    }
    render();
    changed(true);
    return true;
  }
  /** Drops pins, all of them or one, such as an event that is gone. */
  function drop(id?: number) {
    const left = id === undefined ? [] : state.pins.filter((pin) => pin.id !== id);
    if (left.length === state.pins.length) return;
    state.pins = left;
    render();
    changed(true);
  }
  // `p` on a row pins it, or unpins it.
  scope.listen(elements.logs, 'keydown', (event) => {
    if (event.key !== 'p' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const row = (event.target as HTMLElement).closest?.<HTMLElement>('tr.event-row');
    if (!row) return;
    const id = Number(row.dataset.id);
    toggle(eventOf(id), id);
  });
  scope.click(elements.pinToggle, () => {
    state.pinsCollapsed = !state.pinsCollapsed;
    render();
    changed(false);
  });
  scope.click(elements.pinList, (event) => {
    const target = event.target as HTMLElement;
    const remove = target.closest<HTMLElement>('.pin-remove');
    const show = target.closest<HTMLElement>('.pin-open');
    if (remove) drop(Number(remove.dataset.id));
    else if (show) open(Number(show.dataset.id));
  });
  render();
  return { pinned, toggle, drop, render };
}
