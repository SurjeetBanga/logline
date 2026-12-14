import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import type { OverviewRequest, OverviewView } from '../../protocol/overview';
import { fakeVscode, FakeMemento, ThemeColor } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';
import type { OverviewRow } from './overview-items';

class TreeItem {
  id?: string;
  description?: string;
  iconPath?: ThemeIcon;
  contextValue?: string;
  command?: { command: string; title: string; arguments?: unknown[] };
  tooltip?: string | { value: string };
  constructor(
    readonly label: string,
    readonly collapsibleState?: number,
  ) {}
}
class ThemeIcon {
  constructor(
    readonly id: string,
    readonly color?: { id: string },
  ) {}
}

interface FakeTree {
  id: string;
  visible: boolean;
  description?: string;
  message?: string;
  provider: {
    getChildren(row?: OverviewRow): OverviewRow[];
    getTreeItem(row: OverviewRow): TreeItem;
    resolveTreeItem(item: TreeItem, row: OverviewRow): TreeItem;
    onDidChangeTreeData(listener: () => void): { dispose(): void };
  };
  fireVisibility(): void;
  disposed: boolean;
}
const trees: FakeTree[] = [];
type Panel = { resolveWebviewView(view: unknown): void; visible: boolean };
const panels: { id: string; provider: Panel }[] = [];

const fake = fakeVscode({
  TreeItem,
  ThemeIcon,
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  window: {
    registerWebviewViewProvider: (id: string, provider: unknown) => {
      panels.push({ id, provider: provider as Panel });
      return { dispose() {} };
    },
    createTreeView: (id: string, options: { treeDataProvider: unknown }) => {
      let visibility: (() => void) | undefined;
      const tree: FakeTree = {
        id,
        visible: true,
        provider: options.treeDataProvider as FakeTree['provider'],
        fireVisibility: () => visibility?.(),
        disposed: false,
      };
      trees.push(tree);
      // Only what OverviewTrees uses of a tree view.
      return Object.assign(tree, {
        onDidChangeVisibility: (listener: () => void) => {
          visibility = listener;
          return { dispose() {} };
        },
        dispose: () => void (tree.disposed = true),
      }) as never;
    },
  },
});
const { OverviewTrees, OVERVIEW_POLL_MS, OVERVIEW_REFRESH_MS, CHOOSE_COMMAND, SHARING_CONTEXT, contextValue } =
  withVscode(fake.vscode, () => require('./overview-trees') as typeof import('./overview-trees'));

const baseView = (logs: number, sharing = false): OverviewView => ({
  type: 'overview',
  logs,
  errors: 0,
  errorGroups: [],
  errorGroupCount: 0,
  run: { runs: [], runnables: [{ id: 'dev', name: 'dev', origin: 'npm' as never, file: 'package.json' }] },
  fixes: [],
  requests: { list: [], total: 0, failed: 0, slow: 0 },
  bytes: 0,
  maxBytes: 1,
  status: [],
  local: [{ id: 'api', label: 'API', running: true, events: logs }],
  connections: [],
  ai: { sessionsEnabled: true, sessions: [], sharing: { active: sharing, sources: sharing ? 1 : 0 }, agents: [] },
});

function setup(
  options: {
    run?: (request: OverviewRequest) => Promise<unknown>;
    view?: (view: OverviewView) => OverviewView;
    memento?: FakeMemento;
    extensionUri?: unknown;
  } = {},
) {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  trees.length = 0;
  panels.length = 0;
  fake.messages.clear();
  fake.commands.clear();
  const clock = { now: 10_000 };
  const state = { logs: 1, sharing: false, reads: 0, opened: 0, listener: undefined as undefined | (() => void) };
  const ran: OverviewRequest[] = [];
  const host = {
    view: () => {
      state.reads++;
      const view = baseView(state.logs, state.sharing);
      return options.view ? options.view(view) : view;
    },
    onChange: (listener: () => void) => {
      state.listener = listener;
      return { dispose() {} };
    },
    run: async (request: OverviewRequest) => {
      ran.push(request);
      return options.run?.(request);
    },
    opened: () => void state.opened++,
  };
  const overview = new OverviewTrees(host, {
    state: options.memento,
    now: () => clock.now,
    extensionUri: options.extensionUri as never,
  });
  const [run, attention] = trees;
  const redraws = { run: 0, attention: 0 };
  run!.provider.onDidChangeTreeData(() => void redraws.run++);
  attention!.provider.onDidChangeTreeData(() => void redraws.attention++);
  return { overview, host, state, ran, clock, run: run!, attention: attention!, redraws };
}

