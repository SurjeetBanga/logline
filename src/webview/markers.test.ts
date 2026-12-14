import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Marker } from '../core/markers';
import type { RowEvent } from '../protocol/messages';
import { viewer } from '../test/webview-harness';

const rows: RowEvent[] = [100, 200, 300].map((timestampMs, index) => ({
  id: index + 1,
  level: 'info',
  message: `m${index}`,
  timestamp: '',
  timestampMs,
  stream: '',
}));
const marker: Marker = { id: 7, at: 250, label: 'Saved checkout.ts' };
/** What the table draws, by id: rows by their event id, markers as `m` and theirs. */
const drawn = (get: (id: string) => any) =>
  get('logs')
    .children.filter((row: any) => row.dataset.id !== undefined || row.dataset.marker !== undefined)
    .map((row: any) => (row.dataset.marker !== undefined ? `m${row.dataset.marker}` : Number(row.dataset.id)));

const snapshot = (events: RowEvent[], markers: Marker[] | undefined, extra: Record<string, unknown> = {}) => ({
  type: 'snapshot',
  generation: 1,
  newest: 3,
  total: events.length,
  retained: events.length,
  discarded: 0,
  bytes: 0,
  maxBytes: 1,
  truncated: 0,
  events,
  columns: [],
  page: 0,
  pages: 1,
  matched: events.length,
  ...(markers ? { markers } : {}),
  ...extra,
});

test('a marker is drawn between the rows it falls between, labelled with its time, and is gone with the snapshot that drops it', () => {
  const { get, receive, flushFrames } = viewer();
  receive(snapshot(rows, [marker], { newestFirst: false }));
  flushFrames();
  assert.deepEqual(drawn(get), [1, 2, 'm7', 3]);
  const row = get('logs').children.find((item: any) => item.dataset.marker === '7');
  assert.match(row!.querySelector('.marker-label')!.textContent, / · Saved checkout\.ts$/);
  receive(snapshot(rows, [marker], { newestFirst: false }));
  flushFrames();
  assert.deepEqual(drawn(get), [1, 2, 'm7', 3], 'the same markers change nothing');
  receive(snapshot(rows, undefined, { newestFirst: false }));
  flushFrames();
  assert.deepEqual(drawn(get), [1, 2, 3]);
});

test('a marker is placed among newest-first rows, and not in a view sorted by a column', () => {
  const { get, receive, flushFrames, app } = viewer();
  receive(snapshot(rows, [marker], { newestFirst: true }));
  flushFrames();
  assert.deepEqual(drawn(get), [3, 'm7', 2, 1]);
  app.state.selectedSort = 'message';
  app.table.renderRows(rows);
  flushFrames();
  assert.deepEqual(drawn(get), [1, 2, 3]);
});

test('Add marker and the m key ask the host for one; m with a modifier does not', () => {
  const { get, messages } = viewer();
  const added = () => messages.filter((message) => message.type === 'addMarker').length;
  get('addMarker').listeners.get('click')!();
  assert.equal(added(), 1);
  const press = (init: Record<string, unknown>) =>
    get('logs').listeners.get('keydown')!({ target: { closest: () => null }, preventDefault() {}, ...init });
  press({ key: 'm' });
  assert.equal(added(), 2);
  press({ key: 'm', ctrlKey: true });
  press({ key: 'x' });
  assert.equal(added(), 2);
  assert.deepEqual(
    messages.filter((message) => message.type === 'panelAction').map((message) => message.action),
    ['marker_add', 'marker_add'],
    'each is counted',
  );
});

test('right-clicking a marker offers Remove marker, which asks the host, and Show logs after this, which filters', () => {
  const { get, receive, flushFrames, messages } = viewer({ query: 'level:error' });
  receive(snapshot(rows, [marker]));
  flushFrames();
  const row = get('logs').children.find((item: any) => item.dataset.marker === '7');
  const open = () =>
    get('logs').listeners.get('contextmenu')!({
      target: { closest: (selector: string) => (selector === 'tr.marker-row' ? row : null) },
      clientX: 10,
      clientY: 10,
      preventDefault() {},
    });
  open();
  assert.equal(get('markerMenu').hidden, false);
  get('markerAfter').listeners.get('click')!();
  assert.equal(get('markerMenu').hidden, true);
  assert.equal(get('search').value, `level:error timestamp:[${new Date(250).toISOString()} TO *]`);
  assert.ok(messages.some((message) => message.type === 'panelAction' && message.action === 'marker_logs_after'));
  open();
  get('markerRemove').listeners.get('click')!();
  assert.deepEqual(
    messages.filter((message) => message.type === 'removeMarker').map((message) => message.id),
    [7],
  );
});
