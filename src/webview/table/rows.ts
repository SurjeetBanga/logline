import type { Marker } from '../../core/markers';
import type { LogEvent } from '../../core/types';
import type { RowEvent } from '../../protocol/messages';
import { create, cell } from '../dom';
import { icon, type IconName } from '../inspection/details';
import { valueForCell } from '../search/cell-filter';
import type { ViewerState } from '../state';
import { formatSince } from './repeats';

export interface Column {
  key: string;
  label: string;
}

/** A small icon-only button in a row; its label is the tooltip and accessible name. */
function rowIcon(className: string, iconName: IconName, label: string, id: number): HTMLButtonElement {
  const button = create('button', `row-icon ${className}`);
  button.title = label;
  button.ariaLabel = label;
  button.dataset.id = String(id);
  button.append(icon(iconName));
  return button;
}

/**
 * Whether a row is an error as Analyze counts them: logged at error or fatal, or with an HTTP status of 500 or more.
 * Read from the row's own fields, as the panel has no query engine.
 */
export function errorRow(event: LogEvent): boolean {
  if (/^(error|fatal)$/i.test(event.level)) return true;
  const status = Number(event.fields?.statusCode ?? event.fields?.status);
  return status >= 500;
}

/** A thin divider across the table at a moment, such as a file save; not an event, so it has no actions. */
export function markerRow(
  marker: Marker,
  time: (ms: number) => string,
  columns: number,
  height: number,
): HTMLTableRowElement {
  const row = create('tr', 'marker-row');
  row.dataset.marker = String(marker.id);
  const text = `${time(marker.at)} · ${marker.label}`;
  row.ariaLabel = `Marker: ${text}`;
  const divider = create('td');
  row.tabIndex = -1;
  divider.colSpan = columns;
  divider.style.height = `${height}px`;
  divider.append(create('span', 'marker-label', text));
  row.append(divider);
  return row;
}

/** What a row shows beyond its event: how many repeats it stands for, and the time since the row before. */
export interface RowExtras {
  repeat?: number;
  since?: number;
}

export function createRows(
  state: ViewerState,
  columns: () => Column[],
  formatTimestamp: (event: LogEvent) => string | undefined,
) {
  function buildRow(event: RowEvent, extras: RowExtras = {}) {
    const row = create('tr');
    // The level, for the mark at the row's edge.
    row.className = /^[a-z]+$/.test(event.level) ? `event-row level-${event.level}` : 'event-row';
    row.dataset.id = String(event.id);
    // The color of the first highlight rule the row matches.
    const rule = event.highlight === undefined ? undefined : state.highlights[event.highlight];
    if (rule) row.dataset.hl = rule.color;
    const messageCell = cell('', 'message-cell');
    const messageContent = create('div', 'message-content');
    const button = create('button', 'message-button', `${event.message}${event.truncated ? ' [truncated]' : ''}`);
    // No tooltip: it would repeat a possibly long message. Clicking the row shows all of it in the inspector.
    // A toggle: pressed while the inspector shows this event, and pressing it again closes it.
    button.ariaPressed = String(event.id === state.selected);
    button.setAttribute('aria-controls', 'inspector');
    if (event.id === state.selected) row.classList.add('selected');
    if (state.picked.has(event.id)) row.classList.add('picked');
    if (extras.repeat) {
      const repeat = create('span', 'row-repeat', `×${extras.repeat}`);
      repeat.title = repeat.ariaLabel = `Repeated ${extras.repeat} times: open the row to show each`;
      messageContent.prepend(repeat);
    }
    if (state.pins.some((pin) => pin.id === event.id)) {
      const pin = create('span', 'row-pin');
      pin.role = 'img';
      pin.title = pin.ariaLabel = 'Pinned';
      pin.append(icon('pin'));
      messageContent.prepend(pin);
    }
    messageContent.append(button);
    // Room for the quick actions a hovered row shows. The space is kept on
    // every row, so hovering neither covers other icons nor shifts where the
    // message is cut off, and it sits before the link icons so those stay
    // aligned at the right edge. The buttons themselves are only built for
    // the row under the pointer (fillQuickActions).
    // An error row also has room for Fix.
    const quick = create('span', `row-quick${event.site ? ' has-site' : ''}${errorRow(event) ? ' has-fix' : ''}`);
    messageContent.append(quick);
    if (event.traceId) {
      // One click from any request's log to its waterfall across services.
      const trace = create('button', 'row-trace-button');
      trace.dataset.traceId = event.traceId;
      trace.title = 'Trace: show this request across services';
      trace.ariaLabel = 'Show trace';
      trace.innerHTML =
        '<svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12"><path d="M2 3.5h7M4 7.5h8M7 11.5h7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
      messageContent.append(trace);
    }
    // What the row links to, visible without opening it.
    if (event.site)
      messageContent.append(
        rowIcon('row-site-button', 'code', 'Open code: open the log statement that logged this event', event.id),
      );
    if (event.attachedTo !== undefined)
      messageContent.append(
        rowIcon(
          'row-attached-button',
          'attached',
          'Follows a JSON error: show the error with the logs around it',
          event.attachedTo,
        ),
      );
    if (event.finding) {
      const finding = rowIcon(
        `row-finding-button severity-${event.finding.severity}`,
        event.finding.severity,
        `Log doctor: ${event.finding.message} Click for details.`,
        event.id,
      );
      messageContent.append(finding);
    }
    messageCell.append(messageContent);
    for (const column of columns()) {
      let tableCell: HTMLTableCellElement;
      if (column.key === 'base:time') tableCell = cell(formatTimestamp(event), 'time');
      else if (column.key === 'base:level') tableCell = cell(event.level, `level ${event.level}`);
      else if (column.key === 'base:message') tableCell = messageCell;
      else if (column.key === 'base:source') tableCell = cell(event.stream, 'source');
      else if (column.key === 'base:since')
        tableCell = cell(
          extras.since === undefined ? '' : formatSince(extras.since),
          extras.since !== undefined && extras.since >= 1000 ? 'since since-gap' : 'since',
        );
      else tableCell = cell(valueForCell(event, column.key)?.value ?? '');
      tableCell.dataset.column = column.key;
      tableCell.tabIndex = -1;
      tableCell.ariaLabel = `${column.label}: ${tableCell.textContent ?? ''}`;
      tableCell.ariaHasPopup = 'menu';
      row.append(tableCell);
    }
    return row;
  }

  /** Build the hovered row's quick actions into its reserved space. */
  function fillQuickActions(row: HTMLElement) {
    const slot = row.querySelector<HTMLElement>('.row-quick');
    if (!slot || slot.firstChild) return;
    const id = Number(row.dataset.id);
    const quick = [
      rowIcon(
        'row-action row-context-button',
        'context',
        'Surrounding logs: show the logs just before and after this event',
        id,
      ),
    ];
    if (slot.classList.contains('has-site'))
      quick.push(
        rowIcon(
          'row-action row-break-button',
          'breakpoint',
          'Break here: stop the debugger the next time this statement logs',
          id,
        ),
      );
    for (const item of quick) item.tabIndex = -1;
    if (slot.classList.contains('has-fix')) {
      // Hands the error to an agent, as Fix on the open event does; reachable with Tab from the row's message.
      const fix = create('button', 'row-action row-fix-button', '✦ Fix');
      fix.dataset.id = String(id);
      fix.tabIndex = 0;
      fix.title = 'Fix with an agent: hand this error to Copilot, Claude Code, or Codex';
      quick.unshift(fix);
    }
    slot.append(...quick);
  }

  return { buildRow, fillQuickActions };
}
