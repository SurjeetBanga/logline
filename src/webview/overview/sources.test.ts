import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup, view } from '../../test/overview-harness';
import { filterSources, groupOf, groupSources } from './sources';
import type { OverviewSource } from '../../protocol/overview';

const source = (id: string, label: string, kind: OverviewSource['kind'], running = false): OverviewSource => ({
  id,
  label,
  kind,
  running,
  events: 1,
});

test('kinds map to groups, and what is unknown is Other', () => {
  assert.equal(groupOf('terminal'), 'Terminals');
  assert.equal(groupOf('process'), 'Commands and tasks');
  assert.equal(groupOf('task'), 'Commands and tasks');
  assert.equal(groupOf('file'), 'Files');
  assert.equal(groupOf('import'), 'Files');
  assert.equal(groupOf('browser'), 'Browser');
  assert.equal(groupOf('agent'), 'Other', 'agent sessions are listed under AI usage');
  assert.equal(groupOf('otel'), 'OpenTelemetry');
  assert.equal(groupOf('debug'), 'Debug');
  assert.equal(groupOf('remote'), 'Other');
  assert.equal(groupOf(undefined), 'Other');
});

test('groups come in a fixed order, keep the order within, and leave out the empty', () => {
  const groups = groupSources([
    source('1', 'x', 'debug'),
    source('2', 'f', 'file'),
    source('3', 'a', undefined),
    source('4', 't', 'terminal'),
    source('5', 'i', 'import'),
  ]);
  assert.deepEqual(
    groups.map((group) => [group.name, group.items.map((item) => item.id)]),
    [
      ['Terminals', ['4']],
      ['Files', ['2', '5']],
      ['Debug', ['1']],
      ['Other', ['3']],
    ],
  );
});

test('filters combine: running, hidden kinds, and the search', () => {
  const list = [
    source('1', 'Npm Dev', 'terminal', true),
    source('2', 'npm old', 'terminal'),
    source('3', 'app.log', 'file', true),
  ];
  const none = { live: false, hiddenKinds: [], query: '' };
  assert.equal(filterSources(list, none, true).length, 3);
  assert.deepEqual(
    filterSources(list, { ...none, live: true }, true).map((s) => s.id),
    ['1', '3'],
  );
  assert.deepEqual(
    filterSources(list, { ...none, hiddenKinds: ['Files'] }, true).map((s) => s.id),
    ['1', '2'],
  );
  assert.equal(
    filterSources(list, { ...none, hiddenKinds: ['Files'] }, false).length,
    3,
    'kinds are for the Local tab',
  );
  assert.deepEqual(
    filterSources(list, { ...none, query: ' NPM ' }, true).map((s) => s.id),
    ['1', '2'],
  );
});

test('local sources are grouped by kind, with counts, running first as given', () => {
  const { overview, keys, texts, key } = setup();
  overview.render(view());
  const order = keys().filter((name) => /^(group|source):/.test(name) && !name.startsWith('group:ai:'));
  assert.deepEqual(order, [
    'group:Terminals',
    'source:t',
    'group:Commands and tasks',
    'source:a',
    'group:Files',
    'source:b',
    'group:Other',
    'source:o',
  ]);
  assert.equal(key('group:Terminals').attributes['aria-expanded'], 'true');
  assert.ok(texts().includes('4'), 'the Sources badge counts all');
  assert.equal(key('source:a').title, 'npm test (running)');
  assert.equal(key('source:b').title, 'app.log');
});

test('a group can be folded, and stays so', () => {
  const { overview, click, key, saves } = setup();
  overview.render(view());
  click('group:Files');
  assert.equal(key('source:b'), undefined);
  assert.equal(key('group:Files').attributes['aria-expanded'], 'false');
  assert.deepEqual(saves.at(-1)!.collapsedGroups, ['Files']);
  const again = setup(saves.at(-1));
  again.overview.render(view());
  assert.equal(again.key('source:b'), undefined);
  again.click('group:Files');
  assert.ok(again.key('source:b'));
  assert.deepEqual(again.saves.at(-1)!.collapsedGroups, []);
});

