import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RowEvent } from '../protocol/messages';
import { Element, eventRow, viewer } from '../test/webview-harness';
import { parseHighlights, ruleLabel, ruleSpec } from './highlights';

const click = (target: Element, selector?: string) => {
  const hit = (wanted: string) => (wanted === selector ? target : undefined);
  target.listeners.get('click')!({ target: { closest: hit }, stopPropagation() {} });
};
/** A click on a part of the Highlights list. */
const clickList = (get: (id: string) => Element, selector: string, target: Element) =>
  get('highlightList').listeners.get('click')!({
    target: { closest: (wanted: string) => (wanted.includes(selector) ? target : undefined) },
    stopPropagation() {},
  });
const addTyped = (get: (id: string) => Element, query: string) => {
  get('highlightInput').value = query;
  click(get('highlightAdd'));
};
const snapshotRequests = (messages: Record<string, any>[]) => messages.filter((message) => message.type === 'snapshot');

test('saved highlight rules are checked: bad entries, unknown colors, and more than eight are dropped', () => {
  const rules = parseHighlights([
    { query: 'a', color: 'blue' },
    { query: '', color: 'red' },
    { query: 'b', color: 'pink' },
    { query: 5, color: 'green' },
    null,
    ...Array.from({ length: 12 }, (_, index) => ({ query: `q${index}`, color: 'orange' })),
  ]);
  assert.equal(rules.length, 8);
  assert.deepEqual(rules[0], { query: 'a', color: 'blue' });
  assert.deepEqual(parseHighlights('nope'), []);
});

test('a typed query, added with Enter or the button, becomes a rule in the next unused color, and rows are asked for again with the filter kept', () => {
  const { get, app, messages, savedStates } = viewer();
  addTyped(get, 'level:error');
  assert.deepEqual(app.state.highlights, [{ query: 'level:error', color: 'yellow' }]);
  assert.equal(get('highlightInput').value, '');
  assert.deepEqual(savedStates.at(-1)?.highlights, [{ query: 'level:error', color: 'yellow' }]);
  const request = snapshotRequests(messages).at(-1)!;
  assert.deepEqual([...request.highlights], ['level:error']);
  assert.equal(request.query, 'timeout', 'the filter stays');
  const list = get('highlightList');
  assert.equal(list.children.length, 1);
  assert.equal(list.children[0].querySelector('.hl-swatch')?.dataset.hl, 'yellow');
  assert.equal(list.children[0].querySelector('.highlight-query')?.textContent, 'level:error');
  addTyped(get, 'timeout');
  assert.equal(app.state.highlights[1].color, 'blue');
  const counted = messages.filter((message) => message.type === 'panelAction').map((message) => message.action);
  assert.deepEqual(counted, ['highlight_add', 'highlight_add'], 'each rule added is counted, never its query');
  // Enter in the field adds the query too; another key does not.
  get('highlightInput').value = 'warn';
  let prevented = false;
  const keydown = get('highlightInput').listeners.get('keydown')!;
  keydown({ key: 'Enter', preventDefault: () => void (prevented = true) });
  assert.equal(prevented, true);
  const count = app.state.highlights.length;
  keydown({ key: 'a' });
  assert.equal(app.state.highlights.length, count);
});

test('every snapshot request carries the rules, in order', () => {
  const { messages } = viewer({
    highlights: [
      { query: 'a', color: 'red' },
      { query: 'b', color: 'green' },
    ],
  });
  assert.deepEqual([...snapshotRequests(messages)[0].highlights], ['a', 'b']);
  assert.deepEqual([...snapshotRequests(viewer().messages)[0].highlights], []);
});

test('a query that does not parse shows its error and is not added', () => {
  const { get, app } = viewer();
  addTyped(get, '/(?<=a)b/');
  assert.match(get('highlightMessage').textContent, /RE2/);
  assert.equal(app.state.highlights.length, 0);
  addTyped(get, '  ');
  assert.match(get('highlightMessage').textContent, /Type a search/);
  get('highlightInput').listeners.get('input')!();
  assert.equal(get('highlightMessage').textContent, '');
});

test('Highlight this search adds the applied search, and is off when it is empty or already a rule', () => {
  const { get, app } = viewer();
  click(get('viewButton'));
  assert.equal(get('highlightAddSearch').disabled, false);
  click(get('highlightAddSearch'));
  assert.deepEqual(
    app.state.highlights.map((rule) => ruleLabel(rule)),
    ['timeout'],
  );
  assert.equal(get('highlightAddSearch').disabled, true, 'it is a rule now');
  const empty = viewer({ query: '' });
  empty.get('search').value = '';
  click(empty.get('viewButton'));
  assert.equal(empty.get('highlightAddSearch').disabled, true);
});

