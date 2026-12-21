import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Element, clickOn, eventRow, rowButton, viewer, railSnapshot } from '../../test/webview-harness';

test('plain logs initialize interactive headers and sorting toggles the displayed source field', () => {
  const { get, app, messages } = viewer();
  assert.equal(get('head-row').children.length, 4);
  const sourceHeader = () => get('head-row').children.find((header) => header.dataset.column === 'base:source')!;
  sourceHeader().querySelector('.column-sort')!.listeners.get('click')!();
  assert.equal(messages.at(-1)?.sort, 'stream');
  assert.equal(messages.at(-1)?.sortDirection, 'desc');
  assert.equal(sourceHeader().attributes['aria-sort'], 'descending');
  assert.equal(get('viewport').scrollTop, 0);
  app.bridge.pending = false;
  sourceHeader().querySelector('.column-sort')!.listeners.get('click')!();
  assert.equal(messages.at(-1)?.sortDirection, 'asc');
  assert.equal(sourceHeader().attributes['aria-sort'], 'ascending');
  app.table.renderRows(app.table.events);
  assert.equal(get('viewport').scrollTop, 0, 'live updates must not scroll a sorted result to the bottom');
  assert.equal(get('older').attributes['aria-label'], 'Next page', 'a sorted result pages forward, not back in time');
});

test('plain startup output does not lock out columns from later structured logs', () => {
  const { app, receive } = viewer();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 101,
    status: 'Running',
    running: true,
    total: 101,
    retained: 101,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    truncated: 0,
    events: [{ id: 101, level: 'info', message: 'request', fields: { service: 'api' } }],
    columns: ['service'],
    columnFields: ['service'],
    page: 0,
    pages: 1,
    matched: 1,
  });
  assert.deepEqual([...app.table.currentColumns], ['service']);
});

test('resize updates the actual table column and preserves its width after column reorder', () => {
  const { get, app, dom, messages } = viewer();
  const timeHeader = get('head-row').children[0];
  const messageCount = messages.length;
  timeHeader.querySelector('.resize-handle')!.listeners.get('pointerdown')!({ clientX: 100, button: 0 });
  dom.listeners.get('pointermove')!({ clientX: 180 });
  assert.equal(get('eventColumns').children[0].style.width, '220px');
  assert.equal(get('eventsTable').style.width, '1000px');
  dom.listeners.get('pointerup')!();
  assert.equal(dom.listeners.has('pointermove'), false);
  assert.equal(messages.length, messageCount, 'resizing must not issue a sort request');
  const messageHeader = get('head-row').children.find((header) => header.dataset.column === 'base:message')!;
  messageHeader.querySelector('.resize-handle')!.listeners.get('pointerdown')!({ clientX: 100, button: 0 });
  dom.listeners.get('pointermove')!({ clientX: 140 });
  dom.listeners.get('pointerup')!();
  assert.equal(
    get('eventsTable').style.width,
    '1000px',
    'a narrowed message column must not leave empty right-edge space',
  );
  (() => {
    app.state.columnOrder = ['base:message', 'base:level', 'base:source', 'base:time'];
    app.table.updateColumns([], true);
  })();
  assert.equal(get('head-row').children[3].dataset.column, 'base:time');
  assert.equal(get('eventColumns').children[3].style.width, '220px');
  assert.equal(get('head-row').children[0].querySelector('.column-grip')!.listeners.has('dragstart'), true);
});

test('a refreshed table restores the focused cell and keeps one tab stop', () => {
  const { get, app, dom } = viewer();
  const row = get('logs').querySelectorAll('.event-row')[0];
  const cell = row.children[1];
  cell.focus();
  get('logs').listeners.get('focusin')!({ target: cell });
  app.table.renderRows(app.table.events);
  const newCells = get('logs')
    .querySelectorAll('.event-row')
    .flatMap((row) => row.children);
  assert.equal(dom.activeElement, newCells[1]);
  assert.equal(newCells.filter((cell) => cell.tabIndex === 0).length, 1);
  assert.equal(newCells[1].tabIndex, 0);
});

