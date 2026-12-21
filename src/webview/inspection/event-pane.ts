import type { LogEvent } from '../../core/types';
import type { Elements } from '../dom';
import type { EventScope } from '../event-scope';
import type { createInspector, InspectorContent } from '../inspector';
import { cellFilterQuery } from '../search/cell-filter';
import type { ViewerState } from '../state';
import type { createTable } from '../table/controller';
import type { WebviewApi } from '../types';
import {
  agentCallActions,
  requestDetailActions,
  buildEventDetails,
  eventAction,
  eventFieldEntries,
  renderEventFields,
} from './details';
import { create } from '../dom';
import { PINS_MAX } from '../pins';
import { createPicks } from '../table/picks';

/**
 * An event of the table in the inspector: the row clicked to open it, the keys that move to the
 * next one or close it, and the buttons on it, such as its actions and its fields' filters.
 */
export function createEventPane(
  elements: Elements,
  state: ViewerState,
  api: WebviewApi,
  scope: EventScope,
  {
    table,
    inspector,
    formatTimestamp,
    search,
    inspection,
    traceView,
    doctor,
    saveState,
    sourceLabel,
    chart,
    pins,
    parse,
  }: {
    table: ReturnType<typeof createTable>;
    inspector: ReturnType<typeof createInspector>;
    formatTimestamp: (event: LogEvent) => string | undefined;
    search: { query(): string; setQuery(query: string, notify?: boolean): void };
    inspection: { showContext(id: number): void; handleDetailAction(event: Event): void };
    traceView: { show(traceId: string): void };
    /** Runs a finding's button; false when the click was not on one. */
    doctor: { handleAction(event: Event): boolean };
    saveState: () => void;
    /** A source's name, by its id. */
    sourceLabel: (id: string) => string;
    /** Charts a search over time in Analyze. */
    chart: (query: string) => void;
    /** Pins an event or unpins it, and whether it is pinned. */
    pins: { toggle(event: LogEvent | undefined, id: number): boolean; pinned(id: number): boolean };
    /** Opens Parse lines like this… for a sample line from a source. */
    parse: (request: { sample: string; serverId?: string; source?: string }) => void;
  },
) {
  const picks = createPicks(elements.logs, elements.logsView, state, api, scope, table, () => inspector.close('event'));
  scope.click(elements.logs, (event) => {
    const target = event.target as HTMLElement;
    const rowButton = target.closest<HTMLElement>('.row-icon, .row-action');
    const rowId = Number(rowButton?.dataset.id);
    if (rowButton && Number.isSafeInteger(rowId)) {
      if (rowButton.classList.contains('row-fix-button'))
        api.postMessage({ type: 'investigate', id: rowId, from: 'row' });
      else if (rowButton.classList.contains('row-site-button')) api.postMessage({ type: 'openLogSite', id: rowId });
      else if (rowButton.classList.contains('row-break-button')) api.postMessage({ type: 'breakOnEvent', id: rowId });
      else if (
        rowButton.classList.contains('row-context-button') ||
        rowButton.classList.contains('row-attached-button')
      )
        inspection.showContext(rowId);
      else if (rowButton.classList.contains('row-finding-button') && state.selected !== rowId) selectEvent(rowId);
      return;
    }
    const trace = (event.target as HTMLElement).closest<HTMLElement>('.row-trace-button');
    if (trace?.dataset.traceId) {
      traceView.show(trace.dataset.traceId);
      return;
    }
    // A click anywhere in a row opens it, not just on its message. Other controls in the row keep
    // their own clicks, and a drag that selects text to copy does not open the row.
    const button = target.closest<HTMLElement>('.message-button');
    let row = button?.closest<HTMLElement>('tr');
    if (!row) {
      if (target.closest('button, a, input, select, textarea')) return;
      if (window.getSelection?.()?.isCollapsed === false) return;
      row = target.closest<HTMLElement>('tr.event-row');
    }
    if (row && !picks.click(event, row)) selectEvent(Number(row.dataset.id));
  });
  // With an event open, Escape anywhere in a row closes it, and the arrow keys on a message move to
  // the one above or below. On a cell they move between cells instead.
  scope.listen(elements.logs, 'keydown', (event) => {
    const target = event.target as HTMLElement;
    if (picks.key(event) || inspector.kind() !== 'event' || !target.closest?.('tr.event-row')) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      inspector.close('event');
      return;
    }
    if ((event.key !== 'ArrowDown' && event.key !== 'ArrowUp') || !target.closest('.message-button')) return;
    const next = table.neighbor(event.key === 'ArrowDown' ? 1 : -1);
    if (!next) return;
    event.preventDefault();
    selectEvent(next.id);
    elements.logs
      .querySelector<HTMLElement>(`tr.event-row[data-id="${next.id}"] .message-button`)
      ?.focus({ preventScroll: false });
  });
  // The buttons of the event in the inspector: its actions, its findings, and its fields' filters.
  scope.click(elements.inspectorBody, (event) => {
    const target = event.target as HTMLElement;
    const dismiss = target.closest<HTMLElement>('.dismiss-hint');
    if (dismiss) {
      state.cellHintDismissed = true;
      saveState();
      dismiss.closest('.detail-hint')?.remove();
      return;
    }
    const filter = target.closest<HTMLElement>('.field-filter');
    if (filter?.dataset.field) {
      const field = { field: filter.dataset.field, value: filter.dataset.value };
      // Charting a value charts its term alone, within whatever the search already shows.
      const charting = filter.dataset.chart === 'true';
      const choice = cellFilterQuery(charting ? '' : search.query(), field, filter.dataset.exclude === 'true');
      if (charting && choice.query) {
        chart(choice.query);
        return;
      }
      if (choice.query === undefined) filter.title = choice.reason;
      else search.setQuery(choice.query, true);
      return;
    }
    const expand = target.closest<HTMLElement>('.repeat-expand');
    if (expand) {
      // Each of the run's rows, with the newest still open.
      table.expandRepeat(Number(expand.dataset.id));
      expand.closest('.detail-repeat')?.remove();
      return;
    }
    if (target.closest('.parse-button')) {
      const event = table.selectedEvent();
      const sample = state.selectedDetailText?.split(/\r?\n/, 1)[0].trim();
      if (sample)
        parse({
          sample,
          ...(event?.serverId ? { serverId: event.serverId, source: sourceLabel(event.serverId) } : {}),
        });
      return;
    }
    const pin = target.closest<HTMLElement>('.pin-button');
    if (pin) {
      if (!pin.dataset.unavailable) pins.toggle(table.selectedEvent(), state.selected!);
      return;
    }
    if (inspector.kind() === 'event' && !doctor.handleAction(event)) inspection.handleDetailAction(event);
  });

  // Findings shown on an event inside Surrounding logs act the same way.
  scope.click(elements.contextDetails, (event) => {
    doctor.handleAction(event);
  });
  scope.click(elements.rowHintDismiss, dismissRowHint);
  function dismissRowHint() {
    if (!state.rowHintDismissed) {
      state.rowHintDismissed = true;
      saveState();
    }
    elements.rowHint.hidden = true;
  }
  /** Shows an event in the inspector; choosing the open one again closes it. */
  function selectEvent(id: number) {
    dismissRowHint();
    if (table.select(id))
      inspector.open('event', eventContent(), {
        closed: () => table.clearSelection(),
        // Rows are rebuilt as logs arrive, so the event's row is looked up when the pane closes.
        home: () => elements.logs.querySelector<HTMLElement>(`tr.event-row[data-id="${id}"] .message-button`),
      });
    else inspector.close('event');
  }
  // The selected event's details parsed once, not again each time the inspector is drawn.
  let parsedFields: { text: string | undefined; entries: [string, unknown][] | undefined } | undefined;
  function selectedFields(): [string, unknown][] | undefined {
    const text = state.selectedDetailText;
    if (!parsedFields || parsedFields.text !== text) parsedFields = { text, entries: eventFieldEntries(text) };
    return parsedFields.entries;
  }
  /** The selected event for the inspector: its message, where and when it was logged, its actions and fields. */
  function eventContent(): InspectorContent {
    const id = state.selected!;
    const event = table.selectedEvent();
    const context = eventAction(
      'context-button',
      'context',
      'Surrounding logs',
      'Show the logs just before and after this event from the same run',
    );
    context.dataset.id = String(id);
    const pinned = pins.pinned(id);
    const pin = eventAction(
      'pin-button',
      'pin',
      pinned ? 'Unpin' : 'Pin',
      pinned ? 'Remove this event from the pinned events above the table' : 'Keep this event above the table',
      !pinned && state.pins.length >= PINS_MAX
        ? `At most ${PINS_MAX} events can be pinned. Unpin one first.`
        : undefined,
    );
    pin.ariaPressed = String(pinned);
    const leading = [
      context,
      pin,
      ...agentCallActions(id, event),
      ...requestDetailActions(id, event?.stream, selectedFields()),
    ];
    // A plain-text event can teach Logline its format.
    if (event && !event.isJson && state.selectedDetailText)
      leading.push(
        eventAction(
          'parse-button',
          'code',
          'Parse lines like this…',
          'Write a parsing rule that reads lines like this one into fields',
        ),
      );
    const body: Node[] = [];
    const repeat = table.repeatOf(id);
    if (repeat) {
      const line = create('p', 'detail-repeat');
      const time = (ms: number | undefined) =>
        ms === undefined ? '' : formatTimestamp({ id: 0, level: '', timestampMs: ms });
      const span = [time(repeat.firstMs), time(repeat.lastMs)].filter(Boolean);
      line.append(
        document.createTextNode(
          `Repeated ${repeat.count} times${span.length ? ` · ${span.length > 1 && span[0] !== span[1] ? span.join(' – ') : span[0]}` : ''}`,
        ),
      );
      const expand = create('button', 'repeat-expand link-button', `Show all ${repeat.count}`);
      expand.dataset.id = String(id);
      expand.title = 'Show each of these rows in the table';
      line.append(expand);
      body.push(line);
    }
    body.push(
      buildEventDetails(
        id,
        state.selectedDetailText,
        state.selectedExceptions,
        state.selectedLinks,
        leading,
        renderEventFields(selectedFields()),
      ),
    );
    // Which format its fields were read from, above everything else.
    if (state.selectedLinks.format)
      body.unshift(create('p', 'detail-format', `Parsed as ${state.selectedLinks.format}`));
    if (!state.cellHintDismissed) {
      const hint = create('p', 'detail-hint');
      const dismiss = create('button', 'dismiss-hint', 'Got it');
      hint.append(
        document.createTextNode('Tip: right-click any cell in the table to include or exclude its value.'),
        dismiss,
      );
      body.push(hint);
    }
    const source = event?.serverId ? sourceLabel(event.serverId) : undefined;
    return {
      title: event?.message ?? 'Event',
      meta: event
        ? [event.level.toUpperCase(), formatTimestamp(event), source, event.stream].filter(Boolean).join(' · ')
        : undefined,
      body,
    };
  }

  return Object.assign(eventContent, { select: selectEvent });
}
