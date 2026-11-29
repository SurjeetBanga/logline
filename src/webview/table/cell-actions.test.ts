import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Element, viewer } from '../../test/webview-harness';

test('right-clicking a table value offers an additional field-value filter', () => {
  const { get, messages } = viewer();
  const row = get('logs')
    .querySelectorAll('.event-row')
    .find((row) => String(row.dataset.id) === '42')!;
  const levelCell = row.children.find((cell) => cell.dataset.column === 'base:level')!;
  let prevented = false;
  get('logs').listeners.get('contextmenu')!({
    target: levelCell,
    clientX: 20,
    clientY: 20,
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(get('cellFilterMenu').hidden, false);
  assert.equal(get('cellFilterLabel').textContent, 'level: "error"');
  get('cellFilterInclude').listeners.get('click')!();
  assert.equal(get('search').value, 'timeout level:"error"');
  assert.equal(messages.at(-1)?.type, 'snapshot');
  assert.equal(messages.at(-1)?.query, 'timeout level:"error"');
});

test('Exclude saves the narrowed query and preserves scope while the event stays selected', () => {
  const { get, app, messages, savedStates, timers, receive } = viewer();
  get('search').value = 'service:api OR service:worker';
  get('search').listeners.get('input')!();
  assert.equal(timers.size, 2);
  app.table.select(42);
  app.state.page = 1;
  const row = get('logs').querySelectorAll('.event-row')[0];
  const cell = row.children.find((cell) => cell.dataset.column === 'base:level')!;
  get('logs').listeners.get('contextmenu')!({ target: cell, clientX: 20, clientY: 20, preventDefault() {} });
  get('cellFilterExclude').listeners.get('click')!();
  const expected = 'service:api -level:"error" OR service:worker -level:"error"';
  assert.equal(get('search').value, expected);
  assert.equal(savedStates.at(-1)?.query, expected);
  assert.equal(messages.at(-1)?.query, expected);
  assert.equal(messages.at(-1)?.serverId, 'api');
  assert.deepEqual(Array.from(messages.at(-1)?.levels ?? []), ['error']);
  assert.equal(app.state.page, 0);
  assert.equal(app.state.selected, 42, 'filtering does not close the event');
  assert.equal(get('cellFilterMenu').hidden, true);
  assert.equal(timers.size, 0);
  assert.equal(get('fieldSuggestions').children.length, 0);
  receive({
    type: 'autocomplete',
    input: 'service:api OR service:worker',
    serverId: 'api',
    fields: ['service'],
    values: [],
  });
  assert.equal(get('fieldSuggestions').children.length, 0);
});

test('cell menu explains disabled actions and revalidates against the current search', () => {
  const { get, app, messages } = viewer();
  app.table.updateColumns(['bad-key', 'empty']);
  app.table.renderRows([{ id: 43, level: 'info', fields: { 'bad-key': 'x', empty: '' } }]);
  const open = (column: string) => {
    const cell = get('logs')
      .querySelectorAll('.event-row')[0]
      .children.find((cell) => cell.dataset.column === column)!;
    get('logs').listeners.get('contextmenu')!({ target: cell, clientX: 20, clientY: 20, preventDefault() {} });
  };
  for (const column of ['field:bad-key', 'field:empty', 'base:message']) {
    open(column);
    assert.equal(get('cellFilterInclude').disabled, true);
    assert.equal(get('cellFilterExclude').disabled, true);
    assert.match(get('cellFilterReason').textContent, column === 'field:bad-key' ? /field name/ : /no value/);
  }
  open('base:level');
  assert.equal(get('cellFilterInclude').disabled, false);
  get('search').value = 'x'.repeat(256);
  const count = messages.length;
  get('cellFilterInclude').listeners.get('click')!();
  assert.equal(messages.length, count);
  assert.equal(get('search').value, 'x'.repeat(256));
  assert.match(get('cellFilterReason').textContent, /256-character/);
  assert.equal(get('cellFilterInclude').disabled, true);
});

test('cell menu fits viewport edges and dismisses on outside click, scroll and row replacement', () => {
  const { get, app, dom, runtime } = viewer();
  runtime.window.innerWidth = 220;
  runtime.window.innerHeight = 150;
  get('cellFilterMenu').width = 180;
  get('cellFilterMenu').height = 120;
  const open = () => {
    const cell = get('logs').querySelectorAll('.event-row')[0].children[1];
    get('logs').listeners.get('contextmenu')!({ target: cell, clientX: 215, clientY: 145, preventDefault() {} });
  };
  open();
  assert.equal(get('cellFilterMenu').style.left, '32px');
  assert.equal(get('cellFilterMenu').style.top, '22px');
  dom.listeners.get('click')!({ target: get('search') });
  assert.equal(get('cellFilterMenu').hidden, true);
  open();
  dom.listeners.get('scroll')!({ target: get('viewport') });
  assert.equal(get('cellFilterMenu').hidden, true);
  open();
  app.table.renderRows([{ id: 99, level: 'info' }]);
  assert.equal(get('cellFilterMenu').hidden, true);
  assert.equal(dom.activeElement, get('logs').querySelectorAll('.event-row')[0].children[0]);
});

test('roving table focus opens keyboard actions, navigates them and restores focus on Escape', () => {
  const { get, app, dom } = viewer();
  app.state.newestFirst = false; // terminal order: these rows are laid out oldest first
  app.table.renderRows([
    { id: 42, level: 'error', message: 'timeout' },
    { id: 43, level: 'info' },
  ]);
  const rows = get('logs').querySelectorAll('.event-row');
  const all = rows.flatMap((row) => row.children);
  assert.equal(all.filter((cell) => cell.tabIndex === 0).length, 1);
  assert.equal(rows[0].children[0].tabIndex, 0);
  const key = (target: Element, key: string, shiftKey = false) => {
    get('logs').listeners.get('keydown')!({ target, key, shiftKey, preventDefault() {} });
  };
  rows[0].children[0].focus();
  key(rows[0].children[0], 'ArrowRight');
  assert.equal(dom.activeElement, rows[0].children[1]);
  key(rows[0].children[1], 'ArrowDown');
  assert.equal(dom.activeElement, rows[1].children[1]);
  key(rows[1].children[1], 'ArrowUp');
  assert.equal(dom.activeElement, rows[0].children[1]);
  key(rows[0].children[1], 'F10', true);
  assert.equal(dom.activeElement, get('cellFilterInclude'));
  get('cellFilterMenu').listeners.get('keydown')!({ key: 'ArrowDown', preventDefault() {} });
  assert.equal(dom.activeElement, get('cellFilterExclude'));
  dom.listeners.get('keydown')!({ key: 'Escape', preventDefault() {} });
  assert.equal(get('cellFilterMenu').hidden, true);
  assert.equal(dom.activeElement, rows[0].children[1]);
  assert.equal(all.filter((cell) => cell.tabIndex === 0).length, 1);
  key(rows[0].children[1], 'F10', true);
  get('cellFilterMenu').listeners.get('keydown')!({ key: 'ArrowDown', preventDefault() {} });
  get('cellFilterMenu').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  assert.equal(get('search').value, 'timeout -level:"error"');
});