test('newest first: Live stays at the top, scrolling down holds rows still, and the top resumes Live', () => {
  const { get, app, messages } = viewer();
  const rows = (last: number) =>
    Array.from({ length: last }, (_, i) => ({ id: i + 1, level: 'info', message: 'line ' + i }));
  const ids = () =>
    get('logs')
      .querySelectorAll('.event-row')
      .map((row) => Number(row.dataset.id));
  const scroll = (top: number) => {
    get('viewport').scrollTop = top;
    get('viewport').listeners.get('scroll')!();
  };
  app.table.renderRows(rows(100));
  assert.equal(ids()[0], 100);
  app.table.renderRows(rows(105));
  assert.equal(ids()[0], 105, 'new rows appear on top');
  assert.equal(get('viewport').scrollTop, 0);
  scroll(300);
  assert.equal(app.state.following, false, 'reading older rows leaves Live');
  assert.match(get('mode').textContent, /^Browsing/);
  // Row 95 is at the top of the viewport; five newer rows above must not move it.
  app.table.renderRows(rows(110));
  assert.equal(get('viewport').scrollTop, 450);
  scroll(0);
  assert.equal(app.state.following, true, 'the top resumes Live');
  assert.equal(messages.at(-1)?.type, 'snapshot');
  assert.equal(messages.at(-1)?.before, undefined);
});

test('a partial refresh merges new rows with the held ones, reuses their DOM, and falls back to a full page', () => {
  const { get, messages, receive } = viewer();
  const row = (id: number) => ({ id, message: 'line ' + id, level: 'info', timestamp: '12:00', stream: 'stdout' });
  const ids = () =>
    get('logs')
      .querySelectorAll('.event-row')
      .map((item) => Number(item.dataset.id));
  const respond = (extra: Record<string, unknown>) =>
    receive({
      type: 'snapshot',
      requestId: messages.at(-1)!.requestId,
      generation: 1,
      newest: 10,
      status: 'Running',
      command: 'node server',
      running: true,
      total: 10,
      retained: 10,
      discarded: 0,
      bytes: 1000,
      maxBytes: 10000,
      truncated: 0,
      columns: [],
      page: 0,
      pages: 1,
      matched: 3,
      ...extra,
    });
  receive({ type: 'update' });
  assert.equal(messages.at(-1)!.have, undefined);
  respond({ events: [row(1), row(2), row(3)], rowsVersion: 'v1' });
  assert.deepEqual(ids(), [3, 2, 1]);
  const kept = get('logs').querySelectorAll('.event-row').slice(0, 2);
  receive({ type: 'update' });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1)!.have)), { last: 3, count: 3, version: 'v1' });
  respond({ events: [row(4)], keep: 2, keepFirst: 2, rowsVersion: 'v1' });
  assert.deepEqual(ids(), [4, 3, 2]);
  assert.deepEqual(get('logs').querySelectorAll('.event-row').slice(1), kept, 'held rows keep their DOM');
  receive({ type: 'update' });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1)!.have)), { last: 4, count: 3, version: 'v1' });
  const sent = messages.length;
  respond({ events: [row(6)], keep: 3, keepFirst: 99, rowsVersion: 'v1' });
  assert.deepEqual(ids(), [4, 3, 2], 'rows that cannot be placed are not shown');
  assert.equal(messages.length, sent + 1);
  assert.equal(messages.at(-1)!.have, undefined, 'the follow-up asks for the whole page');
});

test('in terminal order, Live settles at the new bottom after layout and resumes even when row IDs are unchanged', () => {
  const { get, app, flushFrames } = viewer();
  app.state.newestFirst = false;
  app.table.renderRows(Array.from({ length: 1000 }, (_, i) => ({ id: i + 1, level: 'info', message: 'line ' + i })));
  get('viewport').scrollHeight = 32000; // layout finishes after the initial render
  flushFrames();
  assert.equal(get('viewport').scrollTop, 32000);
  (() => {
    app.state.following = false;
    app.state.before = 50;
    app.state.page = 3;
    app.state.selectedSort = 'message';
    app.state.selected = 42;
  })();
  get('viewport').scrollTop = 100;
  get('follow').listeners.get('click')!();
  flushFrames();
  assert.equal(get('viewport').scrollTop, 32000);
  assert.equal(
    app.state.following && app.state.page === 0 && app.state.before === undefined && app.state.selectedSort === '',
    true,
  );
  assert.equal(app.state.selected, 42, 'resuming Live leaves the open event alone');
  assert.equal(app.state.lastRows, undefined, 'the same result IDs must still be rendered after resuming');
});

