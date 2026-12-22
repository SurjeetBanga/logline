import assert from 'node:assert/strict';
import test from 'node:test';
import { fakeContext, fakeVscode } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

const fake = fakeVscode();
const notices = fake.messages.said;
const settings = () =>
  fake.settings.updates.map(({ key, value, scope }) =>
    scope === 'global' ? { key, value, target: 'global' } : { key, value },
  );
const commands = fake.commands.executed;
const copied = fake.clipboard.written;
const { LogsController } = withVscode(
  fake.vscode,
  () => require('./logs-controller') as typeof import('./logs-controller'),
);

const { Alerts } = withVscode(fake.vscode, () => require('./alerts') as typeof import('./alerts'));

function setup(t: { after(fn: () => Promise<void>): void }) {
  fake.messages.clear();
  copied.length = 0;
  fake.settings.clear();
  // Terminal capture is on by default on this machine; these windows start with it turned off.
  fake.settings.set('logline.captureTerminals', false);
  fake.prompts.clear();
  const controller = new LogsController(fakeContext());
  t.after(() => controller.dispose());
  return controller;
}

test('editor features that this host or window lacks are explained instead of failing', async (t) => {
  const controller = setup(t);
  await controller.openLogSite(404);
  controller.store.add({ level: 'info', id: 1, serverId: 'api', message: 'no statement for this' });
  await controller.openLogSite(1);
  await controller.connectAgent();
  await controller.doctorAction('report');
  await controller.breakOnEvent(1);
  await controller.breakOnQuery('level:error', []);
  assert.deepEqual(notices, [
    'This event has been discarded from retained history.',
    'Logline could not find the log statement for this event in the workspace.',
    'Logline is not accepting MCP clients in this window. Turn on logline.externalAgents to connect Claude Code or Codex.',
    'Log doctor needs a VS Code host with diagnostics support.',
    'Log breakpoints need a VS Code host with debugging support.',
    'Log breakpoints need a VS Code host with debugging support.',
  ]);
});

test('sharing from an event that is gone, or choosing no runs, shares nothing', async (t) => {
  const controller = setup(t);
  controller.store.add({ level: 'info', id: 1, serverId: 'api', sessionId: 'a', message: 'first' });
  await controller.shareWithAgent(undefined, 404);
  assert.match(notices.at(-1)!, /That log event is no longer available/);

  // Choosing runs, then clearing every choice, stops sharing.
  controller.agentAccess.share(['api'], undefined, ['a']);
  fake.prompts.pick = () => [];
  await controller.shareWithAgent(undefined, undefined, undefined, true);
  assert.equal(controller.agentAccess.status().active, false);
});

test('sharing chosen runs says nothing: the Agents view shows it', async (t) => {
  const controller = setup(t);
  controller.store.add({ level: 'info', id: 1, serverId: 'api', sessionId: 'a', message: 'first' });
  fake.prompts.pick = (items) => items;
  await controller.shareWithAgent(undefined, undefined, undefined, true);
  assert.equal(controller.agentAccess.status().active, true);
  assert.ok(!notices.some((notice) => /now shared with agents/.test(notice)));
  assert.deepEqual(fake.messages.buttons, []);
});

test('terminal capture is switched in the workspace settings and takes effect at once', async (t) => {
  const controller = setup(t);
  await controller.toggleTerminalCapture(true);
  await controller.toggleTerminalCapture(false);
  assert.deepEqual(settings(), [
    { key: 'captureTerminals', value: true },
    { key: 'captureTerminals', value: false },
  ]);
});

test('connecting an agent where the bridge is not running is counted as unavailable', async (t) => {
  const controller = setup(t);
  const recorded: unknown[][] = [];
  controller.usage = { record: (...args: unknown[]) => recorded.push(args) } as any;
  await controller.connectAgent('claude');
  assert.deepEqual(recorded, [['agent_setup', { agent: 'claude', outcome: 'unavailable' }]]);
});

