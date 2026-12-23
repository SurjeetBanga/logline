import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clickOn, suggested, viewer } from '../../test/webview-harness';

test('saved searches restore visible filter controls and expose useful empty states', () => {
  const { get, receive, app } = viewer();
  receive({ type: 'searches', searches: { saved: [] } });
  assert.match(get('savedSearchList').children[0].textContent, /Save a search/);
  receive({
    type: 'searches',
    searches: { saved: [{ id: 's1', name: 'Warnings', query: 'slow', levels: ['warn'], serverId: 'worker' }] },
  });
  get('savedSearchList').children[0].querySelector('.search-item')!.listeners.get('click')!();
  assert.equal(get('search').value, 'slow');
  assert.equal(app.state.selectedServer, 'worker');
  assert.equal(get('levelButton').textContent, 'Warn only');
  assert.equal(get('searchToolsPanel').hidden, true);
});

test('an invalid saved search leaves the current filters untouched', () => {
  const { app, get, receive } = viewer();
  const before = { query: app.search.query(), server: app.state.selectedServer, levels: [...app.state.checkedLevels] };
  receive({
    type: 'searches',
    searches: { saved: [{ id: 's1', name: 'Bad', query: 'message:/error/v', levels: ['warn'], serverId: 'worker' }] },
  });
  get('savedSearchList').children[0].querySelector('.search-item')!.listeners.get('click')!();
  assert.equal(app.search.query(), before.query);
  assert.equal(app.state.selectedServer, before.server);
  assert.deepEqual([...app.state.checkedLevels], before.levels);
});

test('saved searches refresh Copy results visibility', () => {
  const { get, receive } = viewer();
  assert.equal(get('copyResults').hidden, false, 'the initial timeout filter exposes Copy results');

  receive({ type: 'searches', searches: { saved: [{ id: 'all', name: 'Everything', query: '' }] } });
  get('savedSearchList').children[0].querySelector('.search-item')!.listeners.get('click')!();
  assert.equal(get('copyResults').hidden, true);

  receive({
    type: 'searches',
    searches: { saved: [{ id: 'errors', name: 'Errors', query: 'failure', levels: ['error'] }] },
  });
  get('savedSearchList').children[0].querySelector('.search-item')!.listeners.get('click')!();
  assert.equal(get('copyResults').hidden, false);
});

test('save current opens a dialog (not window.prompt, which webviews block) and posts the entered name', () => {
  const { get, messages } = viewer();
  get('search').value = 'timeout';
  get('saveSearch').listeners.get('click')!();
  assert.equal(get('saveSearchDialog').open, true);
  assert.equal(get('saveSearchName').value, 'timeout');
  get('saveSearchName').value = 'Timeouts';
  get('saveSearchForm').listeners.get('submit')!({ preventDefault() {} });
  assert.equal(get('saveSearchDialog').open, false);
  const saved = messages.find((message) => message.type === 'saveSearch');
  assert.equal(saved?.name, 'Timeouts');
  assert.equal(saved?.query, 'timeout');
});

test('autocomplete suggestions list known field names alongside matching values', () => {
  const { get, receive } = viewer();
  // Suggestions are shown only while the box has focus.
  get('search').focus();
  receive({
    type: 'autocomplete',
    input: 'timeout',
    serverId: 'api',
    fields: ['service', 'status'],
    values: [{ value: 'api', count: 4 }],
  });
  assert.deepEqual(suggested(get('fieldSuggestions')), ['service:', 'status:']);
  assert.equal(get('fieldSuggestions').hidden, false);
  assert.equal(get('search').attributes['aria-expanded'], 'true');
});

test('changed:true is suggested while typing its start, in a git repository only', () => {
  const { get, receive } = viewer();
  const snapshot = (extra: Record<string, unknown>) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 100,
      status: 'Running',
      command: '',
      running: false,
      total: 0,
      retained: 0,
      discarded: 0,
      bytes: 0,
      maxBytes: 1,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      ...extra,
    });
  const suggest = (input: string, fields: string[] = []) => {
    get('search').value = input;
    receive({ type: 'autocomplete', input, serverId: 'api', fields, values: [] });
    return suggested(get('fieldSuggestions'));
  };
  get('search').focus();
  snapshot({});
  assert.deepEqual(
    suggest('ch', ['channel']),
    ['channel:'],
    'outside a git repository there is nothing to compare with',
  );
  snapshot({ changes: { files: 3 } });
  assert.deepEqual(suggest('ch', ['channel']), ['changed:true', 'channel:']);
  assert.deepEqual(suggest('level:error chan', ['channel']), ['level:error changed:true', 'level:error channel:']);
  assert.deepEqual(suggest('changed:'), ['changed:true']);
  assert.deepEqual(suggest('service', ['service']), ['service:']);
  assert.deepEqual(suggest('-ch', ['channel']), ['-channel:']);
});

