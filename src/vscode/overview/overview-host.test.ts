import assert from 'node:assert/strict';
import test from 'node:test';
import { OVERVIEW_COMMANDS } from '../../protocol/overview';
import { fakeContext, fakeVscode } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

const fake = fakeVscode();
const { runOverviewRequest } = withVscode(
  fake.vscode,
  () => require('./overview-host') as typeof import('./overview-host'),
);

function controller() {
  const calls: string[] = [];
  const record =
    (name: string, result?: unknown) =>
    (...args: unknown[]) => {
      calls.push([name, ...args].join(':'));
      return result;
    };
  const object = {
    shareWithAgent: record('shareWithAgent', Promise.resolve()),
    stopSharing: record('stopSharing'),
    toggleTerminalCapture: record('toggleTerminalCapture', Promise.resolve()),
    setUpForAgent: record('setUpForAgent', Promise.resolve()),
    requests: { openShare: record('openShare', Promise.resolve()) },
    showSource: record('showSource', Promise.resolve()),
    showQuery: record('showQuery', Promise.resolve()),
    showTrace: record('showTrace', Promise.resolve()),
    investigator: {
      fixAgain: record('fixAgain', Promise.resolve()),
      showFix: record('showFix', Promise.resolve()),
      dismissFix: record('dismissFix'),
      investigate: (target: unknown, agent: unknown, from: string) => {
        calls.push(`investigate:${JSON.stringify(target)}:${String(agent)}:${from}`);
        return Promise.resolve();
      },
    },
    stop: record('stop'),
    agentSessions: { sessionStats: () => [{ id: 'run1', serverId: 'agent:codex' }], enabled: true },
  } as any;
  return { object, calls };
}

test('each button runs its command or controller call', async () => {
  const { object, calls } = controller();
  fake.commands.clear();
  for (const command of OVERVIEW_COMMANDS.filter((name) => name !== 'addLogs' && name !== 'pickRunnable')) {
    await runOverviewRequest(object, { type: 'command', command });
  }
  assert.deepEqual(fake.commands.executed, [
    'logline.showLogs',
    'logline.addConnection',
    'logline.followFile',
    'logline.showStatus',
    'logline.showAgentSessions',
  ]);
  assert.deepEqual(calls, [
    'shareWithAgent',
    'stopSharing',
    'toggleTerminalCapture:true',
    'setUpForAgent',
    // Show all opens Analyze on the app's errors, each group with its own Fix.
    'showQuery:level:>=error -serverId:agent:*:analysis',
    'openShare',
  ]);
});

test('sources are shown and stopped through the controller, and ready does nothing', async () => {
  const { object, calls } = controller();
  await runOverviewRequest(object, { type: 'ready' });
  await runOverviewRequest(object, { type: 'showSource', id: 'a' });
  await runOverviewRequest(object, { type: 'stopSource', id: 'b' });
  assert.deepEqual(calls, ['showSource:a', 'stop:b']);
});

test('an agent session is shown through its source and run, only when it is being listed', async () => {
  const { object, calls } = controller();
  await runOverviewRequest(object, { type: 'showSession', id: 'nope' });
  assert.deepEqual(calls, []);
  await runOverviewRequest(object, { type: 'showSession', id: 'run1' });
  assert.deepEqual(calls, ['showSource:agent:codex:run1']);
});

test('Add logs offers the ways to bring logs in and runs the one chosen', async () => {
  const { object } = controller();
  fake.commands.clear();
  fake.prompts.pick = (items: { command: string }[]) => items.find((item) => item.command === 'logline.followFile');
  await runOverviewRequest(object, { type: 'command', command: 'addLogs' });
  assert.equal(fake.prompts.picks.at(-1)?.options?.title, 'Add logs');
  assert.deepEqual(
    (fake.prompts.picks.at(-1)!.items as { command: string }[]).map((item) => item.command),
    [
      'logline.runCommand',
      'logline.followFile',
      'logline.followSystemLog',
      'logline.followDocker',
      'logline.followKubernetes',
      'logline.openBrowser',
      'logline.enableTerminalCapture',
      'logline.showAgentSessions',
    ],
  );
  assert.deepEqual(fake.commands.executed, ['logline.followFile']);
  fake.commands.clear();
  fake.prompts.pick = () => undefined;
  await runOverviewRequest(object, { type: 'command', command: 'addLogs' });
  assert.deepEqual(fake.commands.executed, []);
});