test('Run and Needs attention are trees, top to bottom, and filled when shown', (t) => {
  const { overview, run, attention, state } = setup();
  t.after(() => {
    overview.dispose();
    mock.timers.reset();
  });
  assert.deepEqual(
    trees.map((tree) => tree.id),
    ['logline.run', 'logline.attention'],
  );
  assert.equal(state.opened, 1);
  assert.deepEqual(
    run.provider.getChildren().map((row) => row.label),
    ['dev'],
  );
  assert.deepEqual(
    attention.provider.getChildren().map((row) => row.label),
    ['Nothing needs you'],
  );
  assert.equal(panels.length, 0, 'no Agents page without the extension’s media');
  assert.deepEqual(run.provider.getChildren(run.provider.getChildren()[0]), [], 'rows have no children');
});

test('a row becomes a tree item with its icon, colour, actions, and the command that chooses it', (t) => {
  const { overview, run } = setup();
  t.after(() => {
    overview.dispose();
    mock.timers.reset();
  });
  const dev = run.provider.getChildren()[0]!;
  const item = run.provider.getTreeItem(dev);
  assert.equal(item.id, 'runnable:dev');
  assert.equal(item.label, 'dev');
  assert.equal(item.description, undefined);
  assert.deepEqual(item.iconPath, new ThemeIcon('play', undefined));
  assert.equal(item.contextValue, undefined, 'no actions');
  assert.deepEqual(item.command, { command: CHOOSE_COMMAND, title: 'dev', arguments: [dev] });
  assert.equal(item.tooltip, undefined, 'the tooltip is made when shown');
  const resolved = run.provider.resolveTreeItem(item, dev);
  assert.match((resolved.tooltip as { value: string }).value, /Run \*\*dev\*\*/);
});

test('a row with no request has no command and a coloured icon keeps its colour', (t) => {
  const { overview, attention } = setup();
  t.after(() => {
    overview.dispose();
    mock.timers.reset();
  });
  const clear = attention.provider.getChildren()[0]!;
  const item = attention.provider.getTreeItem(clear);
  assert.equal(item.command, undefined);
  assert.equal(attention.provider.resolveTreeItem(item, clear).tooltip, undefined);
  const red = attention.provider.getTreeItem({ id: 'x', label: 'x', icon: { id: 'error', color: 'errorForeground' } });
  assert.deepEqual(red.iconPath, new ThemeIcon('error', new ThemeColor('errorForeground')));
});

test('contextValue lists a row’s actions as tokens the menus match', () => {
  assert.equal(contextValue({ id: 'a', label: 'a' }), undefined);
  assert.equal(
    contextValue({
      id: 'a',
      label: 'a',
      actions: { stop: { type: 'stopSource', id: 'a' }, openUrl: { type: 'openUrl', id: 'a' } },
    }),
    'a:openUrl a:stop',
  );
});

test('choosing a row and its actions run their requests, and nothing runs without one', async (t) => {
  const { overview, ran } = setup();
  t.after(() => {
    overview.dispose();
    mock.timers.reset();
  });
  const row: OverviewRow = {
    id: 'run:api',
    label: 'API',
    request: { type: 'showSource', id: 'api' },
    actions: { stop: { type: 'stopSource', id: 'api' } },
  };
  await fake.commands.run(CHOOSE_COMMAND, row);
  await fake.commands.run('logline.overview.stop', row);
  await fake.commands.run('logline.overview.rerun', row);
  await fake.commands.run(CHOOSE_COMMAND);
  assert.deepEqual(ran, [
    { type: 'showSource', id: 'api' },
    { type: 'stopSource', id: 'api' },
  ]);
});

test('Share and Stop sharing in the Agents title run without a row', async (t) => {
  const { overview, ran } = setup();
  t.after(() => {
    overview.dispose();
    mock.timers.reset();
  });
  await fake.commands.run('logline.overview.share');
  await fake.commands.run('logline.overview.stopSharing');
  assert.deepEqual(ran, [
    { type: 'command', command: 'shareWithAgent' },
    { type: 'command', command: 'stopSharing' },
  ]);
});

test('a request that fails says so', async (t) => {
  const { overview } = setup({ run: () => Promise.reject(new Error('boom')) });
  t.after(() => {
    overview.dispose();
    mock.timers.reset();
  });
  await fake.commands.run(CHOOSE_COMMAND, { id: 'a', label: 'a', request: { type: 'showSource', id: 'a' } });
  assert.deepEqual(fake.messages.errors, ['Logline: boom']);
  await fake.commands.run(CHOOSE_COMMAND, { id: 'a', label: 'a', request: { type: 'showSource', id: 'a' } });
});