test('Clear removes stale autocomplete suggestions', () => {
  const { get, receive } = viewer();
  receive({
    type: 'autocomplete',
    input: 'timeout',
    serverId: 'api',
    fields: ['service'],
    values: [{ value: 'api', count: 4 }],
  });

  get('clear').listeners.get('click')!();

  assert.equal(get('fieldSuggestions').children.length, 0);
});

test('clearing Search logs removes column suggestions and ignores an in-flight autocomplete response', () => {
  const { get, receive } = viewer();
  // Suggestions are shown only while the box has focus.
  get('search').focus();
  receive({
    type: 'autocomplete',
    input: 'timeout',
    serverId: 'api',
    fields: ['service'],
    values: [{ value: 'api', count: 4 }],
  });
  assert.equal(get('fieldSuggestions').children.length, 1);

  get('search').value = '';
  get('search').listeners.get('input')!();
  receive({
    type: 'autocomplete',
    input: 'timeout',
    serverId: 'api',
    fields: ['service'],
    values: [{ value: 'api', count: 4 }],
  });

  assert.equal(get('fieldSuggestions').children.length, 0);
});

test('the arrow keys and Enter pick a search suggestion, and Escape closes the list', () => {
  const { get, app, receive, messages, timers } = viewer();
  get('searchClear').listeners.get('click')!({ stopPropagation() {} });
  const search = get('search');
  const list = get('fieldSuggestions');
  const key = (name: string) => {
    let prevented = false;
    search.listeners.get('keydown')!({ key: name, preventDefault: () => (prevented = true) });
    return prevented;
  };
  search.value = 'app';
  receive({ type: 'autocomplete', input: 'app', serverId: 'api', fields: ['appname', 'status'], values: [] });
  assert.equal(key('ArrowDown'), true);
  assert.equal(search.attributes['aria-activedescendant'], 'search-0');
  key('ArrowDown');
  key('ArrowDown');
  assert.equal(search.attributes['aria-activedescendant'], 'search-0', 'Down from the last wraps');
  // Picking a field name leaves it to be finished, and asks for its values.
  timers.clear();
  key('Enter');
  assert.equal(search.value, 'appname:');
  assert.equal(app.search.query(), '');
  assert.equal(list.hidden, true);
  [...timers.values()].at(-1)!();
  assert.deepEqual({ ...messages.at(-1) }, { type: 'autocomplete', input: 'appname:', serverId: 'api' });
  // Picking a whole term, here with a click, applies it.
  receive({
    type: 'autocomplete',
    input: 'appname:',
    serverId: 'api',
    fields: ['appname'],
    values: [{ value: 'prod', count: 2 }],
  });
  assert.deepEqual(suggested(list), ['appname:"prod"']);
  let kept = false;
  list.listeners.get('mousedown')!({ preventDefault: () => (kept = true) });
  assert.equal(kept, true, 'pressing a suggestion keeps focus in the box');
  list.listeners.get('click')!({ target: list.children[0] });
  assert.equal(app.search.query(), 'appname:"prod"');
  assert.equal(search.value, '');
  // Enter with nothing highlighted applies what is typed; Escape closes the list and keeps it.
  search.value = 'status:';
  receive({
    type: 'autocomplete',
    input: 'status:',
    serverId: 'api',
    fields: ['status'],
    values: [{ value: 'ok', count: 1 }],
  });
  assert.equal(key('Escape'), true);
  assert.equal(list.hidden, true);
  assert.equal(search.value, 'status:');
  assert.equal(key('ArrowDown'), false, 'a closed list leaves the arrow keys to the box');
  search.value = 'level:error';
  receive({ type: 'autocomplete', input: 'level:error', serverId: 'api', fields: ['level'], values: [] });
  key('Enter');
  assert.equal(app.search.query(), 'appname:"prod" level:error');
  assert.equal(list.hidden, true);
});

