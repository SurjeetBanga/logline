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
    applySearch: record('applySearch', Promise.resolve()),
    searches: {
      savedSearches: () => [{ id: 's1' }],
      setWatch: (id: string, watch: boolean) => {
        calls.push(`setWatch:${id}:${watch}`);
        return id === 's1';
      },
    },
    notifications: { notify: record('notify') },
    usage: { panelAction: record('panelAction') },
  } as any;
  return { object, calls };
}

test('each button runs its command or controller call', async () => {
  const { object, calls } = controller();
  fake.commands.clear();
  for (const command of OVERVIEW_COMMANDS) {
    await runOverviewRequest(object, { type: 'command', command });
  }
  assert.deepEqual(fake.commands.executed, [
    'logline.showLogs',
    'logline.addConnection',
    'logline.followFile',
    'logline.showStatus',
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

test('a saved search is applied only when it exists', async () => {
  const { object, calls } = controller();
  await runOverviewRequest(object, { type: 'applySearch', id: 'nope' });
  assert.deepEqual(calls, []);
  await runOverviewRequest(object, { type: 'applySearch', id: 's1' });
  assert.deepEqual(calls, ['applySearch:s1']);
});

test('applying a saved search marks its watch as seen', async () => {
  const { object, calls } = controller();
  const watches = { count: () => 0, seen: (id: string) => void calls.push(`seen:${id}`) };
  await runOverviewRequest(object, { type: 'applySearch', id: 'nope' }, watches);
  await runOverviewRequest(object, { type: 'applySearch', id: 's1' }, watches);
  assert.deepEqual(calls, ['seen:s1', 'applySearch:s1']);
});

test('watching a saved search is counted and announced only when it exists', async () => {
  const { object, calls } = controller();
  await runOverviewRequest(object, { type: 'watchSearch', id: 'nope', watch: true });
  assert.deepEqual(calls, ['setWatch:nope:true']);
  calls.length = 0;
  await runOverviewRequest(object, { type: 'watchSearch', id: 's1', watch: true });
  assert.deepEqual(calls, ['setWatch:s1:true', 'panelAction:watch_search', 'notify']);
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