test('sharing logs with an agent is counted with how it was shared', async (t) => {
  const controller = setup(t);
  const shares: { how: string; sources: number; events: number }[] = [];
  controller.usage = {
    enabled: true,
    shared: (how: string, sources: number, events: number) => shares.push({ how, sources, events }),
    record() {},
    capture() {},
    milestone() {},
  } as any;
  controller.store.add({ level: 'info', id: 1, serverId: 'api', sessionId: 'a', message: 'ready' });
  await controller.shareWithAgent(['api'], undefined, ['a']);
  assert.deepEqual(shares, [{ how: 'runs', sources: 1, events: 1 }]);
});

test('a search counts once it stops changing, not once a keystroke, and the summary reads the window', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = setup(t);
  const searches: { operators: string[]; fields: string[] }[] = [];
  const recorded: string[] = [];
  controller.usage = {
    enabled: true,
    search: (operators: Iterable<string>, fields: Iterable<string>) =>
      searches.push({ operators: [...operators], fields: [...fields] }),
    record: (event: string) => recorded.push(event),
    capture() {},
    milestone() {},
  } as any;
  // A search the panel restores when it opens was not typed now.
  controller.snapshot({ type: 'snapshot', query: 'service:api', limit: 50 } as any);
  t.mock.timers.tick(1500);
  assert.deepEqual(searches, [], 'the restored search is not counted');
  for (const query of ['l', 'le', 'level:', 'level:er', 'level:error'])
    controller.snapshot({ type: 'snapshot', query, limit: 50 } as any);
  t.mock.timers.tick(1500);
  controller.snapshot({ type: 'snapshot', query: 'level:error', limit: 50 } as any);
  t.mock.timers.tick(1500);
  assert.deepEqual(searches, [{ operators: ['field'], fields: ['level'] }]);
  controller.snapshot({ type: 'snapshot', query: '', limit: 50 } as any);
  t.mock.timers.tick(1500);
  assert.equal(searches.length, 1, 'clearing the search is not one');
  controller.snapshot({ type: 'snapshot', query: 'timeout | count by route', limit: 50 } as any);
  t.mock.timers.tick(1500);
  assert.deepEqual(searches[1], { operators: ['summary'], fields: [] }, 'that it summarizes, never by what');
  await controller.startTour();
  assert.deepEqual(recorded, ['tour']);
  const summary = controller.usageSummary();
  assert.equal(summary.eventsCaptured(), 0);
  assert.equal(summary.sources(), 0);
  assert.equal(summary.trimmed(), false);
  assert.deepEqual(summary.connections(), {});
  assert.equal(typeof summary.memoryMb(), 'number');
});

test('Ask Copilot asks later whether it helped, only once the chat opened', async (t) => {
  const controller = setup(t);
  let followUps = 0;
  controller.usage = { record() {}, askWhetherCopilotHelped: () => followUps++ } as any;
  (controller.agentAccess as any).status = () => ({ active: true, shareId: 's1', sources: [] });
  (controller as any).openChat = async () => false;
  await controller.askCopilot();
  assert.equal(followUps, 0, 'no chat, nothing to ask about');
  (controller as any).openChat = async () => true;
  await controller.askCopilot();
  assert.equal(followUps, 1);
});