test('a rule is recolored through the palette without asking for rows, and removed with its button', () => {
  const { get, app, messages, savedStates } = viewer({ highlights: [{ query: 'a', color: 'orange' }] });
  const before = snapshotRequests(messages).length;
  click(get('viewButton'));
  clickList(get, '.hl-swatch', get('highlightList').children[0].querySelector('.hl-swatch')!);
  assert.equal(app.state.highlights[0].color, 'yellow', 'after the last color comes the first');
  assert.equal(savedStates.at(-1)?.highlights?.[0].color, 'yellow');
  assert.equal(snapshotRequests(messages).length, before);
  clickList(get, '.highlight-remove', get('highlightList').children[0].querySelector('.highlight-remove')!);
  assert.equal(app.state.highlights.length, 0);
  assert.equal(get('highlightList').children.length, 0);
  assert.deepEqual([...snapshotRequests(messages).at(-1)!.highlights], []);
  assert.equal(savedStates.at(-1)?.highlights, undefined);
  clickList(get, '.hl-swatch', new Element());
});

test('a duplicate is refused, and at most eight rules: the ninth says so, and a removed rule frees its color', () => {
  const { get, app } = viewer();
  addTyped(get, 'a');
  addTyped(get, ' a ');
  assert.equal(app.state.highlights.length, 1, 'a duplicate is refused');
  assert.match(get('highlightMessage').textContent, /already/);
  for (let index = 0; index < 8; index++) addTyped(get, `word${index}`);
  assert.equal(app.state.highlights.length, 8);
  assert.equal(get('highlightAdd').disabled, true);
  assert.equal(get('highlightInput').disabled, true);
  assert.match(get('highlightMessage').textContent, /At most 8/);
  assert.equal(get('highlightAddSearch').disabled, true);
  addTyped(get, 'ninth');
  assert.equal(app.state.highlights.length, 8);
  const second = app.state.highlights[1].color;
  clickList(get, '.highlight-remove', get('highlightList').children[1].querySelector('.highlight-remove')!);
  assert.equal(get('highlightAdd').disabled, false);
  addTyped(get, 'again');
  assert.equal(app.state.highlights.at(-1)!.color, second);
});

test('rows take the color of the rule they carry, and no color when the rule is gone', () => {
  const { get, app } = viewer({ highlights: [{ query: 'a', color: 'blue' }] });
  const rows: RowEvent[] = [
    { id: 1, level: 'info', message: 'a', timestamp: '', stream: '', highlight: 0 },
    { id: 2, level: 'info', message: 'b', timestamp: '', stream: '' },
    { id: 3, level: 'info', message: 'c', timestamp: '', stream: '', highlight: 5 },
  ];
  app.table.renderRows(rows);
  assert.equal(eventRow(get, 1).dataset.hl, 'blue');
  assert.equal(eventRow(get, 2).dataset.hl, undefined);
  assert.equal(eventRow(get, 3).dataset.hl, undefined);
});

test('right-click Highlight value adds the cell value as its own rule, and is off for one already added or a cell with no value', () => {
  const { get, app, messages } = viewer({ query: 'timeout' });
  const open = () => {
    const cell = eventRow(get, 42).children.find((item) => item.dataset.column === 'base:level')!;
    get('logs').listeners.get('contextmenu')!({ target: cell, clientX: 20, clientY: 20, preventDefault() {} });
  };
  open();
  assert.equal(get('cellFilterHighlight').disabled, false);
  get('cellFilterHighlight').listeners.get('click')!();
  assert.deepEqual(app.state.highlights, [{ query: 'level:"error"', color: 'yellow' }]);
  assert.equal(get('cellFilterMenu').hidden, true);
  assert.deepEqual([...snapshotRequests(messages).at(-1)!.highlights], ['level:"error"']);
  assert.equal(get('search').value, 'timeout', 'the filter is not changed');
  open();
  assert.equal(get('cellFilterHighlight').disabled, true);
  assert.match(get('cellFilterReason').textContent, /already highlighted/);
  get('cellFilterHighlight').listeners.get('click')!();
  assert.equal(app.state.highlights.length, 1);
  // A cell with no value has nothing to highlight.
  app.table.updateColumns(['empty']);
  app.table.renderRows([{ id: 43, level: 'info', fields: { empty: '' } }]);
  const empty = eventRow(get, 43).children.find((item) => item.dataset.column === 'field:empty')!;
  get('logs').listeners.get('contextmenu')!({ target: empty, clientX: 20, clientY: 20, preventDefault() {} });
  assert.equal(get('cellFilterHighlight').disabled, true);
});

test('right-click Color by this value adds a value rule that takes the next color and removes with its button', () => {
  const { get, app, messages } = viewer({ query: 'timeout' });
  const open = () => {
    const cell = eventRow(get, 42).children.find((item) => item.dataset.column === 'base:level')!;
    get('logs').listeners.get('contextmenu')!({ target: cell, clientX: 20, clientY: 20, preventDefault() {} });
  };
  open();
  get('cellFilterHighlight').listeners.get('click')!();
  open();
  assert.equal(get('cellFilterColor').disabled, false);
  get('cellFilterColor').listeners.get('click')!();
  assert.deepEqual(app.state.highlights[1], { kind: 'value', field: 'level', value: 'error', color: 'blue' });
  assert.deepEqual(
    messages.filter((message) => message.type === 'panelAction').map((message) => message.action),
    ['highlight_add', 'highlight_value'],
    'a value rule is counted apart from a search',
  );
  assert.deepEqual(app.state.highlights.map(ruleSpec), ['level:"error"', { field: 'level', value: 'error' }]);
  assert.equal(get('highlightList').children[1].children[1].textContent, 'level = error');
  assert.deepEqual(
    parseHighlights(JSON.parse(JSON.stringify(app.state.highlights))),
    app.state.highlights,
    'kept with the panel',
  );
  open();
  assert.equal(get('cellFilterColor').disabled, true);
  assert.match(get('cellFilterReason').textContent, /already colored/);
});

