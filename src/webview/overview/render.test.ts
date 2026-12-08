import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup, view } from '../../test/overview-harness';
import { parseState, shortBytes, shortCount } from './render';

test('counts and sizes are short', () => {
  assert.equal(shortCount(999), '999');
  assert.equal(shortCount(1234), '1.2k');
  assert.equal(shortCount(12_500), '13k');
  assert.equal(shortCount(2_300_000), '2.3M');
  assert.equal(shortBytes(512), '512 B');
  assert.equal(shortBytes(42 * 1024 ** 2), '42 MB');
  assert.equal(shortBytes(1536), '1.5 KB');
  assert.equal(shortBytes(3 * 1024 ** 3), '3 GB');
});

test('saved state is read defensively', () => {
  assert.deepEqual(parseState(), {
    collapsed: [],
    tab: 'local',
    group: 'kind',
    live: false,
    hiddenKinds: [],
    query: '',
    collapsedGroups: [],
    hiddenAgents: [],
    sessionsActive: false,
    sessionsSort: 'recent',
    sessionsQuery: '',
    requestsFilter: 'all',
  });
  const odd = parseState({
    collapsed: ['ai', 7],
    tab: 'x',
    group: 'sideways',
    live: 'yes',
    hiddenKinds: 'Files',
    query: 3,
    collapsedGroups: ['Files', null],
    requestsFilter: 'broken',
  } as never);
  assert.equal(odd.requestsFilter, 'all');
  assert.deepEqual(odd.collapsed, ['ai']);
  assert.equal(odd.tab, 'local');
  assert.equal(odd.group, 'kind');
  assert.equal(odd.live, false);
  assert.deepEqual(odd.hiddenKinds, []);
  assert.equal(odd.query, '');
  assert.deepEqual(odd.collapsedGroups, ['Files']);
  const good = parseState({ tab: 'connections', group: 'none', live: true, query: 'x', hiddenKinds: ['Files'] });
  assert.deepEqual(
    [good.tab, good.group, good.live, good.query, good.hiddenKinds],
    ['connections', 'none', true, 'x', ['Files']],
  );
});

test('Errors comes first, and capture shows memory and only what is not fine', () => {
  const { overview, texts, key, click, posted } = setup();
  overview.render(view());
  const shown = texts();
  assert.ok(!shown.includes('Logs'), 'the log count is in the status bar');
  for (const expected of [
    'Errors',
    'TypeError: cannot read properties of undefined',
    'New',
    'Show all',
    'Memory',
    'Retained',
    '16%',
    '42 MB of 256 MB',
    'Needs attention',
    'Receiver',
    'Not running',
  ])
    assert.ok(shown.includes(expected), `shows ${expected}`);
  assert.ok(!shown.includes('Terminals on'), 'a fine item is not listed');
  assert.ok(!shown.some((value) => / fine| off/.test(value)), 'what works is not counted');
  assert.ok(shown.indexOf('Errors') < shown.indexOf('Capture & usage'), 'Errors is the first section');
  assert.equal(key('section:errors').children[2].textContent, '3');
  assert.equal(key('status:Receiver').title, 'Start the receiver');
  click('status:Receiver');
  click('show-status');
  assert.deepEqual(posted, [
    { type: 'runStatus', area: 'Receiver' },
    { type: 'command', command: 'showStatus' },
  ]);
});

test('folding Capture & usage leaves the errors on screen', () => {
  const { overview, key } = setup({ collapsed: ['capture'] });
  overview.render(view());
  assert.ok(key('error:g1'));
  assert.equal(key('section:errors').attributes['aria-expanded'], 'true');
});

test('each error group opens its logs, and its Fix hands it to an agent', () => {
  const { overview, key, click, posted } = setup();
  overview.render(view());
  const row = key('error:g1');
  assert.equal(row.title, 'TypeError: cannot read properties of undefined\nsrc/app.ts:4\n2 errors · new');
  assert.equal(key('error:g2').title, 'ECONNREFUSED 127.0.0.1:5432\n1 error');
  const fix = key('investigate:g2');
  assert.equal(fix.attributes['aria-label'], 'Fix ECONNREFUSED 127.0.0.1:5432');
  assert.equal(fix.title, 'Fix with an agent, then check the error is gone');
  click('error:g1');
  click('investigate:g2');
  click('show-errors');
  assert.deepEqual(posted, [
    { type: 'showError', key: 'g1' },
    { type: 'investigateError', key: 'g2' },
    { type: 'command', command: 'showErrors' },
  ]);
});