test('the newest local address a run printed is found for the browser, and each run start is heard', (t) => {
  const controller = setup(t);
  const started: string[] = [];
  controller.runStarted = (record) => started.push(record.id);
  const say = (line: string, serverId: string, sessionId: string) =>
    controller.ingestion.accept(line, 'stdout', { serverId, server: serverId, sessionId });
  assert.equal(controller.recentLocalUrl(), undefined);
  const run = (id: string, serverId: string, sourceKind: 'browser' | 'remote') =>
    controller.registry.records.set(id, {
      id,
      serverId,
      server: serverId,
      status: 'running',
      startedAt: 1,
      events: 0,
      sourceKind,
    });
  run('browser-1', 'browser:localhost:9999', 'browser');
  run('conn-1', 'conn:prod', 'remote');
  say('  ➜  Local:   http://localhost:5173/', 'web', 'web-1');
  say('listening on http://0.0.0.0:8000 and http://127.0.0.1:8001', 'api', 'api-1');
  say('{"message":"GET http://localhost:9999/ 200","kind":"request"}', 'browser:localhost:9999', 'browser-1');
  say('fetched http://localhost:7777', 'conn:prod', 'conn-1');
  assert.equal(
    controller.recentLocalUrl(),
    'http://127.0.0.1:8001',
    'the newest, and not a browser’s or a connection’s',
  );
  assert.equal(controller.recentLocalUrl('web-1'), 'http://localhost:5173/');
  assert.equal(controller.recentLocalUrl('none'), undefined);
  controller.registry.records.set('web-1', {
    id: 'web-1',
    serverId: 'web',
    server: 'web',
    status: 'running',
    startedAt: 1,
    events: 1,
  });
  assert.deepEqual(started, ['browser-1', 'conn-1', 'web-1']);
  // The look is bounded: an address further back than it reaches is not found, and nothing reads the whole store.
  for (let line = 0; line < 600; line++) say(`request ${line} handled`, 'api', 'api-1');
  assert.equal(controller.recentLocalUrl(), undefined);
  // Stopping reaches the browser too; with none open it does nothing.
  controller.stop('browser:localhost:9999');
  controller.stop();
  assert.equal(controller.browser.active, undefined);
});

test('the empty panel’s buttons capture terminals, open a log file, add a connection, run a command, and start the agent setup', async (t) => {
  const controller = setup(t);
  const entries: unknown[] = [];
  controller.usage = {
    record: (event: string, properties: unknown) => entries.push([event, properties]),
    panelAction() {},
    shared() {},
    sharingStopped() {},
    touch() {},
  } as unknown as typeof controller.usage;
  commands.length = 0;
  await controller.handleMessage(() => {}, { type: 'emptyAction', action: 'capture' });
  assert.deepEqual(settings(), [{ key: 'captureTerminals', value: true }]);
  assert.equal(controller.terminalCapture.isEnabled, true);
  await controller.handleMessage(() => {}, { type: 'emptyAction', action: 'openFile' });
  assert.ok(commands.includes('logline.followFile'));
  await controller.handleMessage(() => {}, { type: 'emptyAction', action: 'connection' });
  assert.ok(commands.includes('logline.addConnection'));
  await controller.handleMessage(() => {}, { type: 'emptyAction', action: 'runCommand' });
  assert.ok(commands.includes('logline.runCommand'));
  // No agent is found here and the share warning is refused, so the setup stops after capture.
  fake.messages.answer = undefined;
  await controller.handleMessage(() => {}, { type: 'emptyAction', action: 'agent' });
  assert.equal(controller.agentAccess.status().active, false);
  assert.equal(entries.filter(([event]: any) => event === 'entry').length, 5);
  assert.deepEqual(entries[0], ['entry', { from: 'empty_state' }]);
  // Capture Everywhere saves the setting for every workspace.
  fake.settings.updates.length = 0;
  await controller.toggleTerminalCapture(true, true);
  assert.deepEqual(settings(), [{ key: 'captureTerminals', value: true, target: 'global' }]);
});