test('live rows keep arriving and rendering while an event is selected', () => {
  const { app, receive, get } = viewer();
  app.table.select(42);
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 101,
    total: 101,
    retained: 101,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    columns: [],
    events: [
      { id: 101, level: 'info', message: 'new line' },
      { id: 42, level: 'error', message: 'timeout' },
    ],
    page: 0,
    pages: 1,
    matched: 101,
  });
  assert.equal(app.state.selected, 42);
  assert.equal(app.state.following, true, 'selecting does not stop Live');
  assert.equal(app.table.events[0].id, 101, 'the new row is shown');
  const rows = get('logs').querySelectorAll('.event-row');
  assert.ok(rows.some((row) => String(row.dataset.id) === '101'));
  const selected = rows.find((row) => String(row.dataset.id) === '42')!;
  assert.equal(selected.classList.contains('selected'), true, 'the selection stays marked as rows change');
});

test('clearing the logs while an event is selected applies at once and closes the inspector', () => {
  const { app, receive, get, messages } = viewer();
  const snapshot = (generation: number, id: number) =>
    receive({
      type: 'snapshot',
      generation,
      newest: id,
      total: 1,
      retained: 1,
      discarded: 0,
      bytes: 100,
      maxBytes: 10000,
      columns: [],
      events: [{ id, level: 'info', message: `line ${id}` }],
      page: 0,
      pages: 1,
      matched: 1,
    });
  snapshot(1, 42);
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  assert.equal(app.state.selected, 42);
  assert.equal(get('inspector').hidden, false);
  app.state.page = 3;
  snapshot(2, 7);
  assert.equal(app.state.generation, 2, 'the reset is applied immediately');
  assert.equal(app.state.page, 0);
  assert.equal(app.table.events.length, 0, 'the old rows are dropped until the next snapshot');
  // The host is asked whether the open event is still kept; it is gone, so the inspector closes.
  assert.deepEqual(JSON.parse(JSON.stringify(messages.filter((message) => message.type === 'details').at(-1))), {
    type: 'details',
    id: 42,
  });
  receive({ type: 'details', id: 42, text: 'discarded', target: 'main', exceptions: [], missing: true });
  assert.equal(app.state.selected, undefined);
  assert.equal(get('inspector').hidden, true);

  // Removing another source keeps an event that is still kept open.
  snapshot(2, 7);
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 7)));
  snapshot(3, 7);
  receive({ type: 'details', id: 7, text: 'line 7', target: 'main', exceptions: [] });
  assert.equal(app.state.selected, 7);
  assert.equal(get('inspector').hidden, false);
});

test('explicit paging, filtering, sorting and column selection keep the selected event open', () => {
  for (const action of ['page', 'filter', 'sort', 'columns']) {
    const { app, get, receive, messages } = viewer();
    app.table.select(42);
    if (action === 'page') get('older').listeners.get('click')!();
    if (action === 'filter') get('levelMenu').children[0].children[0].listeners.get('click')!({ stopPropagation() {} });
    if (action === 'sort') get('head-row').children[0].querySelector('.column-sort')!.listeners.get('click')!();
    if (action === 'columns') get('fieldsAll').listeners.get('click')!();
    const request = messages.at(-1)!;
    assert.equal(request.type, 'snapshot', action);
    assert.equal(app.state.selected, 42, action);
    if (action === 'page' || action === 'sort') assert.equal(app.state.following, false, action);
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 110,
      status: 'Running',
      running: true,
      total: 110,
      retained: 110,
      discarded: 0,
      bytes: 1000,
      maxBytes: 10000,
      truncated: 0,
      events: [{ id: 43, level: 'info', message: 'new result' }],
      columns: [],
      page: 0,
      pages: 1,
      matched: 1,
    });
    assert.equal(app.table.events[0].id, 43, action);
    assert.equal(app.state.selected, 42, action);
  }
});