test('changes redraw at most once a second, and only the views whose rows changed', (t) => {
  const { overview, state, clock, redraws, run } = setup();
  t.after(() => {
    overview.dispose();
    mock.timers.reset();
  });
  const before = { ...redraws };
  state.logs = 2;
  state.listener!();
  state.listener!();
  mock.timers.tick(OVERVIEW_REFRESH_MS - 1);
  assert.deepEqual(redraws, before, 'held back until the interval passes');
  clock.now += OVERVIEW_REFRESH_MS;
  mock.timers.tick(1);
  // More logs alone change nothing on screen.
  assert.deepEqual(redraws, before);
  state.sharing = true;
  state.listener!();
  clock.now += OVERVIEW_REFRESH_MS;
  mock.timers.tick(OVERVIEW_REFRESH_MS);
  assert.deepEqual(redraws, before, 'sharing shows in Agents, not in these trees');
  assert.deepEqual(fake.commands.calls.at(-1), ['setContext', SHARING_CONTEXT, true]);
  assert.equal(run.provider.getChildren().length, 1);
});

test('a change only a tooltip shows reaches the tooltip without a redraw', (t) => {
  let errors = 1;
  const { overview, state, clock, redraws, run } = setup({
    view: (view) => ({
      ...view,
      run: {
        ...view.run,
        runs: [{ id: 'dev', label: 'npm run dev', state: 'running', startedAt: 0, errors }],
      },
    }),
  });
  t.after(() => {
    overview.dispose();
    mock.timers.reset();
  });
  const shown = run.provider.getChildren()[0];
  const before = redraws.run;
  errors = 3;
  state.listener!();
  clock.now += OVERVIEW_REFRESH_MS;
  mock.timers.tick(OVERVIEW_REFRESH_MS);
  assert.equal(redraws.run, before, 'the row looks the same');
  const item = run.provider.resolveTreeItem(run.provider.getTreeItem(shown), shown);
  assert.match(String((item.tooltip as { value: string }).value), /3 errors/);
});

test('the views poll while on screen, and read nothing while all are hidden', (t) => {
  const { overview, state, run, attention } = setup();
  t.after(() => {
    overview.dispose();
    mock.timers.reset();
  });
  const reads = state.reads;
  mock.timers.tick(OVERVIEW_POLL_MS);
  assert.equal(state.reads, reads + 1, 'polled once');
  for (const tree of [run, attention]) tree.visible = false;
  run.fireVisibility();
  assert.equal(overview.visible, false);
  state.listener!();
  mock.timers.tick(OVERVIEW_POLL_MS * 3);
  assert.equal(state.reads, reads + 1, 'nothing read while hidden');
  attention.visible = true;
  attention.fireVisibility();
  assert.equal(state.reads, reads + 2, 'read again when one is shown');
  assert.equal(state.opened, 2);
});

test('disposing stops the poll and disposes the views and commands', (t) => {
  const { overview, state } = setup();
  t.after(() => mock.timers.reset());
  overview.dispose();
  const reads = state.reads;
  mock.timers.tick(OVERVIEW_POLL_MS * 2);
  assert.equal(state.reads, reads);
  assert.ok(trees.every((tree) => tree.disposed));
  assert.equal(fake.commands.registered.has(CHOOSE_COMMAND), false);
});

test('Agents is a page that is sent the sessions while on screen, and counts as a view on screen', (t) => {
  const { overview, run, attention, state } = setup({ extensionUri: { fsPath: '/ext' } });
  t.after(() => {
    overview.dispose();
    mock.timers.reset();
  });
  assert.equal(panels[0]?.id, 'logline.agents');
  const panel = panels[0]!.provider as unknown as { update(ai: unknown): void; visible: boolean };
  const updates: unknown[] = [];
  const update = panel.update.bind(panel);
  panel.update = (ai) => {
    updates.push(ai);
    update(ai);
  };
  state.sharing = true;
  state.listener!();
  mock.timers.tick(OVERVIEW_REFRESH_MS);
  assert.ok(updates.length > 0, 'the page hears of the change');
  // With both trees hidden, the page alone keeps the views polling only while it shows.
  for (const tree of [run, attention]) tree.visible = false;
  run.fireVisibility();
  assert.equal(overview.visible, false);
});