test('an error group is shown or handed to an agent only when Needs attention lists it', async () => {
  const { object, calls } = controller();
  const group = (key: string, extra = {}) => ({ key, message: `boom ${key}`, count: 3, sampleIds: [4, 9], ...extra });
  const groups = () => [group('a', { query: '"boom a"', location: 'src/a.ts:1' }), group('b')];
  await runOverviewRequest(object, { type: 'showError', key: 'nope' }, { errorGroups: groups });
  await runOverviewRequest(object, { type: 'investigateError', key: 'nope' }, { errorGroups: groups });
  await runOverviewRequest(object, { type: 'showError', key: 'a' });
  assert.deepEqual(calls, []);
  await runOverviewRequest(object, { type: 'showError', key: 'a' }, { errorGroups: groups });
  await runOverviewRequest(object, { type: 'showError', key: 'b' }, { errorGroups: groups });
  await runOverviewRequest(object, { type: 'investigateError', key: 'a' }, { errorGroups: groups });
  await runOverviewRequest(object, { type: 'investigateError', key: 'b' }, { errorGroups: groups });
  assert.deepEqual(calls, [
    'showQuery:"boom a"::Error: boom a',
    'showQuery:id:9::Error: boom b',
    `investigate:${JSON.stringify({ message: 'boom a', eventId: 9, query: '"boom a"', count: 3, location: 'src/a.ts:1' })}:undefined:overview`,
    `investigate:${JSON.stringify({ message: 'boom b', eventId: 9, count: 3 })}:undefined:overview`,
  ]);
});

test('an error group from one source selects it in the rail, and the search box names the group', async () => {
  const { object, calls } = controller();
  const groups = () => [
    {
      key: 'a',
      message: 'Error: connect ECONNREFUSED 127.0.0.1:5432',
      count: 3,
      sampleIds: [4],
      query: 'q',
      serverId: 'dev',
    },
  ];
  await runOverviewRequest(object, { type: 'showError', key: 'a' }, { errorGroups: groups });
  assert.deepEqual(calls, ['showSource:dev::q:Error: ECONNREFUSED 127.0.0.1:5432']);
});