test('scrolling past the selected row keeps rows in place and adds no detail row or spacer height', () => {
  const { get, app, flushFrames, receive } = viewer();
  app.state.newestFirst = false; // terminal order: these rows are laid out oldest first
  get('viewport').scrollTop = 0;
  (() => {
    app.state.following = false;
    app.table.renderRows(Array.from({ length: 100 }, (_, i) => ({ id: i + 1, level: 'info', message: 'line ' + i })));
    app.table.select(10);
  })();
  receive({ type: 'details', id: 10, text: 'large payload', exceptions: [] });
  flushFrames();
  assert.equal(get('logs').querySelector('.detail-row'), undefined, 'nothing expands inside the table');
  assert.equal(get('logs').querySelector('.detail-cell'), undefined);
  const row = get('logs').querySelector('tr.event-row[data-id="10"] .message-button')!.closest('tr')!;
  const children = get('logs').children;
  get('viewport').scrollTop = 1;
  app.table.renderWindow();
  assert.equal(get('logs').children, children, 'a scroll within the same virtual window preserves the DOM');
  assert.equal(row.scrollIntoViewCalls.length, 0, 'detail responses must not yank the viewport');
  get('viewport').scrollTop = 2300;
  app.table.renderWindow();
  assert.equal(get('viewport').scrollTop, 2300);
  get('viewport').scrollTop = 0;
  app.table.renderWindow();
  assert.equal(
    get('logs')
      .querySelector('tr.event-row[data-id="10"] .message-button')!
      .closest('tr')!
      .classList.contains('selected'),
    true,
    'the selected row is still marked after scrolling back',
  );
});

test('restoring row focus during scrolling uses preventScroll', () => {
  const { get, app, dom } = viewer();
  app.state.newestFirst = false; // terminal order: these rows are laid out oldest first
  get('viewport').scrollTop = 0;
  (() => {
    app.state.following = false;
    app.table.renderRows(Array.from({ length: 100 }, (_, i) => ({ id: i + 1, level: 'info', message: 'line ' + i })));
  })();
  const focused = get('logs').querySelector('tr.event-row[data-id="10"] .message-button')!;
  dom.activeElement = get('logs').querySelector('tr.event-row[data-id="10"] .message-button');
  get('viewport').scrollTop = 300;
  app.table.renderWindow();
  // Scrolling keeps rows that stay in the window, so the same button is refocused.
  const kept = get('logs').querySelector('tr.event-row[data-id="10"] .message-button')!;
  assert.equal(kept, focused);
  assert.deepEqual(JSON.parse(JSON.stringify(kept.focusCalls)), [{ preventScroll: true }]);
  assert.equal(get('viewport').scrollTop, 300);
  // A refresh with new row data rebuilds rows; the new button for the same event takes focus.
  dom.activeElement = kept;
  app.table.renderRows(app.table.events.map((event) => ({ ...event })));
  const restored = get('logs').querySelector('tr.event-row[data-id="10"] .message-button')!;
  assert.notEqual(restored, focused);
  assert.deepEqual(JSON.parse(JSON.stringify(restored.focusCalls)), [{ preventScroll: true }]);
  assert.equal(get('viewport').scrollTop, 300);
});

test('scrolling builds only the rows entering the window and keeps the others in place', () => {
  const { get, app } = viewer();
  app.state.newestFirst = false; // terminal order: these rows are laid out oldest first
  app.state.following = false;
  get('viewport').scrollTop = 0;
  app.table.renderRows(Array.from({ length: 1000 }, (_, i) => ({ id: i + 1, level: 'info', message: 'line ' + i })));
  const before = new Map(
    get('logs')
      .querySelectorAll('.event-row')
      .map((row) => [row.dataset.id, row]),
  );
  get('viewport').scrollTop = 300;
  app.table.renderWindow();
  const children = get('logs').children;
  const after = get('logs').querySelectorAll('.event-row');
  assert.equal(children[0].className, 'virtual-spacer');
  assert.equal(children.at(-1)!.className, 'virtual-spacer');
  assert.deepEqual(
    after.map((row) => Number(row.dataset.id)),
    Array.from({ length: after.length }, (_, i) => Number(after[0].dataset.id) + i),
  );
  assert.equal(after.filter((row) => before.get(row.dataset.id) !== row).length, 2, 'two rows scrolled into view');
  // A refresh that keeps the same row data keeps the rows; new data rebuilds them.
  const current = get('logs').querySelectorAll('.event-row');
  app.table.renderRows([...app.table.events]);
  assert.deepEqual(get('logs').querySelectorAll('.event-row'), current);
  app.table.renderRows(app.table.events.map((event) => ({ ...event })));
  assert.ok(
    get('logs')
      .querySelectorAll('.event-row')
      .every((row, index) => current[index] !== row),
  );
});

