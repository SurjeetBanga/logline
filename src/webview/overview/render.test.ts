import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Element } from '../../test/webview-harness';
import type { OverviewRequest, OverviewView } from '../../protocol/overview';
import { createOverview, shortBytes, shortCount, type OverviewState } from './render';

const view = (extra: Partial<OverviewView> = {}): OverviewView => ({
  type: 'overview',
  logs: 1234,
  errors: 3,
  bytes: 42 * 1024 ** 2,
  maxBytes: 256 * 1024 ** 2,
  status: [
    { area: 'Capture', state: 'ok', summary: 'Terminals on' },
    { area: 'Receiver', state: 'problem', summary: 'Not running', action: 'Start the receiver' },
  ],
  local: [
    { id: 'a', label: 'npm test', running: true, events: 1200, canStop: true },
    { id: 'b', label: 'app.log', running: false, events: 5 },
  ],
  connections: [{ id: 'c', label: 'prod', running: false, events: 9 }],
  searches: [{ id: 's', name: 'Errors', query: 'level:error' }],
  sharing: { active: true, sources: 2 },
  agents: ['Claude Code'],
  ...extra,
});

function setup(saved?: Partial<OverviewState>) {
  const posted: OverviewRequest[] = [];
  const saves: OverviewState[] = [];
  const document = Object.assign(new Element(), {
    activeElement: undefined as Element | undefined,
    createElement: () => new Element(),
    createElementNS: () => new Element(),
    createTextNode: (value: string) => Object.assign(new Element(), { textContent: value }),
    scrollingElement: undefined,
  });
  const root = new Element();
  const overview = createOverview(
    root as never,
    { post: (message) => posted.push(message), save: (state) => saves.push(state) },
    saved,
    document as never,
  );
  const all = (node: Element = root): Element[] => [node, ...node.children.flatMap((child) => all(child))];
  const key = (name: string) => all().find((node) => node.dataset.key === name)!;
  const texts = () =>
    all()
      .map((node) => node.textContent)
      .filter(Boolean);
  const click = (name: string) => key(name).listeners.get('click')!();
  return { overview, root, posted, saves, key, texts, click, all, document };
}

test('counts and sizes are short', () => {
  assert.equal(shortCount(999), '999');
  assert.equal(shortCount(1234), '1.2k');
  assert.equal(shortCount(12_500), '13k');
  assert.equal(shortCount(2_300_000), '2.3M');
  assert.equal(shortBytes(42 * 1024 ** 2), '42 MB');
  assert.equal(shortBytes(1536), '1.5 KB');
});

test('shows the capture summary, memory, status rows, sources, searches, and sharing', () => {
  const { overview, texts, key } = setup();
  overview.render(view());
  const shown = texts();
  for (const expected of [
    '1.2k logs',
    '3 errors',
    '42 MB of 256 MB',
    'Capture',
    'Not running',
    'npm test',
    '1.2k',
    'Errors',
    'level:error',
    'Sharing on · 2 sources',
    'Claude Code',
    'Stop sharing',
  ])
    assert.ok(shown.includes(expected), `shows ${expected}`);
  assert.equal(key('status:Receiver').title, 'Start the receiver');
  assert.equal(key('status:Capture'), undefined, 'a status without an action is not a button');
});

test('buttons post what they run', () => {
  const { overview, posted, click, key } = setup();
  overview.render(view());
  click('status:Receiver');
  click('source:a');
  click('stop:a');
  click('search:s');
  click('share');
  assert.equal(key('stop:b'), undefined, 'only a stoppable source has Stop');
  assert.deepEqual(posted, [
    { type: 'runStatus', area: 'Receiver' },
    { type: 'showSource', id: 'a' },
    { type: 'stopSource', id: 'a' },
    { type: 'applySearch', id: 's' },
    { type: 'command', command: 'stopSharing' },
  ]);
});

test('the connections tab lists connections and adds one, and is remembered', () => {
  const { overview, posted, saves, click, key } = setup();
  overview.render(view());
  assert.equal(key('add-connection'), undefined);
  click('tab:connections');
  assert.ok(key('source:c'));
  assert.equal(key('source:a'), undefined);
  assert.equal(key('tab:connections').attributes['aria-selected'], 'true');
  click('add-connection');
  assert.deepEqual(posted.at(-1), { type: 'command', command: 'addConnection' });
  assert.equal(saves.at(-1)!.tab, 'connections');
  const again = setup(saves.at(-1));
  again.overview.render(view());
  assert.ok(again.key('source:c'), 'the saved tab is selected');
});

test('a collapsed section stays collapsed and is saved', () => {
  const { overview, saves, click, key, all } = setup();
  overview.render(view());
  assert.equal(key('section:searches').attributes['aria-expanded'], 'true');
  click('section:searches');
  assert.equal(key('section:searches').attributes['aria-expanded'], 'false');
  assert.deepEqual(saves.at(-1)!.collapsed, ['searches']);
  overview.render(view());
  assert.equal(key('section:searches').attributes['aria-expanded'], 'false');
  assert.ok(all().some((node) => (node as Element & { id?: string }).id === 'section-searches' && node.hidden));
  const again = setup(saves.at(-1));
  again.overview.render(view());
  assert.equal(again.key('section:searches').attributes['aria-expanded'], 'false');
});

test('empty lists say so, and sharing off offers to share', () => {
  const { overview, texts, click, posted } = setup();
  overview.render(
    view({ local: [], connections: [], searches: [], agents: [], sharing: { active: false, sources: 0 } }),
  );
  const shown = texts();
  assert.ok(shown.includes('No sources yet'));
  assert.ok(shown.includes('Save a search in the Logs panel to see it here.'));
  assert.ok(shown.includes('Not sharing'));
  click('share');
  assert.deepEqual(posted, [{ type: 'command', command: 'shareWithAgent' }]);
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

test('a search can be watched, and shows how many new logs match', () => {
  const { overview, posted, click, key, texts } = setup();
  overview.render({
    ...view(),
    searches: [
      { id: 's', name: 'Errors', query: 'level:error' },
      { id: 'w', name: 'Slow', query: 'slow', watch: true, matched: 1500 },
    ],
  });
  assert.equal(key('watch:s').attributes['aria-pressed'], 'false');
  assert.equal(key('watch:w').attributes['aria-pressed'], 'true');
  assert.equal(key('watch:w').title, 'Stop watching');
  assert.ok(texts().includes('1.5k'));
  click('watch:s');
  click('watch:w');
  click('search:w');
  assert.deepEqual(posted, [
    { type: 'watchSearch', id: 's', watch: true },
    { type: 'watchSearch', id: 'w', watch: false },
    { type: 'applySearch', id: 'w' },
  ]);
});
