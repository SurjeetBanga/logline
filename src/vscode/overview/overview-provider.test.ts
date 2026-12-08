import assert from 'node:assert/strict';
import path from 'node:path';
import test, { mock } from 'node:test';
import type { OverviewRequest, OverviewView } from '../../protocol/overview';
import { fakeContext, fakeVscode, Uri } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

const fake = fakeVscode();
const { OverviewProvider, OVERVIEW_REFRESH_MS, OVERVIEW_POLL_MS, overviewRequest } = withVscode(
  fake.vscode,
  () => require('./overview-provider') as typeof import('./overview-provider'),
);

const emptyView = (logs = 0): OverviewView => ({
  type: 'overview',
  logs,
  errors: 0,
  errorGroups: [],
  errorGroupCount: 0,
  run: { runs: [], runnables: [] },
  fixes: [],
  requests: { list: [], total: 0, failed: 0, slow: 0 },
  bytes: 0,
  maxBytes: 1,
  status: [],
  local: [],
  connections: [],
  ai: {
    sessionsEnabled: false,
    sessions: [],
    sharing: { active: false, sources: 0 },
    agents: [],
  },
});

test('overviewRequest accepts the requests the page makes and nothing else', () => {
  assert.deepEqual(overviewRequest({ type: 'ready' }), { type: 'ready' });
  assert.deepEqual(overviewRequest({ type: 'command', command: 'showLogs' }), { type: 'command', command: 'showLogs' });
  assert.deepEqual(overviewRequest({ type: 'showSource', id: 'a' }), { type: 'showSource', id: 'a' });
  assert.deepEqual(overviewRequest({ type: 'stopSource', id: 'a' }), { type: 'stopSource', id: 'a' });
  assert.deepEqual(overviewRequest({ type: 'showSession', id: 'a' }), { type: 'showSession', id: 'a' });
  assert.deepEqual(overviewRequest({ type: 'runStatus', area: 'Receiver' }), { type: 'runStatus', area: 'Receiver' });
  assert.deepEqual(overviewRequest({ type: 'showError', key: 'k' }), { type: 'showError', key: 'k' });
  assert.deepEqual(overviewRequest({ type: 'investigateError', key: 'k' }), { type: 'investigateError', key: 'k' });
  for (const action of ['again', 'show', 'changes', 'dismiss'])
    assert.deepEqual(overviewRequest({ type: 'fix', id: '2', action }), { type: 'fix', id: '2', action });
  assert.deepEqual(overviewRequest({ type: 'showRequest', operation: 'GET /a' }), {
    type: 'showRequest',
    operation: 'GET /a',
  });
  assert.deepEqual(overviewRequest({ type: 'showRequest', operation: 'GET /a', trace: true }), {
    type: 'showRequest',
    operation: 'GET /a',
    trace: true,
  });
  for (const trace of [false, 'true', 1, null])
    assert.deepEqual(overviewRequest({ type: 'showRequest', operation: 'GET /a', trace }), {
      type: 'showRequest',
      operation: 'GET /a',
    });
  for (const bad of [
    { type: 'showRequest' },
    { type: 'showRequest', operation: '' },
    { type: 'showRequest', operation: 7 },
    { type: 'showRequest', operation: 'x'.repeat(1025) },
    undefined,
    null,
    'ready',
    { type: 'fix', id: '2', action: 'delete' },
    { type: 'fix', id: '2' },
    { type: 'fix', action: 'show' },
    { type: 'fix', id: '', action: 'show' },
    { type: 'fix', id: 2, action: 'show' },
    { type: 'fix', id: 'x'.repeat(1025), action: 'show' },
    {},
    { type: 'nope' },
    { type: 'command', command: 'rm -rf' },
    { type: 'command' },
    { type: 'showSource', id: 5 },
    { type: 'showSource', id: '' },
    { type: 'stopSource', id: 'x'.repeat(1025) },
    { type: 'applySearch', id: 'a' },
    { type: 'watchSearch', id: 'a', watch: true },
    { type: 'showSession' },
    { type: 'showSession', id: '' },
    { type: 'runStatus', area: {} },
    { type: 'showError' },
    { type: 'showError', key: '' },
    { type: 'investigateError', key: 7 },
    { type: 'investigateError', key: 'x'.repeat(1025) },
    { type: 'command', command: 'enableCodexUsage' },
  ]) {
    assert.equal(overviewRequest(bad), undefined, JSON.stringify(bad));
  }
});

function setup(options: { visible?: boolean; run?: (request: OverviewRequest) => Promise<unknown> } = {}) {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  fake.messages.clear();
  const clock = { now: 10_000 };
  const state = { logs: 1, opened: 0, changes: 0, changeDisposed: 0, listener: undefined as undefined | (() => void) };
  const ran: OverviewRequest[] = [];
  const host = {
    view: () => emptyView(state.logs),
    onChange: (listener: () => void) => {
      state.listener = listener;
      return { dispose: () => void state.changeDisposed++ };
    },
    run: async (request: OverviewRequest) => {
      ran.push(request);
      return options.run?.(request);
    },
    opened: () => void state.opened++,
  };
  const posted: unknown[] = [];
  let received: ((message: unknown) => void) | undefined;
  let visibility: (() => void) | undefined;
  let disposed: (() => void) | undefined;
  const view = {
    visible: options.visible ?? true,
    onDidChangeVisibility: (listener: () => void) => {
      visibility = listener;
      return { dispose() {} };
    },
    onDidDispose: (listener: () => void) => {
      disposed = listener;
      return { dispose() {} };
    },
    webview: {
      cspSource: 'csp',
      options: {} as any,
      html: '',
      asWebviewUri: (uri: unknown) => uri,
      postMessage: async (message: unknown) => {
        posted.push(message);
        return true;
      },
      onDidReceiveMessage: (listener: (message: unknown) => void) => {
        received = listener;
        return { dispose() {} };
      },
    },
  };
  const provider = new OverviewProvider(fakeContext({ extensionUri: Uri.file(process.cwd()) }), host, () => clock.now);
  provider.resolveWebviewView(view as any);
  return {
    provider,
    view,
    state,
    ran,
    posted,
    clock,
    receive: (message: unknown) => received!(message),
    show: () => visibility!(),
    dispose: () => disposed!(),
  };
}

