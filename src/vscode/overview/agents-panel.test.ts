import assert from 'node:assert/strict';
import * as path from 'node:path';
import test from 'node:test';
import type * as vscode from 'vscode';
import { NO_FILTER, type AgentFilter } from '../../core/agents/agent-panel';
import type { OverviewAi, OverviewRequest } from '../../protocol/overview';
import { FakeMemento, fakeVscode, Uri } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

const { AgentsPanel, AGENT_FILTER_KEY } = withVscode(
  fakeVscode().vscode,
  () => require('./agents-panel') as typeof import('./agents-panel'),
);

const NOW = 1_000_000_000;
const repo = path.resolve(__dirname, '..', '..', '..');

const ai = (extra: Partial<OverviewAi> = {}): OverviewAi => ({
  sessionsEnabled: true,
  sessions: [
    {
      id: 'a',
      serverId: 's',
      agent: 'Claude Code',
      title: 'Fix it',
      tokens: { input: 1000, output: 500, cached: 0 },
      toolCalls: 1,
      failedCalls: 0,
      lastAt: NOW,
    },
    {
      id: 'b',
      serverId: 's2',
      agent: 'Codex',
      title: 'Other',
      tokens: { input: 100, output: 100, cached: 0 },
      toolCalls: 0,
      failedCalls: 0,
      lastAt: NOW,
    },
  ],
  sharing: { active: false, sources: 0 },
  agents: [],
  ...extra,
});

function setup(
  options: { state?: { get(key: string): unknown; update(key: string, value: unknown): Thenable<void> } } = {},
) {
  const runs: OverviewRequest[] = [];
  const posted: unknown[] = [];
  let visibility = 0;
  let filtered = 0;
  let received: ((message: unknown) => void) | undefined;
  let changed: (() => void) | undefined;
  let disposed: (() => void) | undefined;
  const disposals: string[] = [];
  const view = {
    visible: true,
    description: undefined as string | undefined,
    webview: {
      options: {} as vscode.WebviewOptions,
      html: '',
      cspSource: 'csp:',
      asWebviewUri: (uri: vscode.Uri) => uri,
      postMessage: async (message: unknown) => {
        posted.push(message);
        return true;
      },
      onDidReceiveMessage: (listener: (message: unknown) => void) => {
        received = listener;
        return { dispose: () => void disposals.push('messages') };
      },
    },
    onDidChangeVisibility: (listener: () => void) => {
      changed = listener;
      return { dispose: () => void disposals.push('visibility') };
    },
    onDidDispose: (listener: () => void) => {
      disposed = listener;
      return { dispose() {} };
    },
  };
  const panel = new AgentsPanel(
    Uri.file(repo) as unknown as vscode.Uri,
    async (request) => void runs.push(request),
    () => visibility++,
    options.state,
    () => NOW,
    () => filtered++,
  );
  const resolve = () => panel.resolveWebviewView(view as unknown as vscode.WebviewView);
  return {
    panel,
    view,
    runs,
    posted,
    disposals,
    resolve,
    visibility: () => visibility,
    filtered: () => filtered,
    receive: (message: unknown) => received!(message),
    changed: () => changed!(),
    disposed: () => disposed!(),
    disposer: () => disposed!,
  };
}

test('the filter is read from the workspace state, and anything unknown is dropped', async () => {
  const filter: AgentFilter = { hiddenAgents: ['Codex'], activeOnly: true, sort: 'tokens', period: 'week' };
  const state = new FakeMemento({ [AGENT_FILTER_KEY]: { ...filter, extra: 1 } });
  const page = setup({ state });
  page.resolve();
  page.panel.update(ai());
  assert.deepEqual(page.posted, [{ type: 'agents', ai: ai(), filter }]);
  const fresh = setup();
  fresh.resolve();
  fresh.panel.update(ai());
  assert.deepEqual((fresh.posted[0] as { filter: AgentFilter }).filter, NO_FILTER);
});