test('with no grouping the list is flat', () => {
  const { overview, keys } = setup({ group: 'none' });
  overview.render(view());
  assert.ok(!keys().some((name) => name.startsWith('group:') && !name.startsWith('group:ai:')));
  assert.equal(keys().filter((name) => name.startsWith('source:')).length, 4);
});

test('Add logs on Local and Add connection on Connections', () => {
  const { overview, posted, click, key, saves } = setup();
  overview.render(view());
  assert.equal(key('add-connection'), undefined);
  click('add-logs');
  click('tab:connections');
  assert.equal(key('add-logs'), undefined);
  assert.ok(key('source:c'));
  assert.equal(key('source:a'), undefined);
  assert.equal(key('tab:connections').attributes['aria-selected'], 'true');
  assert.equal(key('tab:connections').attributes.role, 'tab');
  assert.equal(key('group:Other'), undefined, 'connections are not grouped');
  click('add-connection');
  assert.deepEqual(posted, [
    { type: 'command', command: 'addLogs' },
    { type: 'command', command: 'addConnection' },
  ]);
  assert.equal(saves.at(-1)!.tab, 'connections');
  const again = setup(saves.at(-1));
  again.overview.render(view());
  assert.ok(again.key('source:c'), 'the saved tab is selected');
});

test('source rows post, and only a stoppable one has Stop', () => {
  const { overview, posted, click, key } = setup();
  overview.render(view());
  click('source:a');
  click('stop:a');
  assert.equal(key('stop:b'), undefined);
  assert.deepEqual(posted, [
    { type: 'showSource', id: 'a' },
    { type: 'stopSource', id: 'a' },
  ]);
});

test('Live counts the running sources of the tab and shows only them', () => {
  const { overview, key, click, saves, texts } = setup();
  overview.render(view());
  assert.ok(texts().includes('Live · 2'));
  assert.equal(key('live').attributes['aria-pressed'], 'false');
  click('live');
  assert.equal(key('live').attributes['aria-pressed'], 'true');
  assert.equal(key('source:b'), undefined);
  assert.ok(key('source:a') && key('source:t'));
  assert.equal(saves.at(-1)!.live, true);
  click('tab:connections');
  assert.ok(texts().includes('Live · 0'));
  assert.ok(texts().includes('No sources match'));
  click('clear-filters');
  assert.ok(key('source:c'));
  assert.equal(saves.at(-1)!.live, false);
});

test('empty lists say so', () => {
  const { overview, texts, click } = setup();
  overview.render(view({ local: [], connections: [] }));
  assert.ok(texts().includes('No sources yet'));
  click('tab:connections');
  assert.ok(texts().includes('No connections yet'));
});

test('search narrows by label, closes with Escape, and returns focus', () => {
  const { overview, key, click, all, press, focused, saves, texts } = setup();
  overview.render(view());
  assert.equal(key('search-input'), undefined);
  click('search');
  const input = key('search-input');
  assert.equal(input.attributes['aria-label'], 'Search sources');
  assert.equal(input.focusCalls.length, 1, 'focus moves into it');
  assert.equal(key('search').attributes['aria-pressed'], 'true');
  const before = all().length;
  input.value = 'NPM';
  input.listeners.get('input')!();
  assert.ok(key('source:a'));
  assert.equal(key('source:b'), undefined);
  assert.ok(all().length < before);
  assert.equal(saves.at(-1)!.query, 'NPM');
  input.value = 'zzz';
  input.listeners.get('input')!();
  assert.ok(texts().includes('No sources match'));
  assert.equal(press('search-input', 'a'), false, 'other keys are left alone');
  assert.equal(press('search-input', 'Escape'), true);
  assert.equal(key('search-input'), undefined);
  assert.ok(key('source:b'), 'the query is cleared');
  assert.equal(saves.at(-1)!.query, '');
  assert.equal(focused(), 'search');
  click('search');
  click('search');
  assert.equal(key('search-input'), undefined, 'the button toggles it');
});