test('the provider sets its page and options, and sends the view when shown', (t) => {
  t.after(() => mock.timers.reset());
  const { view, posted, state } = setup();
  assert.equal(view.webview.options.enableScripts, true);
  assert.equal(view.webview.options.localResourceRoots[0].fsPath, path.join(process.cwd(), 'media'));
  assert.match(view.webview.html, /Logline/);
  assert.deepEqual(posted, [emptyView(1)]);
  assert.equal(state.opened, 1);
});

test('nothing is sent while hidden, and the view is sent when it is shown', (t) => {
  t.after(() => mock.timers.reset());
  const { view, posted, state, show, provider } = setup({ visible: false });
  assert.equal(provider.visible, false);
  assert.deepEqual(posted, []);
  state.listener!();
  mock.timers.tick(OVERVIEW_POLL_MS * 2);
  assert.deepEqual(posted, [], 'neither changes nor the poll send anything');
  view.visible = true;
  show();
  assert.deepEqual(posted, [emptyView(1)]);
  assert.equal(provider.visible, true);
});

test('changes are sent at most once per refresh interval and identical views are skipped', (t) => {
  t.after(() => mock.timers.reset());
  const { posted, state, clock } = setup();
  assert.equal(posted.length, 1);
  state.logs = 2;
  state.listener!();
  state.listener!();
  state.logs = 3;
  mock.timers.tick(OVERVIEW_REFRESH_MS - 1);
  assert.equal(posted.length, 1, 'held back until the interval passes');
  clock.now += OVERVIEW_REFRESH_MS;
  mock.timers.tick(1);
  assert.deepEqual(posted.at(-1), emptyView(3));
  assert.equal(posted.length, 2, 'two notifications made one update');
  state.listener!();
  clock.now += OVERVIEW_REFRESH_MS;
  mock.timers.tick(OVERVIEW_REFRESH_MS);
  assert.equal(posted.length, 2, 'nothing changed, so nothing was sent');
});

test('the poll reads what changes without a notification', (t) => {
  t.after(() => mock.timers.reset());
  const { posted, state } = setup();
  state.logs = 9;
  mock.timers.tick(OVERVIEW_POLL_MS);
  assert.deepEqual(posted.at(-1), emptyView(9));
});

test('a page that says it is ready is sent the view again', (t) => {
  t.after(() => mock.timers.reset());
  const { posted, receive } = setup();
  receive({ type: 'ready' });
  assert.equal(posted.length, 2);
  assert.deepEqual(posted[1], posted[0]);
});

test('requests run through the host and the view is refreshed after', async (t) => {
  t.after(() => mock.timers.reset());
  const { posted, state, ran, receive, clock } = setup();
  receive({ type: 'bogus' });
  receive({ type: 'showSource', id: 'a' });
  assert.deepEqual(ran, [{ type: 'showSource', id: 'a' }]);
  state.logs = 4;
  await Promise.resolve();
  await Promise.resolve();
  clock.now += OVERVIEW_REFRESH_MS;
  mock.timers.tick(OVERVIEW_REFRESH_MS);
  assert.deepEqual(posted.at(-1), emptyView(4));
});

test('a request that fails shows an error message', async (t) => {
  t.after(() => mock.timers.reset());
  const { receive } = setup({
    run: async () => {
      throw new Error('boom');
    },
  });
  receive({ type: 'stopSource', id: 'a' });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(fake.messages.errors, ['Logline: boom']);
});

test('disposing releases the host subscription and stops the timers', (t) => {
  t.after(() => mock.timers.reset());
  const { posted, state, dispose, provider } = setup();
  state.listener!();
  dispose();
  assert.equal(state.changeDisposed, 1);
  assert.equal(provider.visible, false);
  state.logs = 7;
  mock.timers.tick(OVERVIEW_POLL_MS * 2);
  assert.equal(posted.length, 1);
  provider.dispose();
});

test('overviewRequest accepts the Run section requests with a valid id and rejects the rest', () => {
  for (const type of ['runRunnable', 'rerun', 'openUrl'] as const) {
    assert.deepEqual(overviewRequest({ type, id: 'run:npm:app:dev' }), { type, id: 'run:npm:app:dev' });
    assert.equal(overviewRequest({ type }), undefined);
    assert.equal(overviewRequest({ type, id: '' }), undefined);
    assert.equal(overviewRequest({ type, id: 5 }), undefined);
    assert.equal(overviewRequest({ type, id: 'x'.repeat(1025) }), undefined);
    assert.ok(overviewRequest({ type, id: 'x'.repeat(1024) }));
  }
  assert.deepEqual(overviewRequest({ type: 'command', command: 'pickRunnable' }), {
    type: 'command',
    command: 'pickRunnable',
  });
});