test('Needs attention groups the retained errors, again only when they change, and leaves agent sources out', async () => {
  const { LogsController } = withVscode(
    fake.vscode,
    () => require('../logs-controller') as typeof import('../logs-controller'),
  );
  const { controllerOverview } = require('./overview-host') as typeof import('./overview-host');
  fake.settings.clear();
  const real = new LogsController(fakeContext());
  try {
    const add = (id: number, message: string) =>
      real.store.add({ level: 'error', id, serverId: 'api', server: 'API', sessionId: 'a', message });
    add(1, 'Database timeout');
    add(2, 'Database timeout');
    add(3, 'Cache miss storm');
    let ids = [1, 2, 3];
    let finds = 0;
    const find = real.store.find.bind(real.store);
    real.store.find = (id: number) => (finds++, find(id));
    const host = controllerOverview(real, { ids: () => ids });
    const first = host.view();
    assert.equal(first.errors, 3);
    assert.equal(first.errorGroupCount, 2);
    assert.deepEqual(
      first.errorGroups.map((group) => [group.message, group.count]),
      [
        ['Database timeout', 2],
        ['Cache miss storm', 1],
      ],
    );
    assert.equal(finds, 3);
    host.view();
    assert.equal(finds, 3, 'unchanged errors are not grouped again');
    add(4, 'Cache miss storm');
    ids = [1, 2, 3, 4];
    assert.equal(host.view().errorGroups[1].count, 2);
    assert.equal(finds, 7);
    // A failed tool call of an agent's session is the agent's error, not the app's: it is neither listed nor counted.
    real.store.add({
      level: 'error',
      id: 5,
      serverId: 'agent:claude-code',
      server: 'Claude Code',
      sessionId: 's',
      message: 'Bash cat /missing',
      fields: { kind: 'agent' },
    });
    // An app's own error that carries `kind: agent` is still the app's.
    real.store.add({ level: 'error', id: 6, serverId: 'cmd:1', message: 'payment failed', fields: { kind: 'agent' } });
    ids = [1, 2, 3, 4, 5, 6];
    const withAgent = host.view();
    assert.equal(withAgent.errors, 5);
    assert.ok(!withAgent.errorGroups.some((group) => group.message.startsWith('Bash')));
    assert.ok(withAgent.errorGroups.some((group) => group.message === 'payment failed'));
    assert.deepEqual(first.ai.sessions, []);
    assert.equal(first.ai.sessionsEnabled, real.agentSessions.enabled);
    assert.equal('codex' in first.ai, false);
  } finally {
    await real.dispose();
  }
});

test('a Status fix runs only when Show Status offers it now', async () => {
  const { LogsController } = withVscode(
    fake.vscode,
    () => require('../logs-controller') as typeof import('../logs-controller'),
  );
  fake.settings.clear();
  fake.settings.set('logline.captureTerminals', false);
  const real = new LogsController(fakeContext());
  try {
    const { statusItems } = require('../../core/status') as typeof import('../../core/status');
    const { statusInput } = require('../status/status') as typeof import('../status/status');
    const offered = statusItems(statusInput(real)).find((item) => item.action);
    assert.ok(offered?.action, 'some line offers a fix in a fresh window');
    fake.commands.clear();
    await runOverviewRequest(real, { type: 'runStatus', area: 'No such area' });
    assert.deepEqual(fake.commands.executed, []);
    await runOverviewRequest(real, { type: 'runStatus', area: offered.area });
    assert.deepEqual(fake.commands.executed, [offered.action.command]);
  } finally {
    await real.dispose();
  }
});

function runController(retained = 0) {
  const calls: string[] = [];
  const usage: { name: string; props: any }[] = [];
  const actions: string[] = [];
  const records = new Map<string, unknown>();
  const object = {
    runner: { run: (command: string) => calls.push(`run:${command}`) },
    registry: { records },
    store: { stats: () => ({ retained }) },
    usage: {
      record: (name: string, props: unknown) => usage.push({ name, props }),
      overviewAction: (action: string) => actions.push(action),
    },
    showSource: async (id: string) => void calls.push(`showSource:${id}`),
    stop: (id: string) => calls.push(`stop:${id}`),
  } as any;
  return { object, calls, usage, actions, records };
}

const dev = {
  id: 'run:npm:app:dev',
  name: 'dev',
  origin: 'npm' as const,
  file: 'package.json',
  command: 'npm run dev',
};
const listed = {
  get: () => [dev],
  find: (id: string) => (id === dev.id ? dev : undefined),
};

test('runRunnable runs only a runnable the lookups list, and counts it', async () => {
  fake.workspace.trusted = true;
  const { object, calls, usage } = runController(0);
  await runOverviewRequest(object, { type: 'runRunnable', id: 'run:npm:app:evil' }, { runnables: listed });
  await runOverviewRequest(object, { type: 'runRunnable', id: dev.id });
  assert.deepEqual(calls, []);
  assert.deepEqual(usage, []);
  await runOverviewRequest(object, { type: 'runRunnable', id: dev.id }, { runnables: listed });
  assert.deepEqual(calls, ['run:npm run dev', `showSource:${dev.id}`]);
  assert.deepEqual(usage, [{ name: 'run_from_overview', props: { origin: 'npm', again: false, first: true } }]);
  const later = runController(10);
  await runOverviewRequest(later.object, { type: 'runRunnable', id: dev.id }, { runnables: listed });
  assert.deepEqual(later.usage[0].props.first, false);
});

