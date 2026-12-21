import { placeMarkers, type Marker, type RowItem } from '../../core/markers';
import type { LogEvent } from '../../core/types';
import type { HostMessage } from '../../protocol/messages';
import type { Elements } from '../dom';
import { create, element, emptyMessage } from '../dom';
import { EventScope } from '../event-scope';
import type { ViewerState } from '../state';
import type { ViewerActions, WebviewApi } from '../types';
import { layoutColumnWidths } from './layout';
import { collapseRepeats, timesSincePrevious, type Repeat } from './repeats';
import { createRows, markerRow, type RowExtras } from './rows';

export function createTable(
  elements: Elements,
  scrollViewport: HTMLElement,
  state: ViewerState,
  api: WebviewApi,
  formatTimestamp: (event: LogEvent) => string | undefined,
  actions: ViewerActions,
  scope: EventScope,
  onRowsChanged: () => void = () => {},
) {
  const { request, saveState, updateModeLabel } = actions;
  function totalColumnCount() {
    return displayedColumns.length;
  }

  const { buildRow, fillQuickActions } = createRows(state, () => displayedColumns, formatTimestamp);
  const formatTime = (ms: number) => formatTimestamp({ id: 0, level: '', timestampMs: ms }) ?? '';
  // Quick actions are built for the row under the pointer only. Remember
  // which one, so a re-render under a still pointer rebuilds them.
  let hoveredId: string | undefined;
  scope.listen(elements.logs, 'pointerover', (event) => {
    const row = (event.target as HTMLElement).closest?.<HTMLElement>('tr.event-row');
    hoveredId = row?.dataset.id;
    if (row) fillQuickActions(row);
  });
  // A row with focus shows them too, so an error row's Fix can be reached with the keyboard.
  scope.listen(elements.logs, 'focusin', (event) => {
    const row = (event.target as HTMLElement).closest?.<HTMLElement>('tr.event-row');
    if (row) fillQuickActions(row);
  });
  scope.listen(elements.logs, 'pointerleave', () => {
    hoveredId = undefined;
  });

  // Only the rows scrolled into view are ever built, bracketed by two
  // height-only spacer rows that stand in for the rest of the page. That keeps
  // the DOM cost of a refresh bounded by the viewport instead of by how many of
  // the page's up-to-1,000 events are retained.
  let virtualEvents: LogEvent[] = [];

  // The same rows with the markers placed among them by time; what the window is cut from.
  let items: RowItem<LogEvent>[] = [];

  // Dividers the host keeps, drawn between the rows of a view that keeps time order.
  let markers: Marker[] = [];

  // The page as received (chronological, or in the host's sort order);
  // `virtualEvents` is the same rows in display order.
  let sourceEvents: LogEvent[] = [];

  // Runs of repeated lines folded into their newest row, by that row's id, and each row's time since the row
  // before it; only while those options are on.
  let repeats = new Map<number, Repeat>();
  let since = new Map<number, number>();
  function extrasFor(id: number): RowExtras {
    return { repeat: repeats.get(id)?.count, since: since.get(id) };
  }

  let rowsVersion = 0;

  let rowHeight = 30;

  let rowHeightMeasured = false;

  let topSpacer: HTMLTableRowElement | undefined;

  let bottomSpacer: HTMLTableRowElement | undefined;

  let renderRevision = 0;

  let renderedWindow: string | undefined;

  // Rows built for the current revision, by event id. A row only depends on
  // its event object and on state that bumps the revision, so scrolling, and
  // refreshes that keep the same row objects, build only the rows entering
  // the window instead of the whole window again.
  let rowCache = new Map<number | string, { event: object; extra?: string; row: HTMLTableRowElement }>();

  let rowCacheRevision = -1;

  // A snapshot updates the toolbar before the rows. Reading the viewport after
  // those writes would force a layout of the half-updated page, so the viewer
  // measures it first and rendering uses that measurement until released.
  let measured: { top: number; height: number } | undefined;
  function viewportTop() {
    return measured?.top ?? scrollViewport.scrollTop;
  }
  function viewportHeight() {
    return measured?.height ?? scrollViewport.clientHeight;
  }
  function scrollViewportTo(top: number) {
    scrollViewport.scrollTop = top;
    // The browser clamps a position past the end; only zero is known without layout.
    measured = top === 0 && measured ? { ...measured, top } : undefined;
  }
  function measureViewport() {
    measured = { top: scrollViewport.scrollTop, height: scrollViewport.clientHeight };
  }
  function releaseViewport() {
    measured = undefined;
  }

  function ensureSpacers() {
    if (topSpacer) return;
    topSpacer = create('tr');
    topSpacer.className = 'virtual-spacer';
    topSpacer.append(create('td'));
    bottomSpacer = create('tr');
    bottomSpacer.className = 'virtual-spacer';
    bottomSpacer.append(create('td'));
  }

  // Rows are a fixed height (no wrapping, see .message-button), so one
  // measurement covers the whole table. Retried lazily since it can read 0
  // while the view is hidden.
  function ensureRowHeight() {
    if (rowHeightMeasured) return;
    const probe = buildRow({
      id: -1,
      timestamp: '00:00:00.000',
      message: 'sample',
      level: 'info',
      stream: '',
      fields: {},
    });
    probe.style.visibility = 'hidden';
    elements.logs.append(probe);
    const measured = probe.getBoundingClientRect().height;
    probe.remove();
    if (measured > 0) {
      rowHeight = measured;
      rowHeightMeasured = true;
    }
  }

  // `atTail` lays the window out at the bottom of the list, as Live will
  // scroll there, rather than first building rows for the old position.
  function renderWindow(atTail = false) {
    ensureSpacers();
    ensureRowHeight();
    const total = items.length;
    const overscan = 8;
    const top = viewportTop();
    const height = viewportHeight();
    const visibleCount = Math.max(1, Math.ceil(height / rowHeight)) + overscan * 2;
    const offset = atTail ? Math.max(0, total * rowHeight - height) : top;
    let start = Math.floor(offset / rowHeight) - overscan;
    start = Math.max(0, Math.min(start, Math.max(0, total - visibleCount)));
    const end = Math.min(total, start + visibleCount);
    const totalCols = totalColumnCount();
    (topSpacer!.firstChild as HTMLTableCellElement).colSpan = totalCols;
    (topSpacer!.firstChild as HTMLTableCellElement).style.height = `${start * rowHeight}px`;
    (bottomSpacer!.firstChild as HTMLTableCellElement).colSpan = totalCols;
    (bottomSpacer!.firstChild as HTMLTableCellElement).style.height = `${(total - end) * rowHeight}px`;
    const windowKey = `${start}:${end}:${renderRevision}:${rowsVersion}`;
    if (renderedWindow === windowKey) return;
    renderedWindow = windowKey;
    // Capture focus before rows are replaced. Rebuilding must never scroll a
    // focused event back into view during wheel scrolling.
    const focused = document.activeElement as HTMLElement | null;
    const focusedRow = !!focused && elements.logs.contains(focused) ? focused.closest('tr') : undefined;
    const refocusId = focusedRow?.classList.contains('event-row') ? focusedRow.dataset.id : undefined;
    const refocusColumn = focused?.dataset.column;
    if (rowCacheRevision !== renderRevision) {
      rowCache = new Map();
      rowCacheRevision = renderRevision;
    }
    const builtRows = new Map<number | string, { event: object; extra?: string; row: HTMLTableRowElement }>();
    const wanted: HTMLTableRowElement[] = [];
    for (let i = start; i < end; i++) {
      const item = items[i];
      // A marker is cached by itself: the object is kept while its time and label are.
      const [key, event] = 'marker' in item ? [`m${item.marker.id}`, item.marker] : [item.id, item];
      const extras = 'marker' in item ? undefined : extrasFor(item.id);
      // A row is also built again when the count of its repeats or its time since the row before changes.
      const extra =
        extras && (extras.repeat !== undefined || extras.since !== undefined)
          ? `${extras.repeat}:${extras.since}`
          : undefined;
      const cached = rowCache.get(key);
      const row =
        cached?.event === event && cached.extra === extra
          ? cached.row
          : 'marker' in item
            ? markerRow(item.marker, formatTime, totalCols, rowHeight)
            : buildRow(item, extras);
      builtRows.set(key, { event, extra, row });
      wanted.push(row);
    }
    // Rebuilding replaces the focused button's element out from under it, which
    // (besides dropping keyboard focus) makes Chrome yank the scroll position
    // once focus falls back to <body>. Re-focus the same row's new button.
    placeRows(wanted);
    rowCache = builtRows;
    if (hoveredId !== undefined) {
      const hovered = [...elements.logs.querySelectorAll<HTMLElement>('.event-row')].find(
        (row) => row.dataset.id === hoveredId,
      );
      if (hovered) fillQuickActions(hovered);
    }
    onRowsChanged();
    if (focused && !!focused && elements.logs.contains(focused)) focused.focus({ preventScroll: true });
    else if (refocusId !== undefined) {
      const row = [...elements.logs.querySelectorAll<HTMLTableRowElement>('.event-row')].find(
        (row) => row.dataset.id === refocusId,
      );
      const target = refocusColumn
        ? [...(row?.querySelectorAll<HTMLElement>('td[data-column]') ?? [])].find(
            (cell) => cell.dataset.column === refocusColumn,
          )
        : row?.querySelector<HTMLElement>('.message-button');
      target?.focus({ preventScroll: true });
    }
  }

  // Move only the rows entering or leaving the window. Rows that stay are not
  // detached, so the browser does not lay the whole window out again.
  function placeRows(wanted: HTMLTableRowElement[]) {
    const logs = elements.logs;
    // When every row is new, as with a busy live stream, one swap is cheaper.
    if (
      topSpacer!.parentNode !== logs ||
      bottomSpacer!.parentNode !== logs ||
      !wanted.some((row) => row.parentNode === logs)
    ) {
      logs.replaceChildren(topSpacer!, ...wanted, bottomSpacer!);
      return;
    }
    const keep = new Set<Node>([topSpacer!, bottomSpacer!, ...wanted]);
    // Copy: children is live; removing a child while looping would skip siblings.
    for (const child of Array.from(logs.children)) if (!keep.has(child)) logs.removeChild(child);
    let cursor = topSpacer!.nextSibling;
    for (const row of wanted) {
      if (cursor === row) cursor = row.nextSibling;
      else logs.insertBefore(row, cursor);
    }
  }

  let windowRenderQueued = false;

  let followTailRequested = false;

  function scheduleRenderWindow(followTail = false) {
    followTailRequested ||= followTail === true;
    if (windowRenderQueued) return;
    windowRenderQueued = true;
    scope.frame(() => {
      windowRenderQueued = false;
      const followTail = followTailRequested;
      followTailRequested = false;
      renderWindow();
      if (followTail && state.following && !state.selectedSort) {
        const edge = liveAtTop() ? 0 : scrollViewport.scrollHeight;
        if (scrollViewport.scrollTop !== edge) {
          scrollViewport.scrollTop = edge;
          renderWindow();
        }
      }
    });
  }

  scope.listen(scrollViewport, 'scroll', () => scheduleRenderWindow());

  scope
    .observer(() => {
      rowHeightMeasured = false;
      renderRevision++;
      layoutColumns();
      scheduleRenderWindow(state.following && !state.selectedSort);
    })
    .observe(scrollViewport);

  /** Newest first puts Live at the top; a sorted view keeps the host's order. */
  function liveAtTop() {
    return state.newestFirst && !state.selectedSort;
  }

  /** Place the markers among the rows. A view sorted by a column has no time order to place them in. */
  function placeItems() {
    const newest = state.page === 0 && (state.following || state.before === undefined || state.before >= state.newest);
    const oldest = state.page >= state.pages - 1;
    items = placeMarkers(virtualEvents, state.selectedSort ? [] : markers, liveAtTop(), newest, oldest);
  }
  /** The host's markers changed, or came again: draw them if they differ from the ones drawn. */
  function setMarkers(next: readonly Marker[] = []) {
    const same =
      next.length === markers.length &&
      next.every(
        (marker, i) => marker.id === markers[i].id && marker.label === markers[i].label && marker.at === markers[i].at,
      );
    if (same) return;
    markers = next.map(
      (marker) =>
        markers.find((old) => old.id === marker.id && old.at === marker.at && old.label === marker.label) ?? marker,
    );
    placeItems();
    rowsVersion++;
    renderWindow();
  }

  /** The rows a folded run must not hide: the open one, then the picked ones. */
  function held(): number[] {
    return [...(state.selected === undefined ? [] : [state.selected]), ...state.picked];
  }

  /** Fold repeated lines in the rows shown, and measure each row's time since the row before, as the options say. */
  function foldRows(shown: LogEvent[]) {
    // A view sorted by a column has no runs in time to fold.
    const folded =
      state.collapseRepeats && !state.selectedSort
        ? collapseRepeats(shown, state.expandedRepeats, held())
        : { rows: shown, repeats: new Map<number, Repeat>() };
    virtualEvents = folded.rows;
    repeats = folded.repeats;
    if (!state.showSince) since = new Map();
    else {
      const chronological = state.selectedSort
        ? [...sourceEvents].sort((a, b) => (a.timestampMs ?? 0) - (b.timestampMs ?? 0) || a.id - b.id)
        : sourceEvents;
      since = timesSincePrevious(chronological, repeats);
    }
  }

  /** Show the rows again after an option that changes them, keeping the rows that did not change. */
  function refold() {
    foldRows(liveAtTop() ? [...sourceEvents].reverse() : sourceEvents);
    placeItems();
    rowsVersion++;
    renderWindow();
  }

  /** Show each row of a run of repeated lines. */
  function expandRepeat(id: number) {
    const repeat = repeats.get(id);
    if (!repeat) return;
    state.expandedRepeats.add(repeat.key);
    refold();
  }

  function renderRows(events: LogEvent[]) {
    const followTail = state.following && !state.selectedSort;
    // Rows added above the reader would push what they are reading down, so
    // keep the row at the top of the viewport where it is.
    const anchorIndex = !followTail && liveAtTop() ? Math.floor(viewportTop() / rowHeight) : -1;
    const anchor = anchorIndex > 0 ? items[anchorIndex] : undefined;
    sourceEvents = events;
    const shown = liveAtTop() ? [...events].reverse() : events;
    foldRows(shown);
    placeItems();
    rowsVersion++;
    if (anchor) {
      const index = items.findIndex((item) =>
        'marker' in item || 'marker' in anchor
          ? 'marker' in item && 'marker' in anchor && item.marker === anchor.marker
          : item.id === anchor.id,
      );
      if (index >= 0 && index !== anchorIndex) scrollViewportTo(viewportTop() + (index - anchorIndex) * rowHeight);
    }
    if (followTail && liveAtTop()) {
      if (viewportTop()) scrollViewportTo(0);
      renderWindow();
      return;
    }
    renderWindow(followTail);
    if (followTail) {
      // Spacers above now size scrollHeight to the full list; scroll to the
      // true bottom, then re-render so the visible window matches.
      scrollViewportTo(scrollViewport.scrollHeight);
      renderWindow();
      scheduleRenderWindow(true);
    }
  }

  let currentColumns: string[] = [];
  const baseColumns = [
    { key: 'base:time', label: 'Time' },
    // Its header is short, to fit beside its sort arrow at the width of a gap such as `+1.204 s`.
    { key: 'base:since', label: 'Since previous', header: 'Since' },
    { key: 'base:level', label: 'Level' },
    { key: 'base:message', label: 'Message' },
    { key: 'base:source', label: 'Source' },
  ];

  let displayedColumns: { key: string; label: string; header?: string }[] = [...baseColumns];

  let availableColumns: string[] = [];

  let automaticColumns: string[] = [];

  // The host's preferred columns grow as it observes more structured fields.
  // Applying every growth immediately makes the table move under the reader,
  // so freeze the set from the first actual result. Later discoveries remain
  // in the Columns menu and are opt-in.
  let automaticColumnsLocked = false;

  let draggedColumn: string | undefined;

  let columnsInitialized = false;

  let columnElements = new Map<string, HTMLTableColElement>();

  function updateColumns(columns: string[], force = false) {
    const detected = Array.isArray(columns) ? columns : [];
    if (!automaticColumnsLocked) automaticColumns = detected;
    const next = [
      ...new Set([...automaticColumns, ...state.extraColumns.filter((field) => state.columnFields.includes(field))]),
    ];
    if (columnsInitialized && !force && JSON.stringify(next) === JSON.stringify(availableColumns)) return;
    columnsInitialized = true;
    renderRevision++;
    availableColumns = next;
    currentColumns = next.filter((label) => !state.hiddenColumns.has(`field:${label}`));
    // The time since the row before sits after the time, wherever the columns were moved, until it is moved itself.
    if (state.showSince && !state.columnOrder.includes('base:since')) {
      const time = state.columnOrder.indexOf('base:time');
      if (time >= 0) state.columnOrder.splice(time + 1, 0, 'base:since');
    }
    const allColumns = [
      ...baseColumns.filter((column) => column.key !== 'base:since' || state.showSince),
      ...currentColumns.map((label) => ({ key: `field:${label}`, label })),
    ];
    const known = new Map(allColumns.map((column) => [column.key, column]));
    displayedColumns = [
      ...state.columnOrder
        .map((key) => known.get(key))
        .filter((column): column is { key: string; label: string; header?: string } => Boolean(column)),
      ...allColumns.filter((column) => !state.columnOrder.includes(column.key)),
    ];
    state.columnOrder = displayedColumns.map((column) => column.key);
    columnElements = new Map(
      displayedColumns.map((column) => {
        const col = create('col');
        col.dataset.column = column.key;
        return [column.key, col];
      }),
    );
    element('eventColumns').replaceChildren(...columnElements.values());
    layoutColumns();
    const head = element('head-row');
    head.replaceChildren(
      ...displayedColumns.map((column) => {
        const { key, label, header } = column;
        const th = create('th');
        th.dataset.column = key;
        const grip = create('span', 'column-grip', '⠿');
        grip.title = `Drag to move ${label}`;
        grip.draggable = true;
        th.append(grip);
        const sortButton = create('button', 'column-sort');
        const labelText = create('span', 'column-label', header ?? label);
        sortButton.append(labelText);
        const sortKey =
          key === 'base:time' || key === 'base:since'
            ? 'timestampMs'
            : key === 'base:level'
              ? 'level'
              : key === 'base:message'
                ? 'message'
                : key === 'base:source'
                  ? 'stream'
                  : label;
        const indicator = create('span', 'sort-indicator');
        indicator.textContent =
          state.selectedSort === sortKey ? (state.selectedSortDirection === 'asc' ? '↑' : '↓') : '↕';
        indicator.ariaHidden = 'true';
        sortButton.append(indicator);
        th.append(sortButton);
        th.setAttribute(
          'aria-sort',
          state.selectedSort === sortKey
            ? state.selectedSortDirection === 'asc'
              ? 'ascending'
              : 'descending'
            : 'none',
        );
        sortButton.title = `Sort by ${label}${state.selectedSort === sortKey ? (state.selectedSortDirection === 'asc' ? ' descending' : ' ascending') : ''}`;
        sortButton.ariaLabel = sortButton.title;
        th.dataset.column = key;
        scope.click(sortButton, () => {
          state.sort(sortKey);
          updateModeLabel();
          saveState();
          updateColumns(automaticColumns, true);
          updateModeLabel();
          request(true);
          scrollViewport.scrollTop = 0;
          head
            .querySelectorAll<HTMLElement>('.column-sort')
            [displayedColumns.findIndex((column) => column.key === key)]?.focus();
        });
        scope.listen(grip, 'dragstart', (event) => {
          draggedColumn = key;
          th.classList.add?.('column-dragging');
          event.dataTransfer?.setData('text/plain', key);
          if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
        });
        scope.listen(th, 'dragover', (event) => {
          if (draggedColumn && draggedColumn !== key) {
            event.preventDefault();
            th.classList.add('column-drop-target');
          }
        });
        scope.listen(th, 'dragleave', () => th.classList.remove?.('column-drop-target'));
        scope.listen(th, 'drop', (event) => {
          event.preventDefault();
          th.classList.remove?.('column-drop-target');
          const source = draggedColumn || event.dataTransfer?.getData('text/plain');
          if (!source || source === key) return;
          const order = displayedColumns.map((item) => item.key);
          const from = order.indexOf(source);
          const to = order.indexOf(key);
          if (from < 0 || to < 0) return;
          order.splice(from, 1);
          order.splice(to, 0, source);
          state.columnOrder = order;
          saveState();
          updateColumns(automaticColumns, true);
          renderWindow();
        });
        scope.listen(grip, 'dragend', () => {
          draggedColumn = undefined;
          th.classList.remove?.('column-dragging', 'column-drop-target');
          for (const item of head.querySelectorAll?.('.column-drop-target') ?? [])
            item.classList.remove?.('column-drop-target');
        });
        const handle = create('span', 'resize-handle');
        handle.dataset.column = key;
        // Only a pointer can drag the edge, so assistive technology is not offered it.
        handle.ariaHidden = 'true';
        handle.title = `Drag to resize ${label}`;
        handle.draggable = false;
        scope.listen(handle, 'pointerdown', (event) => {
          event.stopPropagation?.();
          resizeFromPointer(event, key, th);
        });
        scope.click(handle, (event) => event.stopPropagation?.());
        th.append(handle);
        if (key.startsWith('field:')) {
          const remove = create('button', 'remove-column', '×');
          remove.title = `Remove ${label} column`;
          remove.ariaLabel = `Remove ${label} column`;
          scope.click(remove, (event) => {
            event.stopPropagation?.();
            state.hiddenColumns.add(key);
            state.columnOrder = state.columnOrder.filter((item) => item !== key);
            saveState();
            updateColumns(automaticColumns, true);
            renderWindow();
          });
          th.append(remove);
        }
        return th;
      }),
    );
    renderFieldList();
    state.lastRows = undefined;
  }

  function resetAutomaticColumns() {
    automaticColumns = [];
    automaticColumnsLocked = false;
  }

  function lockAutomaticColumns() {
    if (automaticColumns.length) automaticColumnsLocked = true;
  }

  function layoutColumns() {
    layoutColumnWidths(
      displayedColumns,
      columnElements,
      state.columnWidths,
      scrollViewport.clientWidth || 0,
      element('eventsTable'),
    );
  }

  function resizeFromPointer(event: PointerEvent, key: string, header: HTMLElement) {
    if (event.button !== undefined && event.button !== 0) return;
    (event.currentTarget as HTMLElement | null)?.setPointerCapture?.(event.pointerId);
    const startX = event.clientX;
    const startWidth = header.getBoundingClientRect().width || Number(state.columnWidths[key]) || 80;
    const move = (pointer: PointerEvent) => {
      const width = Math.max(72, Math.min(1600, startWidth + pointer.clientX - startX));
      state.columnWidths[key] = Math.round(width);
      layoutColumns();
    };
    const finish = () => {
      document.removeEventListener?.('pointermove', move);
      document.removeEventListener?.('pointerup', finish);
      document.removeEventListener?.('pointercancel', finish);
      saveState();
    };
    scope.listen(document, 'pointermove', move);
    scope.listen(document, 'pointerup', finish, { once: true });
    scope.listen(document, 'pointercancel', finish, { once: true });
    event.preventDefault?.();
    event.stopPropagation?.();
  }

  let fieldListSignature: string | undefined;

  // Keep the chooser stable as fields move between the automatic and explicit
  // column sets. Without this, checking a field promotes it in the picker on
  // the next render, which makes the selection feel as though it moved.
  let fieldChoiceOrder: string[] = [];

  function fieldChoices() {
    const available = new Set([...availableColumns, ...state.columnFields]);
    const known = new Set(fieldChoiceOrder);
    fieldChoiceOrder = [
      ...fieldChoiceOrder.filter((field) => available.has(field)),
      ...[...available].filter((field) => !known.has(field)),
    ];
    return fieldChoiceOrder;
  }

  function setAllFields(visible: boolean) {
    const choices = fieldChoices();
    for (const label of choices) {
      const key = `field:${label}`;
      if (visible) {
        state.hiddenColumns.delete(key);
        if (!state.extraColumns.includes(label)) state.extraColumns.push(label);
      } else {
        state.hiddenColumns.add(key);
        state.extraColumns = state.extraColumns.filter((field) => field !== label);
      }
    }
    saveState();
    updateColumns(automaticColumns, true);
    renderWindow();
    request(true);
  }

  elements.collapseRepeats.checked = state.collapseRepeats;
  elements.showSince.checked = state.showSince;
  scope.listen(elements.collapseRepeats, 'change', () => {
    state.collapseRepeats = elements.collapseRepeats.checked;
    state.expandedRepeats.clear();
    saveState();
    refold();
  });
  scope.listen(elements.showSince, 'change', () => {
    state.showSince = elements.showSince.checked;
    if (!state.showSince) state.columnOrder = state.columnOrder.filter((key) => key !== 'base:since');
    saveState();
    updateColumns(automaticColumns, true);
    refold();
  });

  scope.click(elements.fieldsAll, () => setAllFields(true));
  scope.click(elements.fieldsNone, () => setAllFields(false));

  function renderFieldList() {
    if (!elements.fieldList) return;
    const choices = fieldChoices();
    elements.fieldsAll.disabled = !choices.length || choices.every((label) => currentColumns.includes(label));
    elements.fieldsNone.disabled = !choices.length || choices.every((label) => !currentColumns.includes(label));
    const signature = JSON.stringify([choices, currentColumns]);
    if (signature === fieldListSignature) return;
    fieldListSignature = signature;
    if (!choices.length) {
      elements.fieldList.replaceChildren(
        emptyMessage('Additional fields will appear when structured logs are received.'),
      );
      return;
    }
    elements.fieldList.replaceChildren(
      ...choices.map((label) => {
        const row = create('label', 'field-toggle');
        row.dataset.field = label;
        const input = create('input');
        input.type = 'checkbox';
        input.checked = currentColumns.includes(label);
        scope.listen(input, 'change', () => {
          const key = `field:${label}`;
          if (input.checked) {
            state.hiddenColumns.delete(key);
            if (!state.extraColumns.includes(label)) state.extraColumns.push(label);
          } else {
            state.hiddenColumns.add(key);
            state.extraColumns = state.extraColumns.filter((field) => field !== label);
          }
          saveState();
          updateColumns(automaticColumns, true);
          renderWindow();
          request(true);
        });
        row.append(input, document.createTextNode(label));
        return row;
      }),
    );
  }

  // The selected event, kept so the inspector can still show it after it leaves the page.
  let selectedEvent: LogEvent | undefined;

  /**
   * Selects an event for the inspector, asking the host for its details; choosing the selected
   * event again clears the selection. Returns whether an event is now selected.
   */
  function select(id: number): boolean {
    const previous = state.selected;
    const opening = state.inspect(id);
    selectedEvent = opening ? sourceEvents.find((event) => event.id === id) : undefined;
    markSelected(previous);
    if (opening) api.postMessage({ type: 'details', id });
    return opening;
  }
  function clearSelection() {
    if (state.selected === undefined) return;
    const previous = state.selected;
    state.resetSelection();
    selectedEvent = undefined;
    markSelected(previous);
  }
  /**
   * Move the selected mark from the previous row to the selected one. Only those two rows change, so the
   * rendered rows are kept rather than rebuilt; rows built later read the selection themselves.
   */
  function markSelected(previous: number | undefined) {
    for (const id of new Set([previous, state.selected])) {
      if (id === undefined) continue;
      const row = rowCache.get(id)?.row;
      if (!row) continue;
      const selected = id === state.selected;
      row.classList.toggle('selected', selected);
      row.querySelector('.message-button')?.setAttribute('aria-pressed', String(selected));
    }
  }
  /** The event shown above or below the selected one, or another given, for the arrow keys. */
  function neighbor(offset: number, from = state.selected): LogEvent | undefined {
    const index = virtualEvents.findIndex((event) => event.id === from);
    return index < 0 ? undefined : virtualEvents[index + offset];
  }
  /** The ids of the rows shown from one to another, both included, in the order shown. */
  function span(from: number, to: number): number[] {
    const ids = virtualEvents.map((event) => event.id);
    const [start, end] = [ids.indexOf(from), ids.indexOf(to)].sort((a, b) => a - b);
    return start < 0 ? [to] : ids.slice(start, end + 1);
  }
  /** Rebuild rows whose content depends on display settings, such as the timezone. */
  function invalidateRows() {
    renderRevision++;
  }
  function receiveDetails(data: Extract<HostMessage, { type: 'details' }>) {
    if (data.id !== state.selected) return false;
    state.selectedDetailText = data.text;
    state.selectedExceptions = data.exceptions;
    state.selectedLinks = {
      site: data.site,
      traceId: data.traceId,
      findings: data.findings,
      crash: data.crash,
      attachedTo: data.attachedTo,
      error: data.error,
      format: data.format,
    };
    return true;
  }

  return {
    updateColumns,
    resetAutomaticColumns,
    lockAutomaticColumns,
    layoutColumns,
    renderFieldList,
    renderRows,
    renderWindow,
    scheduleRenderWindow,
    select,
    clearSelection,
    selectedEvent: () => selectedEvent,
    neighbor,
    span,
    receiveDetails,
    invalidateRows,
    setMarkers,
    /** The run of repeated lines a row stands for, if it is folded. */
    repeatOf: (id: number) => repeats.get(id),
    expandRepeat,
    measureViewport,
    releaseViewport,
    get currentColumns() {
      return currentColumns;
    },
    get automaticColumns() {
      return automaticColumns;
    },
    get events() {
      return sourceEvents;
    },
  };
}