test('a window with no folder open captures for itself, shows it, and keeps it until the setting agrees', async (t) => {
  const controller = setup(t);
  fake.settings.writeError = new Error('Unable to write to Workspace Settings');
  t.after(async () => void (fake.workspace.folders = undefined));
  const changed = () => fake.settings.fire();
  const captureShown = () => controller.snapshot({ type: 'snapshot' } as never).captureTerminals;
  assert.equal(await controller.toggleTerminalCapture(true), false, 'nothing was saved');
  assert.equal(controller.terminalCapture.isEnabled, true);
  assert.equal(captureShown(), true, 'the panel shows what the window does, not the setting');
  // Another setting changing, with this one still off, does not switch the window's capture off.
  changed();
  assert.equal(controller.terminalCapture.isEnabled, true);
  // Off is what the setting says, so there is nothing to save and the window follows the setting again.
  assert.equal(await controller.toggleTerminalCapture(false), true);
  assert.equal(captureShown(), false, 'and it can be turned off again');
  fake.settings.set('logline.captureTerminals', true);
  changed();
  assert.equal(
    controller.terminalCapture.isEnabled,
    true,
    'capture turned on everywhere, in another window, reaches it',
  );
  // Turned off against the setting, it stays off until the setting agrees, and follows it from then on.
  assert.equal(await controller.toggleTerminalCapture(false), false);
  changed();
  assert.equal(controller.terminalCapture.isEnabled, false);
  fake.settings.set('logline.captureTerminals', false);
  changed();
  fake.settings.set('logline.captureTerminals', true);
  changed();
  assert.equal(controller.terminalCapture.isEnabled, true);
});

test('settings that cannot be written fail a toggle, but not the agent setup, which says so', async (t) => {
  const controller = setup(t);
  fake.settings.writeError = new Error('Unable to write to Workspace Settings');
  fake.workspace.folders = ['/work/shop'];
  t.after(async () => void (fake.workspace.folders = undefined));
  await assert.rejects(controller.toggleTerminalCapture(true), /Unable to write/);
  assert.equal(controller.terminalCapture.isEnabled, false);
  fake.messages.answer = undefined;
  await controller.setUpForAgent(undefined);
  assert.equal(controller.terminalCapture.isEnabled, true);
  assert.ok(
    notices.some((notice) => /on for this window only: the setting could not be saved \(Unable to write/.test(notice)),
    'the window-only capture is said',
  );
  assert.match(notices.at(-1)!, /Share logs with agent\?/, 'the setup went on to ask about sharing');
  // The setting already says off, so the toggle turns this window's capture off without a write.
  assert.equal(await controller.toggleTerminalCapture(false), true);
  assert.equal(controller.terminalCapture.isEnabled, false);
});

test('capture chosen for every workspace holds in a workspace whose own setting says off', async (t) => {
  const controller = setup(t);
  fake.workspace.folders = ['/work/shop'];
  t.after(async () => void (fake.workspace.folders = undefined));
  await controller.toggleTerminalCapture(false);
  fake.settings.set('logline.captureTerminals', false, 'workspace');
  assert.equal(await controller.toggleTerminalCapture(true, true), true);
  assert.equal(controller.terminalCapture.isEnabled, true);
  fake.settings.fire();
  assert.equal(controller.terminalCapture.isEnabled, true, 'the window keeps the yes it was given');
});

test('an alert follows its setting, reads what the window captures, and is cleared with the logs', async (t) => {
  const controller = setup(t);
  const alerts = (controller.alerts = new Alerts(controller));
  t.after(async () => alerts.dispose());
  await fake.settings
    .configuration('logline')
    .update('alerts', [{ name: 'api errors', kind: 'errorRate', source: 'api' }], true);
  const fail = () => {
    for (let index = 0; index < 20; index++)
      controller.ingestion.accept('{"level":"error","status":500}', 'stdout', {
        serverId: 'api',
        server: 'api',
        sessionId: 'run',
      });
    alerts.refresh();
  };
  fail();
  assert.deepEqual(
    alerts.views().map(({ name, text }) => `${name}: ${text}`),
    ['api errors: 100% failing'],
  );
  controller.clear();
  assert.deepEqual(alerts.views(), []);
  fail();
  assert.equal(alerts.views().length, 1, 'and it goes on with what comes after');
  await fake.settings.configuration('logline').update('alerts', [], true);
  assert.deepEqual(alerts.views(), []);
});