test('keyboard navigation skips a collapsed Source column without measuring cells', () => {
  const { get, app, dom } = viewer();
  get('eventColumns').children.find((col) => col.dataset.column === 'base:source')!.style.visibility = 'collapse';
  const measure = Element.prototype.getBoundingClientRect;
  let measured = 0;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.dataset.column) measured++;
    return measure.call(this);
  };
  try {
    app.table.renderRows([
      { id: 1, level: 'info', message: 'first' },
      { id: 2, level: 'info', message: 'second' },
    ]);
  } finally {
    Element.prototype.getBoundingClientRect = measure;
  }
  assert.equal(measured, 0, 'a refresh does not force layout per cell');
  const cells = get('logs').querySelectorAll('.event-row')[0].children;
  const message = cells.find((cell) => cell.dataset.column === 'base:message')!;
  const source = cells.find((cell) => cell.dataset.column === 'base:source')!;
  message.focus();
  get('logs').listeners.get('keydown')!({ target: message, key: 'ArrowRight', preventDefault() {} });
  assert.equal(dom.activeElement, message, 'the collapsed Source cell is not a stop');
  assert.equal(source.tabIndex, -1);
});

test('Columns exposes additional payload fields and requests their values when selected', () => {
  const { get, receive, messages, app } = viewer();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 100,
    total: 100,
    retained: 100,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    columns: ['service'],
    columnFields: ['service', 'custom.jobId', 'attempt'],
    fields: ['service', 'custom.jobId', 'attempt'],
  });
  const custom = get('fieldList').children.find((row) => row.dataset.field === 'custom.jobId')!;
  assert.ok(custom);
  const checkbox = custom.children[0] as Element & { checked: boolean };
  assert.equal(checkbox.checked, false);
  checkbox.checked = true;
  checkbox.listeners.get('change')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1)?.columns)), ['service', 'custom.jobId']);
  assert.equal(app.table.currentColumns.includes('custom.jobId'), true);
  const updated = get('fieldList').children.find((row) => row.dataset.field === 'custom.jobId')!
    .children[0] as Element & { checked: boolean };
  assert.equal(updated.checked, true);
  updated.checked = false;
  updated.listeners.get('change')!();
  assert.equal(app.table.currentColumns.includes('custom.jobId'), false);
});

test('checking a column keeps its position in the Columns picker', () => {
  const { get, receive } = viewer();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 100,
    total: 100,
    retained: 100,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    columns: ['service'],
    columnFields: ['service', 'custom.jobId', 'attempt'],
    fields: ['service', 'custom.jobId', 'attempt'],
  });
  const fields = () => get('fieldList').children.map((row) => row.dataset.field);
  assert.deepEqual(JSON.parse(JSON.stringify(fields())), ['service', 'custom.jobId', 'attempt']);

  const attempt = get('fieldList').children.find((row) => row.dataset.field === 'attempt')!;
  const checkbox = attempt.children[0] as Element & { checked: boolean };
  checkbox.checked = true;
  checkbox.listeners.get('change')!();

  assert.deepEqual(JSON.parse(JSON.stringify(fields())), ['service', 'custom.jobId', 'attempt']);
});

test('Columns All and None apply to every field offered by the picker', () => {
  const { get, app, receive } = viewer();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 100,
    total: 100,
    retained: 100,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    columns: ['service'],
    columnFields: ['service', 'custom.jobId', 'attempt'],
    fields: ['service', 'custom.jobId', 'attempt'],
  });
  get('fieldsAll').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(app.table.currentColumns)), ['service', 'custom.jobId', 'attempt']);
  get('fieldsNone').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(app.table.currentColumns)), []);
});

test('Clear immediately removes payload fields from the Columns picker', () => {
  const { get, receive } = viewer();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 100,
    total: 100,
    retained: 100,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    columns: ['service'],
    columnFields: ['service', 'custom.jobId'],
    fields: ['service', 'custom.jobId'],
  });
  assert.equal(get('fieldList').children.length, 2);

  get('clear').listeners.get('click')!();

  assert.equal(
    get('fieldList').children.some((row) => row.dataset.field),
    false,
  );
});