test('each request from the side bar counts what it asked for, a command by its name', async () => {
  const { object, actions } = runController();
  await runOverviewRequest(object, { type: 'ready' });
  await runOverviewRequest(object, { type: 'showSource', id: dev.id });
  await runOverviewRequest(object, { type: 'command', command: 'showLogs' });
  assert.deepEqual(actions, ['showSource', 'showLogs']);
});

test('a rerun that started counts again, and one that did not start does not', async () => {
  fake.workspace.trusted = true;
  const { object, usage, records } = runController(3);
  await runOverviewRequest(object, { type: 'rerun', id: 'unknown' }, { runnables: listed });
  assert.deepEqual(usage, []);
  records.set('r1', { id: 'r1', serverId: dev.id, server: 'dev', status: 'exited', startedAt: 1, events: 0 });
  await runOverviewRequest(object, { type: 'rerun', id: dev.id }, { runnables: listed });
  assert.deepEqual(usage, [{ name: 'run_from_overview', props: { origin: 'npm', again: true, first: false } }]);
  records.set('r2', {
    id: 'r2',
    serverId: 'custom',
    server: 'make',
    status: 'exited',
    startedAt: 1,
    events: 0,
    owned: true,
    command: 'make',
  });
  await runOverviewRequest(object, { type: 'rerun', id: 'custom' });
  assert.equal((usage as any[])[1].props.origin, 'command');
});

test('openUrl opens only the address the lookups give for that id', async () => {
  const { object } = runController();
  fake.opened.length = 0;
  const url = (id: string) => (id === 'a' ? 'http://localhost:3000/' : undefined);
  await runOverviewRequest(object, { type: 'openUrl', id: 'b' }, { url });
  await runOverviewRequest(object, { type: 'openUrl', id: 'a' });
  assert.deepEqual(fake.opened, []);
  await runOverviewRequest(object, { type: 'openUrl', id: 'a' }, { url });
  assert.deepEqual(fake.opened, ['http://localhost:3000/']);
});

test('the pickRunnable command shows a quick pick of the runnables', async () => {
  fake.workspace.trusted = true;
  const { object, calls } = runController();
  fake.prompts.clear();
  fake.commands.clear();
  fake.prompts.pick = (items: unknown[]) => items[0];
  await runOverviewRequest(object, { type: 'command', command: 'pickRunnable' }, { runnables: listed });
  assert.deepEqual(fake.prompts.labels, ['dev', 'Run another command…']);
  assert.equal(fake.prompts.picks.at(-1)?.options?.title, 'Run with Logline');
  assert.deepEqual(calls, ['run:npm run dev', `showSource:${dev.id}`]);
});

test('a fix request again, show, or dismiss goes to the investigator, and changes opens source control', async () => {
  const { object, calls } = controller();
  fake.commands.clear();
  for (const action of ['again', 'show', 'dismiss'] as const)
    await runOverviewRequest(object, { type: 'fix', id: '4', action });
  assert.deepEqual(calls, ['fixAgain:4', 'showFix:4', 'dismissFix:4']);
  assert.deepEqual(fake.commands.executed, []);
  await runOverviewRequest(object, { type: 'fix', id: '4', action: 'changes' });
  assert.deepEqual(fake.commands.executed, ['workbench.view.scm']);
  assert.equal(calls.length, 3, 'the investigator is not asked about the changes');
});

test('a fix request without an investigator does nothing', async () => {
  const { object, calls } = controller();
  object.investigator = undefined;
  fake.commands.clear();
  for (const action of ['again', 'show', 'changes', 'dismiss'] as const)
    await runOverviewRequest(object, { type: 'fix', id: '4', action });
  assert.deepEqual(calls, []);
  assert.deepEqual(fake.commands.executed, []);
});

