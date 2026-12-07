import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Element, clickOn, eventRow, rowButton, viewer } from '../test/webview-harness';
import { parsePins, PINS_MAX } from './pins';

const events = [
  {
    id: 42,
    message: 'timeout',
    level: 'error',
    timestamp: '12:00',
    timestampMs: 1000,
    stream: 'stderr',
    serverId: 'api',
  },
  { id: 43, message: 'x'.repeat(300), level: 'info', timestamp: '12:01', timestampMs: 2000, stream: 'stdout' },
];
const open = (t: ReturnType<typeof viewer>, id: number) =>
  t.get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(t.get, id)));
const pinButton = (t: ReturnType<typeof viewer>) => t.get('inspectorBody').querySelector('.pin-button')!;
const press = (t: ReturnType<typeof viewer>, id: number, init: Record<string, unknown> = {}) =>
  t.get('logs').listeners.get('keydown')!({ key: 'p', target: rowButton(t.get, id), ...init });
const entries = (t: ReturnType<typeof viewer>) => t.get('pinList').children;

test('saved pins are checked: bad entries, repeats, and more than fifty are dropped, and messages are cut', () => {
  const pins = parsePins([
    { id: 1, time: 5, level: 'info', message: 'a', server: 's' },
    { id: 1, level: 'info', message: 'again' },
    { id: 'x', level: 'info', message: 'b' },
    { id: 2, level: 3, message: 'b' },
    { id: 3, level: 'warn', message: 'm'.repeat(500), time: Infinity },
    null,
    ...Array.from({ length: 60 }, (_, index) => ({ id: 100 + index, level: 'info', message: 'n' })),
  ]);
  assert.equal(pins.length, PINS_MAX);
  assert.deepEqual(pins[0], { id: 1, time: 5, level: 'info', message: 'a', server: 's' });
  assert.equal(pins[1].message.length, 200);
  assert.equal(pins[1].time, undefined);
  assert.deepEqual(parsePins(undefined), []);
});

test('the inspector pins the open event and unpins it, and the table marks it', () => {
  const t = viewer({}, { snapshot: { events } });
  const { get, app, savedStates, messages } = t;
  const counted = () => messages.filter((message) => message.type === 'panelAction').map((message) => message.action);
  assert.equal(get('pinStrip').hidden, true, 'no strip without pins');
  open(t, 42);
  assert.equal(pinButton(t).querySelector('.event-action-label')?.textContent, 'Pin');
  assert.equal(pinButton(t).attributes['aria-pressed'], 'false');
  get('inspectorBody').listeners.get('click')!(clickOn('.pin-button', pinButton(t)));
  assert.deepEqual(app.state.pins, [{ id: 42, time: 1000, level: 'error', message: 'timeout', server: 'api' }]);
  assert.deepEqual(savedStates.at(-1)?.pins, app.state.pins);
  assert.equal(pinButton(t).querySelector('.event-action-label')?.textContent, 'Unpin');
  assert.equal(pinButton(t).attributes['aria-pressed'], 'true');
  assert.equal(get('pinStrip').hidden, false);
  assert.equal(get('pinToggle').textContent, 'Pinned (1)');
  assert.deepEqual(counted(), ['pin_event'], 'pinning is counted, by name only');
  const mark = eventRow(get, 42).querySelector('.row-pin')!;
  assert.equal(mark.attributes['aria-label'], 'Pinned');
  assert.equal(eventRow(get, 43).querySelector('.row-pin'), undefined);
  get('inspectorBody').listeners.get('click')!(clickOn('.pin-button', pinButton(t)));
  assert.equal(app.state.pins.length, 0);
  assert.equal(savedStates.at(-1)?.pins, undefined);
  assert.equal(get('pinStrip').hidden, true);
  assert.equal(eventRow(get, 42).querySelector('.row-pin'), undefined);
  assert.deepEqual(counted(), ['pin_event'], 'unpinning is not counted');
});

test('p on a row pins it and unpins it, and other keys do not', () => {
  const t = viewer({}, { snapshot: { events } });
  press(t, 43, { ctrlKey: true });
  press(t, 43, { shiftKey: true });
  assert.equal(t.app.state.pins.length, 0);
  press(t, 43);
  assert.equal(t.app.state.pins[0].id, 43);
  assert.equal(t.app.state.pins[0].message.length, 200, 'the message is cut');
  press(t, 43);
  assert.equal(t.app.state.pins.length, 0);
  t.get('logs').listeners.get('keydown')!({ key: 'p', target: { closest: () => undefined } });
  assert.equal(t.app.state.pins.length, 0, 'not on a row');
});

test('pinning keeps the open event, and its button follows', () => {
  const t = viewer({}, { snapshot: { events } });
  open(t, 42);
  press(t, 42);
  assert.equal(t.app.state.selected, 42);
  assert.equal(pinButton(t).querySelector('.event-action-label')?.textContent, 'Unpin');
});