test('resolving sets the page and the options, and tells the host the view appeared', () => {
  const page = setup();
  assert.equal(page.panel.visible, false);
  page.resolve();
  assert.match(page.view.webview.html, /agents\.js/);
  assert.match(page.view.webview.html, /agents\.css/);
  assert.match(page.view.webview.html, /csp:/);
  assert.doesNotMatch(page.view.webview.html, /\{\{/);
  assert.equal(page.view.webview.options.enableScripts, true);
  assert.deepEqual(
    page.view.webview.options.localResourceRoots?.map((uri) => uri.fsPath),
    [path.join(repo, 'media')],
  );
  assert.equal(page.visibility(), 1);
  assert.equal(page.panel.visible, true);
  assert.equal(page.view.description, undefined);
  assert.deepEqual(page.posted, []);
});

test('an update before the view resolves posts nothing, and a later resolve waits for the page', () => {
  const page = setup();
  page.panel.update(ai());
  assert.deepEqual(page.posted, []);
  page.resolve();
  assert.equal(page.view.description, '2 sessions · 1.7k · not sharing');
  assert.deepEqual(page.posted, []);
  page.receive({ type: 'ready' });
  assert.equal(page.posted.length, 1);
});

test('an update while visible posts the sessions once, and again only when they changed', () => {
  const page = setup();
  page.resolve();
  page.panel.update(ai());
  page.panel.update(ai());
  assert.equal(page.posted.length, 1);
  assert.deepEqual(page.posted[0], { type: 'agents', ai: ai(), filter: NO_FILTER });
  assert.equal(page.view.description, '2 sessions · 1.7k · not sharing');
  page.panel.update(ai({ sharing: { active: true, sources: 1 } }));
  assert.equal(page.posted.length, 2);
  assert.equal(page.view.description, '2 sessions · 1.7k · sharing on');
});

test('a hidden view is described but not sent the sessions until it is shown and asks', () => {
  const page = setup();
  page.resolve();
  page.view.visible = false;
  assert.equal(page.panel.visible, false);
  page.panel.update(ai());
  assert.deepEqual(page.posted, []);
  assert.equal(page.view.description, '2 sessions · 1.7k · not sharing');
  page.view.visible = true;
  page.panel.update(ai());
  assert.equal(page.posted.length, 1);
});

test('ready sends the sessions again, even when unchanged', () => {
  const page = setup();
  page.resolve();
  page.panel.update(ai());
  page.receive({ type: 'ready' });
  page.receive({ type: 'ready' });
  assert.equal(page.posted.length, 3);
  const early = setup();
  early.resolve();
  early.receive({ type: 'ready' });
  assert.deepEqual(early.posted, []);
});

test('a filter message is kept for the workspace, described, and not echoed', async () => {
  const state = new FakeMemento();
  const page = setup({ state });
  page.resolve();
  page.panel.update(ai());
  page.receive({ type: 'filter', filter: { hiddenAgents: ['Codex'], activeOnly: false, sort: 'tokens', junk: 1 } });
  const filter: AgentFilter = { hiddenAgents: ['Codex'], activeOnly: false, sort: 'tokens', period: 'month' };
  await Promise.resolve();
  assert.deepEqual(state.get(AGENT_FILTER_KEY), filter);
  assert.equal(page.filtered(), 1, 'a change of chips or sort is counted');
  assert.equal(page.view.description, '1 of 2 sessions · 1.5k · not sharing');
  assert.equal(page.posted.length, 1);
  page.panel.update(ai());
  assert.equal(page.posted.length, 1);
  page.panel.update(ai({ sharing: { active: true, sources: 2 } }));
  assert.deepEqual(page.posted.at(-1), {
    type: 'agents',
    ai: ai({ sharing: { active: true, sources: 2 } }),
    filter,
  });
  page.receive({ type: 'filter', filter: { ...filter, period: 'week' } });
  assert.deepEqual(state.get(AGENT_FILTER_KEY), { ...filter, period: 'week' });
  assert.equal(page.filtered(), 1, 'another period is no change of chips or sort');
});

test('a filter message works without state, and a failing state write is ignored', async () => {
  const bare = setup();
  bare.resolve();
  bare.receive({ type: 'filter', filter: { activeOnly: true } });
  bare.panel.update(ai());
  assert.equal(bare.view.description, '2 of 2 sessions · 1.7k · not sharing');
  const failing = setup({
    state: { get: () => undefined, update: () => Promise.reject(new Error('disk full')) },
  });
  failing.resolve();
  failing.receive({ type: 'filter', filter: NO_FILTER });
  await new Promise((resolve) => setImmediate(resolve));
  const throwing = setup({
    state: {
      get: () => undefined,
      update: () => {
        throw new Error('sync');
      },
    },
  });
  throwing.resolve();
  assert.throws(() => throwing.receive({ type: 'filter', filter: NO_FILTER }), /sync/);
});

test('showSession and command requests go to run', () => {
  const page = setup();
  page.resolve();
  page.receive({ type: 'showSession', id: 'a' });
  page.receive({ type: 'command', command: 'shareWithAgent' });
  assert.deepEqual(page.runs, [
    { type: 'showSession', id: 'a' },
    { type: 'command', command: 'shareWithAgent' },
  ]);
});

test('malformed messages are ignored', () => {
  const page = setup();
  page.resolve();
  page.panel.update(ai());
  for (const message of [
    undefined,
    null,
    'ready',
    {},
    { type: 'nope' },
    { type: 'showSession' },
    { type: 'showSession', id: '' },
    { type: 'command', command: 'rm' },
  ])
    page.receive(message);
  assert.deepEqual(page.runs, []);
  assert.equal(page.posted.length, 1);
});

test('visibility changes and disposal tell the host, and disposal releases the listeners', () => {
  const page = setup();
  page.resolve();
  assert.equal(page.visibility(), 1);
  page.changed();
  assert.equal(page.visibility(), 2);
  page.disposed();
  assert.equal(page.visibility(), 3);
  assert.deepEqual(page.disposals.sort(), ['messages', 'visibility']);
  assert.equal(page.panel.visible, false);
  page.panel.update(ai());
  assert.deepEqual(page.posted, []);
});

test('disposing a view that has been replaced keeps the new one', () => {
  const page = setup();
  page.resolve();
  const disposeFirst = page.disposer();
  page.panel.resolveWebviewView({ ...page.view, visible: true } as unknown as vscode.WebviewView);
  page.view.visible = false;
  disposeFirst();
  assert.equal(page.panel.visible, true);
});

test('the description reads the current time by default', () => {
  const panel = new AgentsPanel(
    Uri.file(repo) as unknown as vscode.Uri,
    async () => {},
    () => {},
  );
  const page = setup();
  page.resolve();
  const view = { ...page.view, description: undefined as string | undefined };
  panel.resolveWebviewView(view as unknown as vscode.WebviewView);
  panel.update(ai({ sessions: [] }));
  assert.equal(view.description, 'not sharing');
});