test('Clear ignores an in-flight pre-clear snapshot so it cannot restore Columns fields', () => {
  const { app, get, messages, receive } = viewer();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 100,
    total: 100,
    retained: 100,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    columns: ['service'],
    columnFields: ['service'],
    fields: ['service'],
  });
  app.bridge.request();
  get('clear').listeners.get('click')!();

  receive({
    type: 'snapshot',
    generation: 1,
    newest: 100,
    total: 100,
    retained: 100,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    columns: ['service'],
    columnFields: ['service'],
    fields: ['service'],
  });

  assert.equal(
    get('fieldList').children.some((row) => row.dataset.field),
    false,
  );
  assert.equal(messages.at(-1)?.type, 'snapshot', 'the queued post-clear snapshot is requested');

  receive({
    type: 'snapshot',
    generation: 2,
    newest: 100,
    total: 0,
    retained: 0,
    discarded: 0,
    bytes: 0,
    maxBytes: 10000,
    columns: [],
    columnFields: [],
    fields: [],
  });
  assert.equal(
    get('fieldList').children.some((row) => row.dataset.field),
    false,
  );
});

test('a click anywhere in a row opens it, but not on another control or after selecting text', () => {
  const { get, app, runtime } = viewer();
  const row = eventRow(get, 42);
  const click = (matches: Record<string, Element | undefined>) =>
    get('logs').listeners.get('click')!({ target: { closest: (wanted: string) => matches[wanted] } });
  click({ 'button, a, input, select, textarea': row });
  assert.equal(app.state.selected, undefined, 'a control in the row keeps its own click');
  const selection = { isCollapsed: false };
  (runtime.window as { getSelection?: () => typeof selection }).getSelection = () => selection;
  click({ 'tr.event-row': row });
  assert.equal(app.state.selected, undefined, 'selecting text to copy does not open the row');
  selection.isCollapsed = true;
  click({ 'tr.event-row': row });
  assert.equal(app.state.selected, 42, 'a click on its time, level, or a field opens it');
});

test('the selected row is marked, and choosing it again clears the mark', () => {
  const { get, app } = viewer();
  app.table.renderRows([
    { id: 1, level: 'info', message: 'one' },
    { id: 2, level: 'info', message: 'two' },
  ]);
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 2)));
  const marked = eventRow(get, 2);
  assert.equal(marked.classList.contains('selected'), true);
  const button = rowButton(get, 2);
  assert.equal(button.attributes['aria-pressed'], 'true', 'the message is a toggle for the inspector');
  assert.equal(button.attributes['aria-controls'], 'inspector');
  assert.equal(eventRow(get, 1).classList.contains('selected'), false);
  assert.equal(rowButton(get, 1).attributes['aria-pressed'], 'false');
  // Another row takes the mark, and the rows are kept rather than rebuilt.
  const rows = [eventRow(get, 1), eventRow(get, 2)];
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 1)));
  assert.equal(eventRow(get, 1).classList.contains('selected'), true);
  assert.equal(eventRow(get, 2).classList.contains('selected'), false);
  assert.equal(rowButton(get, 1).attributes['aria-pressed'], 'true');
  assert.equal(rowButton(get, 2).attributes['aria-pressed'], 'false');
  assert.equal(eventRow(get, 1), rows[0], 'selecting moves the mark without rebuilding the rows');
  assert.equal(eventRow(get, 2), rows[1]);
  assert.equal(get('inspectorTitle').textContent, 'one');
  // The same row again closes it.
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 1)));
  assert.equal(eventRow(get, 1).classList.contains('selected'), false);
  assert.equal(rowButton(get, 1).attributes['aria-pressed'], 'false');
  assert.equal(app.state.selected, undefined);
});