test('a rule added or removed colors the rows as soon as they come back, even under the pointer', () => {
  const { get, messages, receive } = viewer();
  const answer = (highlight?: number) =>
    receive({
      type: 'snapshot',
      requestId: snapshotRequests(messages).at(-1)!.requestId,
      generation: 1,
      newest: 100,
      status: 'Running',
      command: 'node server',
      running: true,
      total: 100,
      retained: 100,
      discarded: 0,
      bytes: 1000,
      maxBytes: 10000,
      truncated: 0,
      events: [{ id: 42, message: 'timeout', level: 'error', timestamp: '12:00', stream: 'stderr', highlight }],
      columns: [],
      page: 0,
      pages: 1,
      matched: 100,
    });
  // The pointer is on the table, as after choosing Highlight value on a row: the same rows come back with their rule.
  get('viewport').listeners.get('pointerenter')!();
  addTyped(get, 'timeout');
  answer(0);
  assert.equal(eventRow(get, 42).dataset.hl, 'yellow', 'the rows are not held for the pointer to rest');
  clickList(get, '.highlight-remove', get('highlightList').children[0].querySelector('.highlight-remove')!);
  answer(undefined);
  assert.equal(eventRow(get, 42).dataset.hl, undefined);
});

test('the marker in the search box highlights the search instead of filtering, and View shows a dot', () => {
  const { get, app, messages, savedStates } = viewer();
  assert.equal(get('searchHighlight').hidden, false, 'it shows with a search applied');
  assert.equal(get('viewHighlightDot').hidden, true, 'no highlights, no dot');
  click(get('searchHighlight'));
  assert.deepEqual(app.state.highlights, [{ query: 'timeout', color: 'yellow' }]);
  assert.equal(savedStates.at(-1)?.query, '', 'the filter is cleared, so every row shows');
  assert.deepEqual(savedStates.at(-1)?.highlights, [{ query: 'timeout', color: 'yellow' }]);
  assert.equal(get('searchHighlight').hidden, true, 'no search, no marker');
  assert.equal(get('viewHighlightDot').hidden, false);
  assert.equal(get('viewHighlightDot').dataset.hl, 'yellow', 'the dot takes the first rule’s color');
  assert.match(get('viewButton').title, /\(1 highlight\)$/);
  const used = messages.filter((message) => message.type === 'panelAction').map((message) => message.action);
  assert.deepEqual(used, ['highlight_add'], 'it is counted as a highlight added');
  // A search that is a rule already only loses its filter.
  const again = viewer({ highlights: [{ query: 'timeout', color: 'blue' }] });
  click(again.get('searchHighlight'));
  assert.deepEqual(again.app.state.highlights, [{ query: 'timeout', color: 'blue' }], 'no second rule');
  assert.equal(again.savedStates.at(-1)?.query, '');
  assert.equal(again.get('viewHighlightDot').dataset.hl, 'blue');
  // Removing the last rule takes the dot away.
  click(again.get('viewButton'));
  clickList(again.get, '.highlight-remove', again.get('highlightList').children[0].querySelector('.highlight-remove')!);
  assert.equal(again.get('viewHighlightDot').hidden, true);
  assert.match(again.get('viewButton').title, /searches$/);
});

test('with eight highlights the marker says why and keeps the filter', () => {
  const rules = Array.from({ length: 8 }, (_, index) => ({ query: `word${index}`, color: 'red' }));
  const { get, app } = viewer({ highlights: rules });
  assert.match(get('searchHighlight').title, /At most 8 highlights/);
  click(get('searchHighlight'));
  assert.equal(app.state.highlights.length, 8);
  assert.equal(get('searchError').hidden, false);
  assert.match(get('searchError').textContent, /At most 8 highlights/);
  assert.equal(get('searchHighlight').hidden, false, 'the search stays applied');
});

test('a rule made from a search leaves out the summary it ends in', () => {
  const { get, app } = viewer({ query: 'timeout | count by service' });
  click(get('viewButton'));
  click(get('highlightAddSearch'));
  assert.deepEqual(
    app.state.highlights.map((rule) => ruleLabel(rule)),
    ['timeout'],
  );
  click(get('searchHighlight'));
  assert.equal(app.state.highlights.length, 1, 'one that is a rule already is not added again');
  assert.equal(app.search.query(), '');
});