test('closing the sources search with its button drops the query', () => {
  const { overview, key, click, saves } = setup();
  overview.render(view());
  click('search');
  const input = key('search-input');
  input.value = 'NPM';
  input.listeners.get('input')!();
  assert.equal(key('source:b'), undefined);
  click('search');
  assert.equal(key('search-input'), undefined);
  assert.ok(key('source:b'));
  assert.equal(saves.at(-1)!.query, '');
});

test('a saved query opens the search', () => {
  const { overview, key } = setup({ query: 'app' });
  overview.render(view());
  assert.equal(key('search-input').value, 'app');
  assert.equal(key('source:a'), undefined);
});

test('Clear filters resets live, kinds, and the search', () => {
  const { overview, click, key, saves } = setup({ live: true, hiddenKinds: ['Files'], query: 'qqq' });
  overview.render(view());
  click('clear-filters');
  assert.deepEqual([saves.at(-1)!.live, saves.at(-1)!.hiddenKinds, saves.at(-1)!.query], [false, [], '']);
  assert.ok(key('source:b'));
  assert.equal(key('search-input'), undefined);
});

test('the menu offers Show, the kinds present, and Group by', () => {
  const { overview, click, key, keys, focused, texts } = setup();
  overview.render(view());
  assert.equal(key('filter').attributes['aria-expanded'], 'false');
  assert.equal(key('filter').attributes['aria-haspopup'], 'menu');
  assert.equal(key('filter').attributes['aria-label'], 'Filter sources');
  click('filter');
  assert.equal(key('filter').attributes['aria-expanded'], 'true');
  assert.equal(key('menu').attributes.role, 'menu');
  assert.deepEqual(
    keys().filter((name) => name.startsWith('menu:')),
    [
      'menu:show:all',
      'menu:show:running',
      'menu:kind:Terminals',
      'menu:kind:Commands and tasks',
      'menu:kind:Files',
      'menu:kind:Other',
      'menu:group:kind',
      'menu:group:none',
    ],
  );
  assert.equal(focused(), 'menu:show:all', 'opening focuses the first item');
  assert.equal(key('menu:show:all').attributes['aria-checked'], 'true');
  assert.equal(key('menu:show:running').attributes['aria-checked'], 'false');
  assert.equal(key('menu:kind:Files').attributes.role, 'menuitemcheckbox');
  assert.equal(key('menu:group:kind').attributes.role, 'menuitemradio');
  assert.ok(texts().includes('Kind') && texts().includes('Group by') && texts().includes('Show'));
});

test('a kind is hidden and shown again, and the menu stays open', () => {
  const { overview, click, key, saves } = setup();
  overview.render(view());
  click('filter');
  click('menu:kind:Files');
  assert.ok(key('menu'), 'a checkbox keeps it open');
  assert.equal(key('menu:kind:Files').attributes['aria-checked'], 'false');
  assert.equal(key('source:b'), undefined);
  assert.deepEqual(saves.at(-1)!.hiddenKinds, ['Files']);
  click('menu:kind:Files');
  assert.ok(key('source:b'));
  assert.deepEqual(saves.at(-1)!.hiddenKinds, []);
});

test('a radio sets the state, saves, closes the menu, and returns focus to its button', () => {
  const { overview, click, key, keys, saves, focused } = setup();
  overview.render(view());
  click('groupby');
  assert.equal(focused(), 'menu:show:all');
  click('menu:group:none');
  assert.equal(key('menu'), undefined);
  assert.equal(saves.at(-1)!.group, 'none');
  assert.equal(focused(), 'groupby');
  assert.ok(!keys().some((name) => name.startsWith('group:') && !name.startsWith('group:ai:')));
  assert.equal(key('groupby').attributes['aria-label'], 'Group by: None');
  click('filter');
  click('menu:show:running');
  assert.equal(saves.at(-1)!.live, true);
  assert.equal(key('live').attributes['aria-pressed'], 'true');
  click('filter');
  click('menu:show:all');
  assert.equal(saves.at(-1)!.live, false);
  click('filter');
  click('menu:group:kind');
  assert.equal(saves.at(-1)!.group, 'kind');
});