test('search drafts become removable include and exclude chips when applied', () => {
  const { get, app, messages } = viewer();
  get('searchClear').listeners.get('click')!({ stopPropagation() {} });
  const snapshots = () => messages.filter((message) => message.type === 'snapshot');
  const before = snapshots().length;
  get('search').value = 'service:api';
  get('search').listeners.get('input')!();
  assert.equal(snapshots().length, before, 'typing keeps the current filter until Enter');
  get('search').value = 'service:api';
  get('search').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  assert.equal(app.search.query(), 'service:api');
  assert.equal(get('searchChips').children.length, 1);
  const chip = get('searchChips').children[0];
  assert.equal(chip.className, 'filter-chip');
  chip.children[1].listeners.get('click')!({ stopPropagation() {} });
  assert.equal(app.search.query(), '');
  assert.equal(get('searchChips').children.length, 0);
  get('search').value = 'first';
  get('search').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  get('search').value = 'OR second';
  get('search').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  assert.equal(app.search.query(), 'first OR second');
  get('searchClear').listeners.get('click')!({ stopPropagation() {} });
  get('search').value = '-status:500';
  get('search').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  assert.equal(app.search.query(), '-status:500');
  assert.match(get('searchChips').children[0].className, /exclude/);
});

test('a named filter is one chip until it changes: its name opens the filter, and its cross clears it', () => {
  const { get, app } = viewer();
  app.search.setQuery('level:error "connect ECONNREFUSED"', true, false, 'Error: ECONNREFUSED');
  const chips = () => get('searchChips').children;
  assert.equal(chips().length, 1);
  assert.equal(chips()[0].className, 'filter-chip named');
  assert.equal(chips()[0].title, 'level:error "connect ECONNREFUSED"');
  assert.equal(chips()[0].children[0].textContent, 'Error: ECONNREFUSED');
  // Choosing the name shows the filter's own chips, to edit.
  chips()[0].children[0].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(
    chips().map((chip) => chip.className),
    ['filter-chip', 'filter-chip'],
  );
  // Named again, a changed filter drops the name, and the cross clears the filter.
  app.search.setQuery('level:error "connect ECONNREFUSED"', true, false, 'Error: ECONNREFUSED');
  app.search.setQuery('level:error "connect ECONNREFUSED"', true);
  assert.equal(chips()[0].className, 'filter-chip named', 'the same filter keeps its name');
  app.search.setQuery('level:warn', true);
  assert.equal(chips()[0].className, 'filter-chip');
  app.search.setQuery('x', true, false, 'Named');
  chips()[0].children[1].listeners.get('click')!({ stopPropagation() {} });
  assert.equal(app.search.query(), '');
  assert.equal(chips().length, 0);
});

test('clicking a chip edits its value inline', () => {
  const { get, app } = viewer();
  get('searchClear').listeners.get('click')!({ stopPropagation() {} });
  get('search').value = 'service:api';
  get('search').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  get('searchChips').children[0].children[0].listeners.get('click')!({ stopPropagation() {} });
  const editor = get('searchChips').children[0].children[0];
  assert.equal(editor.className, 'filter-chip-input');
  assert.equal(editor.value, 'service:api');
  editor.value = 'service:web';
  editor.listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  assert.equal(app.search.query(), 'service:web');
});

test('autocomplete ignores changed input or server and inserts a complete query', () => {
  const { get, app, receive } = viewer();
  // Suggestions are shown only while the box has focus.
  get('search').focus();
  get('search').value = 'level:error service:a';
  const response = {
    type: 'autocomplete',
    input: 'level:error service:a',
    serverId: 'api',
    fields: ['service'],
    values: [{ value: 'API west', count: 1 }],
  };
  receive(response);
  assert.deepEqual(suggested(get('fieldSuggestions')), ['level:error service:"API west"']);
  get('search').value = 'level:error service:b';
  get('search').listeners.get('input')!();
  receive(response);
  assert.equal(get('fieldSuggestions').children.length, 0);
  get('search').value = response.input;
  app.state.selectedServer = 'worker';
  receive(response);
  assert.equal(get('fieldSuggestions').children.length, 0);
});

test('a saved search can be watched or unwatched from its row', () => {
  const { get, receive, messages } = viewer();
  receive({
    type: 'searches',
    searches: {
      saved: [
        { id: 'a', name: 'Errors', query: 'x' },
        { id: 'b', name: 'Slow', query: 'y', watch: true },
      ],
    },
  });
  const [first, second] = [0, 1].map((index) => get('savedSearchList').children[index].querySelector('.search-watch')!);
  assert.equal((first as unknown as { ariaLabel: string }).ariaLabel, 'Watch saved search: Errors');
  assert.equal((second as unknown as { ariaLabel: string }).ariaLabel, 'Stop watching saved search: Slow');
  assert.equal(second.attributes['aria-pressed'], 'true');
  first.listeners.get('click')!({ stopPropagation() {} });
  second.listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(
    messages.filter((message) => message.type === 'watchSavedSearch').map((message) => ({ ...message })),
    [
      { type: 'watchSavedSearch', id: 'a', watch: true },
      { type: 'watchSavedSearch', id: 'b', watch: false },
    ],
  );
});

