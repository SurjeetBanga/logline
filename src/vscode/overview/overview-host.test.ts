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
    showSource: record('showSource', Promise.resolve()),
    stop: record('stop'),
    agentSessions: { sessionStats: () => [{ id: 'run1', serverId: 'agent:codex' }], enabled: true },
  } as any;
  return { object, calls };
}

test('each button runs its command or controller call', async () => {
  const { object, calls } = controller();
  fake.commands.clear();
  for (const command of OVERVIEW_COMMANDS.filter((name) => name !== 'addLogs')) {
    await runOverviewRequest(object, { type: 'command', command });
  }
  assert.deepEqual(fake.commands.executed, [
    'logline.showLogs',
    'logline.addConnection',
    'logline.followFile',
    'logline.showStatus',
    'logline.showAgentSessions',
    'logline.enableClaudeUsage',
    'logline.enableCodexUsage',
  ]);
  assert.deepEqual(calls, ['shareWithAgent', 'stopSharing', 'toggleTerminalCapture:true', 'setUpForAgent']);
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

test('the overview builds its AI part from the sessions and usage, and changes when usage is read', async () => {
  const { LogsController } = withVscode(
    fake.vscode,
    () => require('../logs-controller') as typeof import('../logs-controller'),
  );
  const { controllerOverview } = require('./overview-host') as typeof import('./overview-host');
  fake.settings.clear();
  const real = new LogsController(fakeContext());
  try {
    let read: (() => void) | undefined;
    let disposed = 0;
    const usage = { tokens: 0, limits: [{ window: '5h', usedPercent: 30, resetsAt: Date.now() + 60_000, asOf: 1 }] };
    const host = controllerOverview(real, () => 0, {
      latest: () => ({ codex: usage, claude: { tokens: 7, cachedShare: 0.1 }, codexOn: true, claudeOn: true }),
      onDidRead: (listener) => {
        read = listener;
        return { dispose: () => void disposed++ };
      },
    });
    const { ai } = host.view();
    assert.deepEqual(ai.codex, { window: '5h', usedPercent: 30, resetsAt: usage.limits[0]!.resetsAt });
    assert.deepEqual(ai.claude, { tokens: 7, cachedShare: 0.1 });
    assert.deepEqual(ai.sessions, []);
    assert.equal(ai.sessionsEnabled, real.agentSessions.enabled);
    let heard = 0;
    const subscription = host.onChange(() => heard++);
    read?.();
    assert.equal(heard, 1);
    subscription.dispose();
    assert.equal(disposed, 1);
    const without = controllerOverview(real, () => 0).view().ai;
    assert.deepEqual([without.codexOn, without.claudeOn, 'codex' in without], [false, false, false]);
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