test('with no errors it says so, with no badge or Show all; counts are red', () => {
  const { overview, texts, key, all } = setup();
  overview.render(view({ errors: 0, errorGroups: [], errorGroupCount: 0 }));
  assert.ok(texts().includes('No errors'));
  assert.equal(key('show-errors'), undefined);
  assert.equal(key('section:errors').children.length, 2, 'no badge');
  overview.render(
    view({ errors: 12_000, errorGroups: [{ key: 'g', message: 'x', count: 12_000 }], errorGroupCount: 1 }),
  );
  assert.equal(all().filter((node) => node.className === 'count errors')[0].textContent, '12k');
  assert.equal(key('section:errors').children[2].textContent, '12k');
  assert.ok(key('show-errors'));
});

test('only parts that need attention are listed; with none, there is no heading', () => {
  const { overview, texts, key } = setup();
  overview.render(
    view({
      status: [
        { area: 'A', state: 'ok', summary: 'a' },
        { area: 'B', state: 'ok', summary: 'b' },
        { area: 'C', state: 'off', summary: 'Not running', action: 'Start it' },
      ],
    }),
  );
  assert.ok(!texts().includes('Needs attention'), 'nothing needs attention');
  assert.ok(!texts().some((value) => / fine| off|^Status$/.test(value)), 'nothing is counted');
  assert.equal(key('status:C'), undefined, 'an off part is left to Show status');
  assert.ok(!texts().includes('Not running'));
  assert.ok(key('show-status'), 'Show status still lists every part');
  overview.render(view({ status: [{ area: 'P', state: 'problem', summary: 'p' }] }));
  assert.ok(texts().includes('Needs attention'));
  assert.equal(key('status:P'), undefined, 'a status without an action is not a button');
  assert.ok(texts().includes('p'));
  overview.render(view({ status: [] }));
  assert.ok(!texts().includes('Needs attention'));
});

test('a collapsed section stays collapsed and is saved', () => {
  const { overview, saves, click, key, all } = setup();
  overview.render(view());
  assert.equal(key('section:ai').attributes['aria-expanded'], 'true');
  click('section:ai');
  assert.equal(key('section:ai').attributes['aria-expanded'], 'false');
  assert.deepEqual(saves.at(-1)!.collapsed, ['ai']);
  overview.render(view());
  assert.equal(key('section:ai').attributes['aria-expanded'], 'false');
  assert.ok(all().some((node) => (node as { id?: string }).id === 'section-ai' && node.hidden));
  click('section:ai');
  assert.deepEqual(saves.at(-1)!.collapsed, []);
  const again = setup({ collapsed: ['ai'] });
  again.overview.render(view());
  assert.equal(again.key('section:ai').attributes['aria-expanded'], 'false');
});

test('there are no saved searches or watches', () => {
  const { overview, keys, texts } = setup();
  overview.render(view());
  assert.ok(!keys().some((name) => /^(search|watch):/.test(name)));
  assert.ok(!texts().includes('Saved searches'));
});

test('with nothing captured, AI usage is still shown under the first-run block', () => {
  const { overview, key, keys } = setup();
  overview.render(view({ logs: 0, errors: 0, local: [], connections: [] }));
  assert.ok(key('section:ai'));
  assert.ok(keys().includes('first:captureTerminals'));
  assert.equal(key('section:sources'), undefined);
});

test('with nothing captured, it offers three ways to start', () => {
  const { overview, texts, click, posted, key } = setup();
  overview.render(view({ logs: 0, errors: 0, local: [], connections: [] }));
  assert.ok(texts().includes('Nothing captured yet'));
  assert.equal(key('section:capture'), undefined);
  click('first:captureTerminals');
  click('first:openFile');
  click('first:setUpAgent');
  assert.deepEqual(
    posted.map((message) => (message as { command: string }).command),
    ['captureTerminals', 'openFile', 'setUpAgent'],
  );
});

test('drawing again puts focus back on the same control', () => {
  const { overview, key, document } = setup();
  overview.render(view());
  const before = key('source:a');
  before.onFocus = () => (document.activeElement = before);
  before.focus();
  overview.render(view({ logs: 1300 }));
  const after = key('source:a');
  assert.notEqual(after, before);
  assert.equal(after.focusCalls.length, 1);
});

test('drawing again keeps the scroll position', () => {
  const { overview, document } = setup();
  const scroller = { scrollTop: 40 };
  Object.assign(document, { scrollingElement: scroller });
  overview.render(view());
  assert.equal(scroller.scrollTop, 40);
});

test('nothing is drawn before the first view, and a menu does not outlive the sources', () => {
  const { overview, root, click, key } = setup();
  assert.equal(root.children.length, 0);
  overview.render(view());
  click('filter');
  assert.ok(key('menu'));
  overview.render(view({ logs: 0, local: [], connections: [] }));
  assert.equal(key('menu'), undefined);
});
