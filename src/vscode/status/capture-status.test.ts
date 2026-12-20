import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LogStore } from '../../core/log-store';
import { matchesQuery, parseQuery } from '../../core/query/query';
import { FakeMemento, fakeVscode, type FakeStatusBarItem } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

const fake = fakeVscode();
const ui = {
  asked: fake.messages.info,
  get focused() {
    return fake.commands.executed.filter((id) => id === 'logline.showLogs').length;
  },
};
const registered = fake.commands.registered;
/** The status bar item of the window `setup` made. */
let item: FakeStatusBarItem;
const { CaptureStatus, ERRORS_QUERY, ERROR_NUDGE_GAP_MS, ERROR_NUDGE_OFF_KEY, isError, statusText } = withVscode(
  fake.vscode,
  () => require('./capture-status') as typeof import('./capture-status'),
);

function setup(options: { visible?: boolean; enabled?: boolean; agent?: boolean } = {}) {
  fake.messages.clear();
  fake.commands.clear();
  fake.statusBar.available = true;
  const store = new LogStore();
  const memento = new FakeMemento();
  const stored = memento.stored;
  const state = {
    generation: 0,
    now: 1_000_000,
    visible: options.visible ?? false,
    enabled: options.enabled ?? true,
    watched: 0,
  };
  const queries: string[] = [];
  const steps: string[] = [];
  let entered = 0;
  let asked = 0;
  const status = new CaptureStatus({
    store,
    generation: () => state.generation,
    panelVisible: () => state.visible,
    enabled: () => state.enabled,
    showQuery: async (query) => void queries.push(query),
    memento,
    entered: () => entered++,
    nudged: (step) => steps.push(step),
    watched: () => state.watched,
    now: () => state.now,
    ...(options.agent === undefined ? {} : { agentReady: () => options.agent!, askAgent: async () => void asked++ }),
  });
  item = fake.statusBar.items.at(-1)!;
  let id = 0;
  const log = (level: string, sessionId = 'run-1', server = 'api', message = level) =>
    store.add({ id: ++id, level, serverId: server, server, sessionId, message });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return { status, store, state, stored, queries, steps, log, settle, entered: () => entered, asked: () => asked };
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
  const h = setup({ visible: true });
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

test('errors caught while the panel is hidden are announced once per run, and not often', async () => {
  const h = setup();
  fake.messages.answer = 'Show Errors';
  h.log('info');
  h.status.refresh();
  assert.equal(ui.asked.length, 0);
  h.log('error');
  h.log('error');
  h.status.refresh();
  await h.settle();
  assert.deepEqual(ui.asked, ['Logline caught 2 errors from api.']);
  assert.deepEqual(h.steps, ['shown', 'accepted']);
  assert.deepEqual(h.queries, [ERRORS_QUERY]);
  // More errors from the same run say nothing more.
  h.log('error');
  h.status.refresh();
  await h.settle();
  assert.equal(ui.asked.length, 1);
  // Another run soon after is passed over, for good.
  h.log('error', 'run-2');
  h.status.refresh();
  h.state.now += ERROR_NUDGE_GAP_MS;
  h.log('error', 'run-2');
  h.status.refresh();
  await h.settle();
  assert.equal(ui.asked.length, 1);
  // Two runs failing together are announced together, without a name.
  fake.messages.answer = undefined;
  h.log('fatal', 'run-3', 'web', 'disk full');
  h.log('error', 'run-4', 'worker', 'queue stuck');
  h.status.refresh();
  await h.settle();
  assert.equal(ui.asked[1], 'Logline caught 2 errors.');
  assert.equal(h.steps.at(-1), 'dismissed');
  h.status.dispose();
});

test('a run that only repeats errors seen before in the window does not notify, a new error does', async () => {
  const h = setup();
  h.log('error', 'run-1', 'api', 'connect ECONNREFUSED 10.0.0.1:5432');
  h.status.refresh();
  await h.settle();
  assert.equal(ui.asked.length, 1);
  // The same command run again, with other ids in the message: counted, not announced.
  h.state.now += ERROR_NUDGE_GAP_MS;
  h.log('error', 'run-2', 'api', 'connect ECONNREFUSED 10.0.0.2:5432');
  h.status.refresh();
  await h.settle();
  assert.equal(ui.asked.length, 1);
  assert.equal(item.text, '$(logline-mark) 2 logs · 2 errors');
  // A new error group notifies once the gap has passed.
  h.log('error', 'run-3', 'api', 'out of memory');
  h.status.refresh();
  await h.settle();
  assert.deepEqual(ui.asked, ['Logline caught 1 error from api.', 'Logline caught 1 error from api.']);
  h.status.dispose();
});

test('closing the notification twice without an answer stops it for the window', async () => {
  const h = setup();
  fake.messages.answer = undefined;
  for (let i = 1; i <= 3; i++) {
    h.state.now += ERROR_NUDGE_GAP_MS;
    h.log('error', `run-${i}`, 'api', `failure kind ${'abc'[i - 1]}x`);
    h.status.refresh();
    await h.settle();
  }
  assert.equal(ui.asked.length, 2);
  assert.deepEqual(h.steps, ['shown', 'dismissed', 'shown', 'dismissed']);
  h.status.dispose();
});

test("Don't Show Again persists, and no later run notifies", async () => {
  const h = setup();
  fake.messages.answer = "Don't Show Again";
  h.log('error', 'run-1', 'api', 'first failure');
  h.status.refresh();
  await h.settle();
  assert.equal(h.stored.get(ERROR_NUDGE_OFF_KEY), true);
  h.state.now += ERROR_NUDGE_GAP_MS;
  h.log('error', 'run-2', 'api', 'second failure');
  h.status.refresh();
  await h.settle();
  assert.equal(ui.asked.length, 1);
  h.status.dispose();
});

test('the error count follows retention, and the query it opens matches what it counts', async () => {
  const h = setup({ visible: true });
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
    panelVisible: () => true,
    enabled: () => true,
    showQuery: async () => undefined,
    memento: new FakeMemento(),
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

test('a run already announced is not announced again when part of the history is removed', async () => {
  const h = setup();
  fake.messages.answer = 'Show Errors';
  h.log('error');
  h.status.refresh();
  await h.settle();
  assert.equal(ui.asked.length, 1);
  // Removing a source or a run recounts what is retained; the old run's errors are not news.
  h.state.generation++;
  h.state.now += ERROR_NUDGE_GAP_MS;
  h.status.refresh();
  await h.settle();
  assert.equal(ui.asked.length, 1);
  assert.equal(item.text, '$(logline-mark) 1 log · 1 error');
  // A run that fails afterwards is.
  h.log('error', 'run-2', 'api', 'second failure');
  h.status.refresh();
  await h.settle();
  assert.equal(ui.asked.length, 2);
  // After a clear, the same source failing again is news too.
  h.store.clear();
  h.state.generation++;
  h.state.now += ERROR_NUDGE_GAP_MS;
  h.status.refresh();
  h.log('error', 'run-2', 'api', 'third failure');
  h.status.refresh();
  await h.settle();
  assert.equal(ui.asked.length, 3);
  h.status.dispose();
});

test('nothing is announced to someone looking at the panel, or who asked not to be told', async () => {
  const looking = setup({ visible: true });
  looking.log('error');
  looking.status.refresh();
  await looking.settle();
  assert.equal(ui.asked.length, 0);
  looking.status.dispose();

  const h = setup();
  fake.messages.answer = "Don't Show Again";
  h.log('error');
  h.status.refresh();
  await h.settle();
  assert.deepEqual(ui.asked, ['Logline caught 1 error from api.']);
  assert.equal(h.stored.get(ERROR_NUDGE_OFF_KEY), true);
  assert.deepEqual(h.steps, ['shown', 'never']);
  h.state.now += ERROR_NUDGE_GAP_MS;
  h.log('error', 'run-2');
  h.status.refresh();
  await h.settle();
  assert.equal(ui.asked.length, 1);
  h.status.dispose();
});

test('a host without status bar items still announces errors', async () => {
  const h = setup();
  h.status.dispose();
  fake.statusBar.available = false;
  const store = new LogStore();
  const status = new CaptureStatus({
    store,
    generation: () => 0,
    panelVisible: () => false,
    enabled: () => true,
    showQuery: async () => undefined,
    memento: new FakeMemento(),
  });
  store.add({ id: 1, level: 'error', message: 'no run to name' });
  store.add({ id: 2, level: 'error', serverId: 'api', sessionId: 'a' });
  status.refresh();
  await h.settle();
  assert.deepEqual(ui.asked, ['Logline caught 1 error.']);
  status.dispose();
});

test('a run is not announced again after retention drops the errors it was announced for', async () => {
  const h = setup();
  const small = new LogStore(3, 1024 * 1024);
  const store = h.store as unknown as { eventsAfter: unknown; stats: unknown };
  store.eventsAfter = small.eventsAfter.bind(small);
  store.stats = small.stats.bind(small);
  let id = 0;
  const log = (level: string) => small.add({ id: ++id, level, serverId: 'api', sessionId: 'run-1', message: level });
  log('error');
  h.status.refresh();
  await h.settle();
  assert.equal(ui.asked.length, 1);
  // The error leaves the store, then something else is removed and the rest is recounted.
  for (let line = 0; line < 3; line++) log('info');
  h.status.refresh();
  h.state.generation++;
  h.state.now += ERROR_NUDGE_GAP_MS;
  h.status.refresh();
  log('error');
  h.status.refresh();
  await h.settle();
  assert.equal(ui.asked.length, 1, 'once per run');
  h.status.dispose();
});

test('a run that goes on logging after a clear is news again when it fails, and a run retention dropped is forgotten', async () => {
  const h = setup();
  h.log('error');
  h.status.refresh();
  await h.settle();
  assert.equal(ui.asked.length, 1);
  // The clear and the run's next line both come before the next look.
  h.store.clear();
  h.state.generation++;
  h.log('info');
  h.state.now += ERROR_NUDGE_GAP_MS;
  h.status.refresh();
  h.log('error', 'run-1', 'api', 'a different failure');
  h.status.refresh();
  await h.settle();
  assert.equal(ui.asked.length, 2);
  h.status.dispose();

  // Without a recount, a run none of whose logs are left is not kept track of.
  const next = setup();
  const small = new LogStore(2, 1024 * 1024);
  const store = next.store as unknown as { eventsAfter: unknown; stats: unknown };
  store.eventsAfter = small.eventsAfter.bind(small);
  store.stats = small.stats.bind(small);
  let id = 0;
  const log = (level: string, run: string) =>
    small.add({ id: ++id, level, serverId: 'api', sessionId: run, message: level });
  log('error', 'run-1');
  next.status.refresh();
  for (let line = 0; line < 2; line++) log('info', 'run-2');
  next.status.refresh();
  assert.deepEqual([...(next.status as unknown as { announced: Map<string, number> }).announced.keys()], []);
  next.status.dispose();
});

test('new matches of watched searches are counted after the logs, and in the tooltip', () => {
  const h = setup({ visible: true });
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

test('with an agent set up, the errors can be handed to it from the notification', async () => {
  const h = setup({ agent: true });
  fake.messages.answer = 'Ask Agent';
  h.log('error');
  h.status.refresh();
  await h.settle();
  assert.deepEqual(ui.asked, ['Logline caught 1 error from api. Your agent can read them and find the cause.']);
  assert.deepEqual(fake.messages.buttons, ['Ask Agent', 'Show Errors', "Don't Show Again"]);
  assert.equal(h.asked(), 1);
  assert.deepEqual(h.steps, ['shown', 'accepted']);
  assert.deepEqual(h.queries, [], 'the panel is not opened instead');
  h.status.dispose();

  const none = setup({ agent: false });
  none.log('error');
  none.status.refresh();
  await none.settle();
  assert.deepEqual(ui.asked, ['Logline caught 1 error from api.'], 'no agent, no offer');
  none.status.dispose();
});