test('with an event open, ArrowDown and ArrowUp on a row select the next and previous row in display order', () => {
  const { get, app, dom } = viewer();
  app.table.renderRows(Array.from({ length: 4 }, (_, i) => ({ id: i + 1, level: 'info', message: `line ${i + 1}` })));
  const order = () =>
    get('logs')
      .querySelectorAll('.event-row')
      .map((row) => Number(row.dataset.id));
  const [first, second, third] = order();
  const key = (name: string, id: number) => {
    let prevented = false;
    get('logs').listeners.get('keydown')!({
      key: name,
      target: rowButton(get, id),
      preventDefault() {
        prevented = true;
      },
    });
    return prevented;
  };
  assert.equal(key('ArrowDown', first), false, 'nothing happens while no event is open');
  assert.equal(app.state.selected, undefined);
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, second)));
  assert.equal(key('ArrowDown', second), true);
  assert.equal(app.state.selected, third);
  assert.equal(get('inspectorTitle').textContent, `line ${third}`);
  assert.equal(dom.activeElement, rowButton(get, third), 'focus follows the selection');
  assert.equal(key('ArrowUp', third), true);
  assert.equal(app.state.selected, second);
  key('ArrowUp', second);
  assert.equal(app.state.selected, first);
  assert.equal(key('ArrowUp', first), false, 'the first row has no row above it');
  assert.equal(app.state.selected, first);
  const last = order().at(-1)!;
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, last)));
  assert.equal(key('ArrowDown', last), false);
  assert.equal(app.state.selected, last);
});

test('the table controller selects an event, reports its details, and finds neighbours', () => {
  const { app, messages } = viewer();
  app.table.renderRows([
    { id: 1, level: 'info', message: 'one' },
    { id: 2, level: 'warn', message: 'two' },
  ]);
  assert.equal(app.table.selectedEvent(), undefined);
  assert.equal(app.table.neighbor(1), undefined, 'no neighbour without a selection');
  assert.equal(app.table.select(1), true);
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'details', id: 1 });
  assert.equal(app.table.selectedEvent()?.message, 'one');
  const sent = messages.length;
  assert.equal(app.table.select(1), false, 'choosing it again clears it');
  assert.equal(messages.length, sent, 'closing asks the host for nothing');
  assert.equal(app.table.selectedEvent(), undefined);
  app.table.select(2);
  assert.equal(app.table.receiveDetails({ type: 'details', id: 2, text: 'x', exceptions: [] } as never), true);
  assert.equal(app.table.receiveDetails({ type: 'details', id: 1, text: 'x', exceptions: [] } as never), false);
  app.table.clearSelection();
  assert.equal(app.state.selected, undefined);
  assert.equal(app.table.selectedEvent(), undefined);
  assert.equal(app.table.receiveDetails({ type: 'details', id: 2, text: 'x', exceptions: [] } as never), false);
});

test('automatic columns settle after the first useful schema while later fields remain opt-in', () => {
  const { app, get } = viewer();
  app.state.columnFields = ['service', 'status'];
  app.table.resetAutomaticColumns();
  app.table.updateColumns(['service'], true);
  app.table.lockAutomaticColumns();
  app.table.updateColumns(['service', 'status'], true);
  assert.deepEqual(JSON.parse(JSON.stringify(app.table.currentColumns)), ['service']);
  assert.ok(get('fieldList').children.some((row) => row.dataset.field === 'status'));
});

test('an empty snapshot does not lock automatic columns before structured logs arrive', () => {
  const { app, receive } = viewer();
  app.table.resetAutomaticColumns();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 100,
    total: 100,
    retained: 100,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    columns: [],
    columnFields: [],
    fields: [],
    events: [],
    page: 0,
    pages: 1,
    matched: 0,
  });
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 101,
    total: 101,
    retained: 101,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    columns: ['service'],
    columnFields: ['service'],
    fields: ['service'],
    events: [{ id: 101, level: 'info', message: 'ready', fields: { service: 'api' } }],
    page: 0,
    pages: 1,
    matched: 1,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(app.table.currentColumns)), ['service']);
});

test('a field named like an object property stays empty on events without it', () => {
  const { get, receive } = viewer();
  receive({
    ...railSnapshot,
    generation: 1,
    events: [
      { id: 1, level: 'info', message: 'with', fields: { constructor: 'kept' } },
      { id: 2, level: 'info', message: 'without', fields: {} },
    ],
    columns: ['constructor'],
    columnFields: ['constructor'],
    matched: 2,
  });
  const text = (id: number) =>
    get('logs')
      .querySelectorAll('.event-row')
      .find((row) => row.dataset.id === String(id))!
      .children.find((cell) => cell.dataset.column === 'field:constructor')!.textContent;
  assert.equal(text(1), 'kept');
  assert.equal(text(2), '');
});

