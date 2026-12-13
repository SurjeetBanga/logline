import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventRow, rowButton, sent, viewer, type Element } from '../../test/webview-harness';
import { errorRow } from './rows';

const event = (id: number, level: string, extra: Record<string, unknown> = {}) => ({
  id,
  message: `event ${id}`,
  level,
  timestamp: '12:01',
  stream: 'stdout',
  ...extra,
});

function panel() {
  const harness = viewer();
  harness.receive({
    type: 'snapshot',
    generation: 1,
    newest: 4,
    total: 4,
    retained: 4,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    truncated: 0,
    events: [event(1, 'error'), event(2, 'info'), event(3, 'info', { fields: { status: 503 } }), event(4, 'debug')],
    columns: [],
    page: 0,
    pages: 1,
    matched: 4,
  });
  const { get } = harness;
  // A click on a row's message, with the keys held.
  const click = (id: number, keys: Partial<Record<'shiftKey' | 'metaKey' | 'ctrlKey', boolean>> = {}) => {
    const button = rowButton(get, id);
    get('logs').listeners.get('click')!({
      ...keys,
      target: { closest: (wanted: string) => (wanted === '.message-button' ? button : undefined) },
    });
  };
  const picked = () =>
    get('logs')
      .querySelectorAll('.event-row')
      .filter((row) => row.classList.contains('picked'))
      .map((row) => Number(row.dataset.id))
      .sort((a, b) => a - b);
  const bar = get('logsView').children.find((child) => child.className === 'pick-bar')!;
  return { ...harness, click, picked, bar };
}

test('an error row, by level or by a 5xx status, has Fix, which hands it to an agent from the row', () => {
  const { get, messages } = panel();
  assert.equal(errorRow(event(1, 'FATAL') as never), true);
  assert.equal(errorRow(event(1, 'warn', { fields: { statusCode: '404' } }) as never), false);
  const slot = (id: number) => eventRow(get, id).querySelector('.row-quick')!;
  assert.deepEqual(
    [1, 2, 3].map((id) => slot(id).classList.contains('has-fix')),
    [true, false, true],
  );
  const row = eventRow(get, 1);
  get('logs').listeners.get('focusin')!({ target: { closest: () => row } });
  const fix = slot(1).children[0];
  assert.equal(fix.textContent, '✦ Fix');
  assert.notEqual(fix.tabIndex, -1, 'reached with Tab from the row');
  get('logs').listeners.get('click')!({
    target: { closest: (wanted: string) => (wanted === '.row-icon, .row-action' ? fix : undefined) },
  });
  assert.deepEqual(sent(messages).at(-1), { type: 'investigate', id: 1, from: 'row' });
  get('logs').listeners.get('pointerover')!({ target: { closest: () => eventRow(get, 2) } });
  assert.ok(
    slot(2).children.every((button: Element) => !button.classList.contains('row-fix-button')),
    'no Fix on other rows',
  );
});

test('Cmd and Shift click pick rows, a bar sends or copies them, and a plain click or Escape clears them', () => {
  const { get, messages, click, picked, bar } = panel();
  assert.equal(bar.hidden, true);
  click(2, { metaKey: true });
  assert.deepEqual(picked(), [2]);
  assert.ok(!sent(messages).some((message) => message.type === 'details'), 'a picked row does not open');
  assert.equal(bar.hidden, false);
  assert.equal(bar.children[0].textContent, '1 selected');
  click(4, { shiftKey: true });
  assert.deepEqual(picked(), [2, 3, 4]);
  assert.equal(bar.children[0].textContent, '3 selected');
  click(3, { ctrlKey: true });
  assert.deepEqual(picked(), [2, 4], 'Ctrl click takes a row out again');
  bar.children[1].listeners.get('click')!();
  assert.deepEqual(sent(messages).at(-1), { type: 'sendEvents', ids: [2, 4] });
  bar.children[2].listeners.get('click')!();
  assert.deepEqual(sent(messages).at(-1), { type: 'copyEvents', ids: [2, 4] });

  click(1);
  assert.deepEqual(picked(), [], 'a plain click clears the pick');
  assert.deepEqual(sent(messages).at(-1), { type: 'details', id: 1 }, 'and opens the row as before');
  assert.equal(bar.hidden, true);

  const keydown = (id: number, key: string, shiftKey = false) => {
    const row = eventRow(get, id);
    get('logs').listeners.get('keydown')!({
      key,
      shiftKey,
      preventDefault() {},
      target: { closest: (wanted: string) => (wanted === 'tr.event-row' ? row : undefined) },
    });
  };
  // The newest row is shown first: up is to a later one.
  keydown(2, 'ArrowUp', true);
  assert.deepEqual(picked(), [1, 2, 3], 'Shift+Up extends from the open row');
  assert.deepEqual(rowButton(get, 3).focusCalls.length, 1, 'and moves to the next row');
  keydown(3, 'ArrowUp', true);
  assert.deepEqual(picked(), [1, 2, 3, 4]);
  keydown(3, 'Escape');
  assert.deepEqual(picked(), []);
  click(2, { metaKey: true });
  bar.children[3].listeners.get('click')!();
  assert.deepEqual(picked(), [], 'the bar clears it too');
});