const served = (operation: string, extra: Record<string, unknown> = {}) => ({
  operation,
  count: 1,
  errors: 0,
  at: 0,
  eventId: 7,
  ...extra,
});

test('showRequest shows only a listed operation, its trace when asked and it has one, and else its logs', async () => {
  const { object, calls } = controller();
  const known: Record<string, ReturnType<typeof served>> = {
    'GET /orders/*': served('GET /orders/*', { traceId: 'abc' }),
    'GET /plain': served('GET /plain'),
    'GET https://x.test': served('GET https://x.test', { eventId: 9 }),
  };
  const request = (operation: string) => known[operation];
  await runOverviewRequest(object, { type: 'showRequest', operation: 'GET /nope' }, { request });
  await runOverviewRequest(object, { type: 'showRequest', operation: 'GET /orders/*' });
  assert.deepEqual(calls, [], 'an operation that is not listed does nothing');
  await runOverviewRequest(object, { type: 'showRequest', operation: 'GET /orders/*' }, { request });
  await runOverviewRequest(object, { type: 'showRequest', operation: 'GET /orders/*', trace: true }, { request });
  await runOverviewRequest(object, { type: 'showRequest', operation: 'GET /plain', trace: true }, { request });
  await runOverviewRequest(object, { type: 'showRequest', operation: 'GET https://x.test' }, { request });
  assert.deepEqual(calls, ['showQuery:path:/orders/*', 'showTrace:abc', 'showQuery:path:/plain', 'showQuery:id:9']);
});

test('Needs attention lists the requests the store took, and showRequest opens a listed one', async () => {
  const { LogsController } = withVscode(
    fake.vscode,
    () => require('../logs-controller') as typeof import('../logs-controller'),
  );
  const { controllerOverview } = require('./overview-host') as typeof import('./overview-host');
  fake.settings.clear();
  const real = new LogsController(fakeContext());
  try {
    const add = (id: number, path: string, fields: Record<string, unknown> = {}) =>
      real.store.add({
        level: 'info',
        id,
        serverId: 'api',
        server: 'API',
        sessionId: 'a',
        message: `GET ${path}`,
        fields: { method: 'GET', path, ...fields },
      });
    const host = controllerOverview(real, { ids: () => [] });
    assert.equal(host.view().requests.total, 0);
    add(1, '/orders/1', { statusCode: 200, durationMs: 12 });
    add(2, '/orders/2', { statusCode: 500, durationMs: 1500, traceId: 'trace-1' });
    add(3, '/health');
    const { requests } = host.view();
    assert.equal(requests.total, 2);
    assert.equal(requests.failed, 1);
    assert.equal(requests.slow, 1);
    assert.deepEqual(
      requests.list.map((item) => [item.operation, item.count, item.trace]),
      [
        ['GET /health', 1, false],
        ['GET /orders/*', 2, true],
      ],
    );
    assert.equal(host.view().requests.list[1].count, 2, 'events are not read twice');
    const queries: string[] = [];
    const traces: string[] = [];
    real.showQuery = (query: string) => (queries.push(query), Promise.resolve());
    real.showTrace = (id: string) => (traces.push(id), Promise.resolve());
    await host.run({ type: 'showRequest', operation: 'GET /orders/*' });
    await host.run({ type: 'showRequest', operation: 'GET /orders/*', trace: true });
    await host.run({ type: 'showRequest', operation: 'GET /unlisted' });
    assert.deepEqual(queries, ['path:/orders/*']);
    assert.deepEqual(traces, ['trace-1']);
  } finally {
    await real.dispose();
  }
});

