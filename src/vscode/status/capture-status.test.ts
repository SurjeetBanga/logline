import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LogStore } from '../../core/log-store';
import { matchesQuery, parseQuery } from '../../core/query/query';
import { fakeVscode, type FakeStatusBarItem } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

const fake = fakeVscode();
const ui = {
  get focused() {
    return fake.commands.executed.filter((id) => id === 'logline.showLogs').length;
  },
};
const registered = fake.commands.registered;
/** The status bar item of the window `setup` made. */
let item: FakeStatusBarItem;
const { CaptureStatus, ERRORS_QUERY, isError, statusText } = withVscode(
  fake.vscode,
  () => require('./capture-status') as typeof import('./capture-status'),
);

function setup(options: { enabled?: boolean } = {}) {
  fake.messages.clear();
  fake.commands.clear();
  fake.statusBar.available = true;
  const store = new LogStore();
  const state = { generation: 0, enabled: options.enabled ?? true, watched: 0 };
  const queries: string[] = [];
  let entered = 0;
  const status = new CaptureStatus({
    store,
    generation: () => state.generation,
    enabled: () => state.enabled,
    showQuery: async (query) => void queries.push(query),
    entered: () => entered++,
    watched: () => state.watched,
  });
  item = fake.statusBar.items.at(-1)!;
  let id = 0;
  const log = (level: string, sessionId = 'run-1', server = 'api', message = level) =>
    store.add({ id: ++id, level, serverId: server, server, sessionId, message });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return { status, store, state, queries, log, settle, entered: () => entered };
}

test('the status text counts logs and errors, shortening large counts', () => {
  assert.equal(statusText(1, 0), '$(logline-mark) 1 log');
  assert.equal(statusText(128, 3), '$(logline-mark) 128 logs · 3 errors');
  assert.equal(statusText(1500, 1), '$(logline-mark) 1.5k logs · 1 error');
  assert.equal(statusText(25_300, 1200), '$(logline-mark) 25k logs · 1.2k errors');
  assert.equal(statusText(2_400_000, 0), '$(logline-mark) 2.4M logs');
  assert.equal(isError({ level: 'ERROR' }), true);
  assert.equal(isError({ level: 'fatal' }), true);
  assert.equal(isError({ level: 'warn' }), false);
});

test('the status bar item appears with the first log, counts errors, and opens the panel on them', async () => {
  const h = setup();
  h.status.refresh();
  assert.equal(item.shown, false, 'nothing to say before anything is captured');
  h.log('info');
  h.log('info');
  h.status.refresh();
  assert.equal(item.shown, true);
  assert.equal(item.text, '$(logline-mark) 2 logs');
  await registered.get('logline.showCaptured')!();
  assert.equal(ui.focused, 1, 'without errors it only opens the panel, keeping its search');
  assert.deepEqual(h.queries, []);
  h.log('error');
  h.status.refresh();
  assert.equal(item.text, '$(logline-mark) 3 logs · 1 error');
  assert.match(item.tooltip as string, /errors/);
  await h.status.show();
  assert.deepEqual(h.queries, [ERRORS_QUERY]);
  assert.equal(h.entered(), 2);
  // Clearing the logs starts the counts again.
  h.store.clear();
  h.state.generation++;
  h.status.refresh();
  assert.equal(item.shown, false);
  h.state.enabled = false;
  h.log('info');
  h.status.refresh();
  assert.equal(item.shown, false, 'and the setting hides it');
  h.status.dispose();
  assert.equal(item.disposed, true);
  assert.equal(registered.has('logline.showCaptured'), false);
});

test('the error count follows retention, and the query it opens matches what it counts', async () => {
  const h = setup();
  for (const level of ['error', 'fatal'])
    assert.equal(matchesQuery({ id: 1, level, message: '' }, parseQuery(ERRORS_QUERY)), true, level);
  // An agent session's failed tool call is neither counted nor shown.
  assert.equal(
    matchesQuery({ id: 1, level: 'error', message: '', serverId: 'agent:claude-code' }, parseQuery(ERRORS_QUERY)),
    false,
  );
  // A window has one status bar item and command: this one takes over from the window `setup` made.
  h.status.dispose();
  const small = new LogStore(3);
  const status = new CaptureStatus({
    store: small,
    generation: () => 0,
    enabled: () => true,
    showQuery: async () => undefined,
  });
  item = fake.statusBar.items.at(-1)!;
  let id = 0;
  const log = (level: string) => small.add({ id: ++id, level, serverId: 'api', sessionId: 'run', message: level });
  log('error');
  log('fatal');
  log('info');
  status.refresh();
  assert.equal(item.text, '$(logline-mark) 3 logs · 2 errors');
  // Later lines push the errors out of the store, and out of the count.
  log('info');
  status.refresh();
  assert.equal(item.text, '$(logline-mark) 3 logs · 1 error');
  log('info');
  log('info');
  status.refresh();
  assert.equal(item.text, '$(logline-mark) 3 logs');
  status.dispose();
});

test('errors are counted and never announced, from any source', async () => {
  const h = setup();
  h.log('error');
  h.log('fatal', 'run-2', 'Event Log · Application');
  h.log('error', 'run-3', 'web', 'a new error');
  h.status.refresh();
  await h.settle();
  assert.equal(item.text, '$(logline-mark) 3 logs · 3 errors');
  assert.deepEqual(fake.messages.said, []);
  h.status.dispose();
});

test('new matches of watched searches are counted after the logs, and in the tooltip', () => {
  const h = setup();
  h.log('info');
  h.status.refresh();
  assert.equal(item.text, '$(logline-mark) 1 log');
  h.state.watched = 1;
  h.status.refresh();
  assert.equal(item.text, '$(logline-mark) 1 log · $(eye) 1');
  assert.match(item.tooltip as string, /1 new log match your watched searches\./);
  h.state.watched = 3;
  h.log('error');
  h.status.refresh();
  assert.equal(item.text, '$(logline-mark) 2 logs · 1 error · $(eye) 3');
  assert.match(item.tooltip as string, /Click to see them in the Logs panel\.\n3 new logs match/);
  h.state.watched = 0;
  h.status.refresh();
  assert.equal(item.text, '$(logline-mark) 2 logs · 1 error');
  h.status.dispose();
});

test('alerts that fire are counted on the item and named in its hover', () => {
  fake.commands.clear();
  const store = new LogStore();
  let alerts: { name: string; text: string }[] = [];
  const status = new CaptureStatus({
    store,
    generation: () => 0,
    enabled: () => true,
    showQuery: async () => {},
    watched: () => 2,
    alerts: () => alerts,
  });
  item = fake.statusBar.items.at(-1)!;
  store.add({ id: 1, level: 'info', message: 'x' });
  status.refresh();
  assert.equal(item.text, '$(logline-mark) 1 log · $(eye) 2');
  alerts = [{ name: 'api errors', text: '12% failing' }];
  status.refresh();
  assert.equal(item.text, '$(logline-mark) 1 log · $(bell) 1 · $(eye) 2');
  assert.match(item.tooltip as string, /Needs attention in the Logline side bar:\napi errors: 12% failing\n2 new logs/);
  alerts = Array.from({ length: 7 }, (_, index) => ({ name: `a${index}`, text: 'silent for 2m' }));
  status.refresh();
  assert.match(item.tooltip as string, /a4: silent for 2m\nand 2 more\n/);
  alerts = [];
  status.refresh();
  assert.doesNotMatch(item.tooltip as string, /Alerts/);
  status.dispose();
});