test('the menu on Connections has no kinds', () => {
  const { overview, click, keys } = setup({ tab: 'connections' });
  overview.render(view());
  click('filter');
  assert.ok(!keys().some((name) => name.startsWith('menu:kind:')));
  const none = setup();
  none.overview.render(view({ local: [{ id: 'z', label: 'z', running: false, events: 0 }] }));
  none.click('tab:connections');
  none.click('filter');
  assert.ok(none.key('menu:show:all'));
});

test('menu keys: arrows wrap, Home and End jump, Escape closes and returns focus, Tab closes', () => {
  const { overview, click, key, press, focused } = setup();
  overview.render(view());
  click('filter');
  const first = key('menu:show:all');
  const last = key('menu:group:none');
  assert.equal(press('menu', 'ArrowDown', first), true);
  assert.equal(key('menu:show:running').focusCalls.length, 1);
  press('menu', 'ArrowUp', first);
  assert.equal(last.focusCalls.length, 1, 'up from the first wraps to the last');
  press('menu', 'ArrowDown', last);
  assert.equal(first.focusCalls.length, 2, 'down from the last wraps to the first');
  press('menu', 'End', first);
  assert.equal(last.focusCalls.length, 2);
  press('menu', 'Home', last);
  assert.equal(first.focusCalls.length, 3);
  assert.equal(press('menu', 'ArrowUp', undefined as never), true, 'with no item focused, up goes to the last');
  assert.equal(press('menu', 'x', first), false);
  assert.equal(press('menu', 'Escape', first), true);
  assert.equal(key('menu'), undefined);
  assert.equal(key('filter').attributes['aria-expanded'], 'false');
  assert.equal(focused(), 'filter');
  click('filter');
  press('menu', 'Tab');
  assert.equal(key('menu'), undefined);
  assert.notEqual(focused(), 'filter', 'Tab lets focus move on');
});

test('the button toggles the menu, and a click outside closes it', () => {
  const { overview, click, key, document, root, focused } = setup();
  overview.render(view());
  assert.equal(document.handlers.get('mousedown')?.size ?? 0, 0, 'nothing listens while it is closed');
  click('filter');
  assert.equal(document.handlers.get('mousedown')!.size, 1);
  const inside = (name: string) => document.listeners.get('mousedown')!({ target: key(name) });
  inside('menu:kind:Files');
  inside('filter');
  inside('groupby');
  assert.ok(key('menu'), 'a click in the menu or on a button of it is not outside');
  const stray = Object.assign(Object.create(Object.getPrototypeOf(root)), { parent: undefined, dataset: {} });
  document.listeners.get('mousedown')!({ target: stray });
  assert.equal(key('menu'), undefined);
  assert.equal(document.handlers.get('mousedown')?.size ?? 0, 0, 'and it stops listening');
  click('filter');
  click('filter');
  assert.equal(key('menu'), undefined, 'the button that opened it closes it');
  assert.equal(focused(), 'filter');
});

test('switching tabs closes the menu', () => {
  const { overview, click, key } = setup();
  overview.render(view());
  click('groupby');
  click('tab:connections');
  assert.equal(key('menu'), undefined);
});

test('a window with only agent sessions says where they are and offers ways to capture more', () => {
  const { overview, texts, click, posted } = setup();
  const session = {
    id: 's',
    serverId: 'agent:claude-code',
    agent: 'Claude Code',
    title: 'Fix it',
    tokens: { input: 1, output: 1, cached: 0 },
    toolCalls: 0,
    failedCalls: 0,
  };
  overview.render(view({ local: [], ai: { ...view().ai, sessions: [session] } }));
  assert.ok(texts().includes('Only agent sessions so far: they are under AI usage'));
  assert.ok(!texts().includes('No sources yet'));
  click('empty:captureTerminals');
  click('empty:openFile');
  assert.deepEqual(posted.slice(-2), [
    { type: 'command', command: 'captureTerminals' },
    { type: 'command', command: 'openFile' },
  ]);
  overview.render(view({ local: [], ai: { ...view().ai, sessions: [] } }));
  assert.ok(texts().includes('No sources yet'));
});