const repeatedSnapshot = (receive: (message: Record<string, unknown>) => void) =>
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 6,
    status: 'Running',
    running: true,
    total: 6,
    retained: 6,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    truncated: 0,
    events: [
      { id: 1, level: 'info', message: 'start', timestampMs: 1000, serverId: 'api', stream: 'stdout' },
      { id: 2, level: 'info', message: 'GET /health 200', timestampMs: 1500, serverId: 'api', stream: 'stdout' },
      { id: 3, level: 'info', message: 'GET /health 200', timestampMs: 1600, serverId: 'api', stream: 'stdout' },
      { id: 4, level: 'info', message: 'GET /health 200', timestampMs: 1700, serverId: 'api', stream: 'stdout' },
      { id: 5, level: 'warn', message: 'slow', timestampMs: 4700, serverId: 'api', stream: 'stdout' },
    ],
    columns: [],
    page: 0,
    pages: 1,
    matched: 5,
  });

test('repeated lines fold into one row with a count, and the inspector shows each of them', () => {
  const { get, app, receive } = viewer();
  repeatedSnapshot(receive);
  const ids = () =>
    get('logs')
      .querySelectorAll('.event-row')
      .map((row) => Number(row.dataset.id));
  assert.deepEqual(ids(), [5, 4, 1]);
  const folded = get('logs')
    .querySelectorAll('.event-row')
    .find((row) => row.dataset.id === '4')!;
  assert.equal(folded.querySelector('.row-repeat')?.textContent, '×3');
  assert.deepEqual(app.table.repeatOf(4)?.count, 3);
  // Arrow keys move between the rows shown.
  assert.equal(app.table.neighbor(1, 5)?.id, 4);
  app.table.expandRepeat(4);
  assert.deepEqual(ids(), [5, 4, 3, 2, 1]);
  assert.equal(app.table.repeatOf(4), undefined);
  // Turning the option off shows every row, and is remembered.
  app.state.expandedRepeats.clear();
  app.table.renderRows(app.table.events);
  assert.deepEqual(ids(), [5, 4, 1]);
  get('collapseRepeats').checked = false;
  get('collapseRepeats').listeners.get('change')!();
  assert.deepEqual(ids(), [5, 4, 3, 2, 1]);
  assert.equal(app.state.persist('').keepRepeats, true);
});

test('the open row stays when another copy of its line arrives', () => {
  const { get, app, receive } = viewer();
  repeatedSnapshot(receive);
  app.table.select(4);
  const events = [
    ...app.table.events,
    { id: 6, level: 'info', message: 'GET /health 200', timestampMs: 4800, serverId: 'api', stream: 'stdout' },
  ].filter((event) => event.id !== 5);
  app.table.renderRows(events);
  const row = get('logs')
    .querySelectorAll('.event-row')
    .find((each) => each.dataset.id === '4')!;
  assert.equal(row.querySelector('.row-repeat')?.textContent, '×4');
  assert.equal(row.classList.contains('selected'), true);
  assert.equal(app.table.neighbor(1)?.id, 1, 'the arrow keys go on from it');
});

test('Since previous adds a column after the time with each row’s gap', () => {
  const { get, app, receive } = viewer();
  repeatedSnapshot(receive);
  const columns = () => get('head-row').children.map((header) => header.dataset.column);
  assert.equal(columns().includes('base:since'), false);
  get('showSince').checked = true;
  get('showSince').listeners.get('change')!();
  assert.deepEqual(columns().slice(0, 2), ['base:time', 'base:since']);
  const header = get('head-row').children[1];
  assert.equal(header.querySelector('.column-label')!.textContent, 'Since', 'a short header that fits its width');
  assert.equal(header.querySelector('.column-sort')!.title, 'Sort by Since previous');
  const since = (id: number) =>
    get('logs')
      .querySelectorAll('.event-row')
      .find((row) => row.dataset.id === String(id))!
      .children.find((cell) => cell.dataset.column === 'base:since')!;
  assert.equal(since(4).textContent, '+500 ms', 'a folded run follows the row before its first');
  assert.equal(since(5).textContent, '+3 s');
  assert.match(since(5).className, /since-gap/);
  assert.equal(since(1).textContent, '');
  assert.equal(app.state.persist('').showSince, true);
  get('showSince').checked = false;
  get('showSince').listeners.get('change')!();
  assert.equal(columns().includes('base:since'), false);
});