test('agentUsage carries only the agents whose usage is read, once they used something', () => {
  const { agentUsage } = require('./overview-host') as typeof import('./overview-host');
  const limit = { window: '5h', usedPercent: 40, resetsAt: 9, asOf: 1 };
  const usage = (codexOn: boolean, claudeOn: boolean, tokens = 100) => ({
    latest: () => ({
      codex: { tokens, limits: tokens ? [limit] : [] },
      claude: { tokens, cachedShare: 0.5 },
      codexOn,
      claudeOn,
    }),
    onDidRead: () => ({ dispose() {} }),
  });
  assert.equal(agentUsage(undefined), undefined);
  assert.deepEqual(agentUsage(usage(true, true)), {
    codex: { tokens: 100, limits: [{ window: '5h', usedPercent: 40, resetsAt: 9 }] },
    claude: { tokens: 100, cachedShare: 0.5 },
  });
  assert.deepEqual(agentUsage(usage(false, true)), { claude: { tokens: 100, cachedShare: 0.5 } });
  assert.equal(agentUsage(usage(true, true, 0)), undefined, 'nothing used yet');
  assert.equal(agentUsage(usage(false, false)), undefined);
  // While costs are shown, today's tokens of a priced model carry their cost.
  const { pricing } = require('../../core/model-prices') as typeof import('../../core/model-prices');
  const opus = { 'claude-opus-5-5': { input: 1e6, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 } };
  const priced = {
    latest: () => ({
      codex: { tokens: 5, limits: [], models: { unknown: opus['claude-opus-5-5'] } },
      claude: { tokens: 1e6, cachedShare: 0, models: opus },
      codexOn: true,
      claudeOn: true,
    }),
    onDidRead: () => ({ dispose() {} }),
  };
  assert.deepEqual(agentUsage(priced, pricing()), {
    codex: { tokens: 5, limits: [] },
    claude: { tokens: 1e6, cachedShare: 0, cost: 4 },
  });
  assert.equal(agentUsage(priced, pricing({ showCost: false }))?.claude?.cost, undefined);
  // With more than today read, an agent used only on earlier days has each period and day, priced.
  const calendar = {
    today: '2026-12-20',
    spans: [
      { period: 'today' as const, from: '2026-12-20' },
      { period: 'month' as const, from: '2026-12-01' },
    ],
  };
  const none = { tokens: 0, models: {} };
  const spent = { tokens: 1e6, models: opus };
  const periods = { today: none, month: spent };
  const days = { '2026-11-30': spent, '2026-12-02': spent, '2026-12-20': none };
  const back = (claude: object) => ({
    latest: () => ({
      codex: { tokens: 0, limits: [], periods: { today: none } },
      claude: { tokens: 0, cachedShare: 0, ...claude },
      codexOn: true,
      claudeOn: true,
      calendar,
    }),
    onDidRead: () => ({ dispose() {} }),
  });
  assert.deepEqual(agentUsage(back({ periods, days, reading: 0.5 }), pricing()), {
    calendar,
    claude: {
      tokens: 0,
      cachedShare: 0,
      periods: { today: { tokens: 0 }, month: { tokens: 1e6, cost: 4 } },
      days: [{ day: '2026-12-02', tokens: 1e6, cost: 4 }],
      reading: 0.5,
    },
  });
  assert.deepEqual(agentUsage(back({ tokens: 5 })), { calendar, claude: { tokens: 5, cachedShare: 0 } });
  assert.equal(agentUsage(back({})), undefined);
});

test('an alert is shown, changed, and removed by its name', async () => {
  const { object, calls } = controller();
  await runOverviewRequest(object, { type: 'showAlert', name: 'a' });
  const record = (name: string) => async (alert: string) => void calls.push(`${name}:${alert}`);
  object.alerts = { show: record('show'), edit: record('edit'), remove: record('remove') };
  for (const type of ['showAlert', 'editAlert', 'removeAlert'] as const)
    await runOverviewRequest(object, { type, name: 'a' });
  assert.deepEqual(calls, ['show:a', 'edit:a', 'remove:a']);
});