test('a bracket left open in a regular expression is its own mistake, not a range left open', () => {
  const { get, app } = viewer();
  const type = (value: string) => {
    get('search').value = value;
    get('search').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
    return get('searchError').textContent;
  };
  for (const query of ['message:/[/', '-message:/[a/i', '/(/']) assert.match(type(query), /invalid regular expression/);
  for (const query of ['durationMs:[1 to', 'durationMs:1 to 5]', 'message:/[/ durationMs:[1'])
    assert.match(type(query), /Close the filter range/, query);
  assert.equal(type('message:/[[]/'), '');
  assert.match(app.search.query(), /message:\/\[\[\]\/$/, 'a bracket inside brackets is text');
});

test('filters are added before the summary a search ends in, and a new summary replaces it', () => {
  const { get, app } = viewer({ query: '| count' });
  const type = (value: string) => {
    get('search').value = value;
    get('search').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
    return app.search.query();
  };
  assert.equal(get('searchChart').hidden, true, 'a summary on its own chooses no logs to chart');
  assert.equal(get('searchHighlight').hidden, true);
  assert.equal(type('OR timeout'), '| count');
  assert.match(get('searchError').textContent, /both sides/);
  assert.equal(type('timeout'), 'timeout | count');
  assert.equal(get('searchChart').hidden, false);
  assert.equal(type('OR level:error'), 'timeout OR level:error | count');
  assert.equal(type('refused | p95(ms) by service'), 'timeout OR level:error refused | p95(ms) by service');
  assert.equal(type('slow OR | count'), 'timeout OR level:error refused | p95(ms) by service');
  const chips = get('searchChips').children;
  assert.ok(chips.at(-1)!.classList.contains('summary'));
  // The last filter goes, and the OR before it, but not the summary.
  assert.equal(app.search.setQuery('a OR b | count'), true);
  get('searchChips').querySelectorAll('.filter-chip-remove')[1].listeners.get('click')!({ stopPropagation() {} });
  assert.equal(app.search.query(), 'a | count');
});

test('a mistake in a summary says why, and that the last result stays', () => {
  const { get, app } = viewer({ query: 'a | count' });
  get('search').value = '| median(ms)';
  get('search').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  assert.match(get('searchError').textContent, /Unknown function "median"/);
  assert.equal(get('searchError').hidden, false);
  assert.match(get('searchError').children.at(-1)!.textContent, /last result stays/);
  assert.equal(get('search').value, '| median(ms)', 'what was typed is there to fix');
  assert.equal(app.search.query(), 'a | count');
});

test('the summary in its chip can be edited, or replaced by a filter', () => {
  const { get, app } = viewer({ query: 'a | count' });
  const edit = (value: string) => {
    get('searchChips').querySelectorAll('.filter-chip-label').at(-1)!.listeners.get('click')!({ stopPropagation() {} });
    const input = get('searchChips').querySelector('.filter-chip-input')!;
    input.value = value;
    input.listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
    return app.search.query();
  };
  assert.equal(edit('| count by service'), 'a | count by service');
  assert.equal(edit('b'), 'a b');
});

test('a function picked from the suggestions stays in the box to be finished', () => {
  const { get, app, dom, receive, timers, messages } = viewer({ query: '' });
  const box = get('search');
  dom.activeElement = box;
  const reply = (value: string) => {
    box.value = value;
    receive({ type: 'autocomplete', input: value, serverId: 'api', fields: ['service'], values: [] });
  };
  const pick = (index: number) =>
    get('fieldSuggestions').listeners.get('click')!(
      clickOn('[role="option"]', get('fieldSuggestions').children[index]),
    );
  reply('| ');
  assert.equal(suggested(get('fieldSuggestions'))[0], 'count');
  pick(0);
  assert.equal(box.value, '| count ');
  assert.equal(app.search.query(), '');
  for (const run of timers.values()) run();
  assert.equal(messages.filter((message) => message.type === 'autocomplete').at(-1)?.input, '| count ');
  reply('| count by ');
  pick(0);
  assert.equal(app.search.query(), '| count by service');
});