test('the strip lists pins one line each, opens one like a click on its row, and unpins with its button', () => {
  const saved = {
    pins: [
      { id: 42, time: 1000, level: 'error', message: 'timeout' },
      { id: 7, level: 'info', message: 'gone from this page' },
    ],
  };
  const t = viewer(saved, { snapshot: { events } });
  const { get, app, messages } = t;
  assert.equal(get('pinStrip').hidden, false);
  assert.equal(get('pinToggle').textContent, 'Pinned (2)');
  assert.equal(entries(t).length, 2);
  assert.match(entries(t)[0].children[0].textContent, / · error · timeout$/);
  assert.equal(entries(t)[1].children[0].textContent, 'info · gone from this page');
  assert.equal(eventRow(get, 42).querySelector('.row-pin') !== undefined, true, 'restored pins mark their rows');
  const list = get('pinList');
  list.listeners.get('click')!(clickOn('.pin-open', entries(t)[1].children[0]));
  assert.equal(app.state.selected, 7, 'an event off the page opens too');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'details', id: 7 });
  list.listeners.get('click')!(clickOn('.pin-open', entries(t)[1].children[0]));
  assert.equal(app.state.selected, 7, 'the open one stays open');
  list.listeners.get('click')!(clickOn('.pin-remove', entries(t)[0].children[1]));
  assert.deepEqual(
    app.state.pins.map((pin) => pin.id),
    [7],
  );
  assert.equal(entries(t)[0].children[1].attributes['aria-label'], 'Unpin: gone from this page');
  list.listeners.get('click')!(clickOn('.nothing', new Element()));
  assert.equal(app.state.pins.length, 1);
});

test('the strip collapses by its heading and stays collapsed', () => {
  const t = viewer({ pins: [{ id: 42, level: 'error', message: 'timeout' }] }, { snapshot: { events } });
  const { get, app, savedStates } = t;
  assert.equal(get('pinList').hidden, false);
  assert.equal(get('pinToggle').attributes['aria-expanded'], 'true');
  get('pinToggle').listeners.get('click')!();
  assert.equal(get('pinList').hidden, true);
  assert.equal(get('pinToggle').attributes['aria-expanded'], 'false');
  assert.equal(savedStates.at(-1)?.pinsCollapsed, true);
  assert.equal(app.state.pinsCollapsed, true);
  assert.equal(
    viewer({ pinsCollapsed: true, pins: [{ id: 1, level: 'info', message: 'a' }] }).get('pinList').hidden,
    true,
  );
  get('pinToggle').listeners.get('click')!();
  assert.equal(savedStates.at(-1)?.pinsCollapsed, undefined);
});

test('pins survive a different filter, and clear with the logs', () => {
  const t = viewer({ pins: [{ id: 42, level: 'error', message: 'timeout' }] }, { snapshot: { events } });
  const { get, app, receive } = t;
  app.state.page = 1;
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 101,
    total: 0,
    retained: 0,
    discarded: 0,
    bytes: 0,
    maxBytes: 10000,
    truncated: 0,
    events: [],
    columns: [],
    page: 0,
    pages: 1,
    matched: 0,
  });
  assert.equal(app.state.pins.length, 1, 'rows leaving the page do not unpin them');
  receive({
    type: 'snapshot',
    generation: 2,
    newest: 0,
    total: 0,
    retained: 0,
    discarded: 0,
    bytes: 0,
    maxBytes: 10000,
    truncated: 0,
    events: [],
    columns: [],
    page: 0,
    pages: 1,
    matched: 0,
  });
  assert.equal(app.state.pins.length, 0);
  assert.equal(get('pinStrip').hidden, true);
});

test('a pinned event the logs no longer hold is unpinned when it is opened', () => {
  const t = viewer({ pins: [{ id: 7, level: 'info', message: 'old' }] }, { snapshot: { events } });
  t.receive({ type: 'details', id: 7, missing: true, exceptions: [] });
  assert.equal(t.app.state.pins.length, 0);
  const other = viewer({ pins: [{ id: 7, level: 'info', message: 'old' }] }, { snapshot: { events } });
  other.receive({ type: 'details', target: 'context', id: 7, missing: true, exceptions: [] });
  assert.equal(other.app.state.pins.length, 1, 'a context lookup says nothing about the pin');
});

test('only fifty events can be pinned: the button says so and the key does nothing more', () => {
  const pins = Array.from({ length: PINS_MAX }, (_, index) => ({ id: 1000 + index, level: 'info', message: 'm' }));
  const t = viewer({ pins }, { snapshot: { events } });
  open(t, 42);
  assert.equal(pinButton(t).attributes['aria-disabled'], 'true');
  assert.match(pinButton(t).title, /At most 50/);
  t.get('inspectorBody').listeners.get('click')!(clickOn('.pin-button', pinButton(t)));
  press(t, 42);
  assert.equal(t.app.state.pins.length, PINS_MAX);
});
