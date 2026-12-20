import assert from 'node:assert/strict';
import test from 'node:test';
import { FakeMemento, fakeContext, fakeVscode } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

type Choice = { sourceId: string; runId: string };
let choices: Choice[] = [];
let pick: (items: Choice[]) => Choice[] | undefined = (items) => items;
let confirm: () => string | undefined | Promise<string | undefined> = () => 'Share logs';
const preferences = new Map<string, unknown>();
const fake = fakeVscode();
const notices = fake.messages.info;
const warnings = fake.messages.notices.warning;
fake.prompts.pick = (items: Choice[]) => {
  choices = items;
  return pick(items);
};
const { LogsController } = withVscode(
  fake.vscode,
  () => require('../logs-controller') as typeof import('../logs-controller'),
);

function setup(t: { after(fn: () => Promise<void>): void }) {
  fake.messages.clear();
  fake.messages.answer = (notice) => (notice.severity === 'warning' ? confirm() : undefined);
  choices = [];
  pick = (items) => items;
  preferences.clear();
  confirm = () => 'Share logs';
  const controller = new LogsController(fakeContext({ globalState: new FakeMemento(preferences) }));
  t.after(() => controller.dispose());
  return controller;
}

test('sharing an idle selected server explains how to capture logs without throwing', async (t) => {
  const controller = setup(t);
  await controller.handleMessage(() => {}, { type: 'shareWithAgent', sourceIds: ['idle-server'] });
  assert.equal(controller.agentAccess.status().active, false);
  assert.equal(choices.length, 0);
  assert.match(notices[0], /no command runs.*capture/i);
});

test('sharing a selected server offers its runs and grants only the chosen run', async (t) => {
  const controller = setup(t);
  controller.store.add({ level: 'info', id: 1, serverId: 'api', sessionId: 'a', message: 'first' });
  controller.store.add({ level: 'info', id: 2, serverId: 'api', sessionId: 'b', message: 'second' });
  controller.store.add({ level: 'info', id: 3, serverId: 'web', sessionId: 'w', message: 'other' });
  pick = (items) => items.filter((item) => item.runId === 'a');
  await controller.handleMessage(() => {}, { type: 'shareWithAgent', sourceIds: ['api'] });
  assert.equal(choices.length, 2);
  assert.ok(choices.every((item) => item.sourceId === 'api'));
  const status = controller.agentAccess.status();
  assert.deepEqual(
    status.sources.flatMap((source) => source.runs.map((run) => run.id)),
    ['a'],
  );
});

test('sharing a stale selected run leaves the existing grant intact', async (t) => {
  const controller = setup(t);
  controller.store.add({ level: 'info', id: 1, serverId: 'api', sessionId: 'a', message: 'first' });
  const previous = controller.agentAccess.share(['api'], undefined, ['a']);
  await controller.handleMessage(() => {}, { type: 'shareWithAgent', sourceIds: ['api'], sessionIds: ['removed'] });
  assert.equal(controller.agentAccess.status().shareId, previous.shareId);
  assert.match(notices[0], /no longer available/i);
});

test('sharing a selected run with all servers selected preserves the run scope', async (t) => {
  const controller = setup(t);
  controller.store.add({ level: 'info', id: 1, serverId: 'api', sessionId: 'a', message: 'first' });
  controller.store.add({ level: 'info', id: 2, serverId: 'web', sessionId: 'w', message: 'other' });
  await controller.handleMessage(() => {}, { type: 'shareWithAgent', sessionIds: ['a'] });
  assert.deepEqual(
    controller.agentAccess.status().sources.map((source) => source.id),
    ['api'],
  );
  assert.equal(choices.length, 0);
});

test('cancelling the run picker preserves the existing grant', async (t) => {
  const controller = setup(t);
  controller.store.add({ level: 'info', id: 1, serverId: 'api', sessionId: 'a', message: 'first' });
  const previous = controller.agentAccess.share(['api']);
  pick = () => undefined;
  await controller.shareWithAgent(['api']);
  assert.equal(controller.agentAccess.status().shareId, previous.shareId);
});

test('clearing logs while the run picker is open cancels sharing', async (t) => {
  const controller = setup(t);
  controller.store.add({ level: 'info', id: 1, serverId: 'api', sessionId: 'a', message: 'first' });
  pick = (items) => {
    controller.clear();
    return items;
  };
  await controller.shareWithAgent(undefined, undefined, undefined, true);
  assert.equal(controller.agentAccess.status().active, false);
});

test('sharing an event grants its exact run without opening a picker', async (t) => {
  const controller = setup(t);
  controller.store.add({ level: 'info', id: 1, serverId: 'api', sessionId: 'a', message: 'first' });
  controller.store.add({ level: 'info', id: 2, serverId: 'api', sessionId: 'b', message: 'second' });
  await controller.handleMessage(() => {}, { type: 'shareEvent', id: 1 });
  const status = controller.agentAccess.status();
  assert.deepEqual(
    status.sources.flatMap((source) => source.runs.map((run) => run.id)),
    ['a'],
  );
  assert.equal(controller.agentAccess.getAnchor(), 1);
  assert.equal(choices.length, 0);
});

test('sharing runs that include events logged outside any run grants those too, without a picker', async (t) => {
  const controller = setup(t);
  controller.store.add({ level: 'info', id: 1, serverId: 'api', sessionId: 'a', message: 'first' });
  controller.store.add({ level: 'info', id: 2, serverId: 'api', message: 'no run' });
  controller.store.add({ level: 'info', id: 3, serverId: 'web', sessionId: 'w', message: 'other' });
  await controller.shareWithAgent(['api'], undefined, ['a', '*']);
  assert.equal(notices.length, 0, 'no "no longer available" notice');
  assert.equal(controller.agentAccess.sharesRun('api', 'a'), true);
  assert.equal(controller.agentAccess.sharesRun('api', '*'), true);
  assert.equal(controller.agentAccess.sharesRun('web', 'w'), false);
  assert.equal(choices.length, 0);
});

test('share all confirms once and starts without a run picker, even before capture', async (t) => {
  const controller = setup(t);
  await controller.handleMessage(() => {}, { type: 'shareWithAgent' });
  assert.equal(controller.agentAccess.status().active, true);
  assert.equal(controller.agentAccess.status().scope, 'all');
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].options?.modal, true);
  assert.match(warnings[0].options!.detail!, /new command runs/);
  assert.match(warnings[0].options!.detail!, /sensitive information/);
  assert.deepEqual(warnings[0].buttons, ['Share logs', 'Choose specific runs…']);
  assert.equal(choices.length, 0);
  controller.stopSharing();
  assert.equal(controller.agentAccess.status().active, false);
  await controller.shareWithAgent();
  assert.equal(controller.agentAccess.status().scope, 'all');
  assert.equal(warnings.length, 1);
});

test('cancelling the warning preserves access and does not remember acceptance', async (t) => {
  const controller = setup(t);
  controller.store.add({ level: 'info', id: 1, serverId: 'api', sessionId: 'a' });
  const previous = controller.agentAccess.share(['api']);
  confirm = () => undefined;
  await controller.shareWithAgent();
  assert.equal(controller.agentAccess.status().shareId, previous.shareId);
  assert.equal(preferences.size, 0);
  await controller.shareWithAgent();
  assert.equal(warnings.length, 2);
});

test('choosing specific runs from the warning grants only the selection and leaves confirmation pending', async (t) => {
  const controller = setup(t);
  controller.store.add({ level: 'info', id: 1, serverId: 'api', sessionId: 'a' });
  controller.store.add({ level: 'info', id: 2, serverId: 'web', sessionId: 'w' });
  confirm = () => 'Choose specific runs…';
  pick = (items) => items.filter((item) => item.runId === 'a');
  await controller.shareWithAgent();
  const status = controller.agentAccess.status();
  assert.equal(status.scope, 'selected');
  assert.deepEqual(
    status.sources.map((source) => source.id),
    ['api'],
  );
  assert.equal(preferences.size, 0);
});

test('the secondary action can narrow all sharing without another warning', async (t) => {
  const controller = setup(t);
  controller.store.add({ level: 'info', id: 1, serverId: 'api', sessionId: 'a' });
  controller.store.add({ level: 'info', id: 2, serverId: 'web', sessionId: 'w' });
  await controller.shareWithAgent();
  pick = (items) => items.filter((item) => item.runId === 'a');
  await controller.handleMessage(() => {}, { type: 'shareWithAgent', chooseRuns: true });
  assert.equal(warnings.length, 1);
  assert.equal(controller.agentAccess.status().scope, 'selected');
  assert.deepEqual(
    controller.agentAccess.status().sources.map((source) => source.id),
    ['api'],
  );
});

test('duplicate sharing clicks use one warning and revocation prevents a pending grant', async (t) => {
  const controller = setup(t);
  let resolve!: (value: string) => void;
  confirm = () =>
    new Promise<string>((done) => {
      resolve = done;
    });
  const first = controller.shareWithAgent();
  const second = controller.shareWithAgent();
  assert.equal(warnings.length, 1);
  controller.stopSharing();
  resolve('Share logs');
  await Promise.all([first, second]);
  assert.equal(controller.agentAccess.status().active, false);
  assert.equal(preferences.size, 0);
});

test('the one-step setup turns capture on, shares after the usual warning, and keeps later windows sharing', async (t) => {
  const controller = setup(t);
  const steps: string[] = [];
  controller.usage = {
    record: (event: string, properties: { step?: string }) => {
      if (event === 'agent_onboarding') steps.push(properties.step!);
    },
    shared() {},
    autoShared() {},
    sharingStopped() {},
  } as unknown as typeof controller.usage;
  const copilot = { kind: 'copilot' as const, name: 'Copilot' };
  await controller.setUpForAgent(copilot);
  assert.equal(controller.terminalCapture.isEnabled, true);
  assert.equal(warnings.length, 1);
  assert.deepEqual(warnings[0].buttons, ['Share logs'], 'the setup shares everything or nothing');
  assert.match(warnings[0].options!.detail!, /every window you open later/);
  assert.equal(controller.agentAccess.status().scope, 'all');
  assert.equal(preferences.get('logline.shareOnStart.v1'), true);
  assert.equal(controller.agentReady(), true);
  assert.match(notices.at(-1)!, /Logline is set up for Copilot\..*Check the Logline logs for errors/);
  assert.deepEqual(steps, ['finished']);

  // The next window on this profile shares from its start, without asking again.
  const later = new LogsController(fakeContext({ globalState: new FakeMemento(preferences) }));
  t.after(() => later.dispose());
  assert.equal(later.agentAccess.status().active, false);
  later.restoreSharing();
  assert.equal(later.agentAccess.status().scope, 'all');
  assert.equal(warnings.length, 1);
  // Clearing the logs keeps it shared; Stop sharing ends it here and in later windows.
  later.clear();
  assert.equal(later.agentAccess.status().active, true);
  later.stopSharing();
  assert.equal(later.agentAccess.status().active, false);
  assert.equal(preferences.get('logline.shareOnStart.v1'), undefined);
  later.restoreSharing();
  assert.equal(later.agentAccess.status().active, false);
});

test('the setup for Copilot ends with a chat that holds the first prompt', async (t) => {
  const controller = setup(t);
  const prompts: string[] = [];
  controller.openChat = async (prompt: string) => {
    prompts.push(prompt);
    return true;
  };
  fake.messages.answer = (notice) =>
    notice.severity === 'warning' ? 'Share logs' : notice.buttons.includes('Ask Copilot') ? 'Ask Copilot' : undefined;
  await controller.setUpForAgent({ kind: 'copilot', name: 'Copilot' });
  assert.deepEqual(fake.messages.buttons, ['Ask Copilot', 'Copy Prompt']);
  assert.deepEqual(prompts, ['Check the Logline logs for errors.']);
});

test('the setup asks for every window even after one window was shared, and widens a share of chosen runs', async (t) => {
  const controller = setup(t);
  // Sharing one window was agreed to before: that is not sharing every later one.
  await controller.shareWithAgent();
  assert.doesNotMatch(warnings[0].options!.detail!, /every window/);
  controller.stopSharing();
  controller.store.add({ level: 'info', id: 1, serverId: 'api', sessionId: 'a', message: 'first' });
  controller.agentAccess.share(['api'], undefined, ['a']);
  assert.equal(controller.agentAccess.status().scope, 'selected');
  confirm = () => undefined;
  await controller.setUpForAgent({ kind: 'copilot', name: 'Copilot' });
  assert.equal(warnings.length, 2, 'asked again');
  assert.equal(controller.agentAccess.status().scope, 'selected', 'a refusal leaves the share as it was');
  assert.equal(preferences.has('logline.shareOnStart.v1'), false);
  confirm = () => 'Share logs';
  await controller.setUpForAgent({ kind: 'copilot', name: 'Copilot' });
  assert.equal(controller.agentAccess.status().scope, 'all');
  assert.equal(preferences.get('logline.shareOnStart.v1'), true);
  // Set up already, it has nothing more to ask.
  await controller.setUpForAgent({ kind: 'copilot', name: 'Copilot' });
  assert.equal(warnings.length, 3);
});

test('clearing the logs never widens or restarts a share', async (t) => {
  const controller = setup(t);
  const counted: string[] = [];
  controller.usage = {
    record() {},
    shared() {},
    autoShared: () => counted.push('auto'),
    sharingStopped() {},
  } as unknown as typeof controller.usage;
  await controller.setUpForAgent({ kind: 'copilot', name: 'Copilot' });
  const { shareId } = controller.agentAccess.status();
  controller.clear();
  assert.equal(controller.agentAccess.status().scope, 'all');
  assert.equal(controller.agentAccess.status().shareId, shareId, 'an agent keeps the share id it has');
  assert.deepEqual(counted, [], 'the share that continues is not counted as a new one');
  // Another window's Stop sharing ends sharing from the start, not what this window shares now.
  preferences.delete('logline.shareOnStart.v1');
  controller.clear();
  assert.equal(controller.agentAccess.status().shareId, shareId);
  // Share with agent on its own, sharing everything, is kept too.
  controller.stopSharing();
  await controller.shareWithAgent();
  assert.equal(controller.agentAccess.status().scope, 'all');
  controller.clear();
  assert.equal(controller.agentAccess.status().active, true);
  // Narrowed to chosen runs, a clear ends the share instead of sharing everything again.
  controller.store.add({ level: 'info', id: 1, serverId: 'api', sessionId: 'a', message: 'first' });
  controller.agentAccess.share(['api'], undefined, ['a']);
  controller.clear();
  assert.equal(controller.agentAccess.status().active, false);
  // So does one that was revoked, as a change of workspace folders does.
  controller.clear();
  assert.equal(controller.agentAccess.status().active, false);
});

test('a refused warning stops the setup, and an agent that cannot be connected is reported', async (t) => {
  const refused = setup(t);
  const steps: string[] = [];
  const usage = {
    record: (event: string, properties: { step?: string }) => {
      if (event === 'agent_onboarding') steps.push(properties.step!);
    },
    shared() {},
    sharingStopped() {},
  } as unknown as typeof refused.usage;
  refused.usage = usage;
  confirm = () => undefined;
  await refused.setUpForAgent({ kind: 'claude', name: 'Claude Code' });
  assert.equal(refused.agentAccess.status().active, false);
  assert.equal(preferences.has('logline.shareOnStart.v1'), false);
  assert.equal(refused.agentReady(), false);
  assert.deepEqual(steps, ['failed_share']);

  // Sharing is accepted, but this window takes no MCP clients: the agent is not connected.
  const unconnected = setup(t);
  unconnected.usage = usage;
  steps.length = 0;
  await unconnected.setUpForAgent({ kind: 'claude', name: 'Claude Code' });
  assert.equal(unconnected.agentAccess.status().scope, 'all');
  assert.match(warnings.at(-1)!.message, /not accepting MCP clients/);
  assert.deepEqual(steps, ['failed_connect']);
});

test('sharing everything is kept for the workspace: a reload shares again, folder and trust changes keep it, Stop sharing ends it', async (t) => {
  const controller = setup(t);
  await controller.shareWithAgent();
  assert.equal(controller.agentAccess.status().scope, 'all');
  assert.ok(!notices.some((notice) => /now shared with agents/.test(notice)), 'no toast after sharing');

  // Adding a folder or trusting the workspace keeps everything shared.
  fake.events.onDidChangeWorkspaceFolders.fire({ added: [], removed: [] });
  fake.events.onDidGrantWorkspaceTrust.fire();
  assert.equal(controller.agentAccess.status().scope, 'all');

  // A reloaded window of this workspace shares again without asking.
  const workspace = new FakeMemento();
  const first = new LogsController(
    fakeContext({ globalState: new FakeMemento(preferences), workspaceState: workspace }),
  );
  t.after(() => first.dispose());
  await first.shareWithAgent();
  assert.equal(workspace.get('logline.workspaceSharesAll.v1'), true);
  const reloaded = new LogsController(
    fakeContext({ globalState: new FakeMemento(preferences), workspaceState: workspace }),
  );
  t.after(() => reloaded.dispose());
  reloaded.restoreSharing();
  assert.equal(reloaded.agentAccess.status().scope, 'all');

  // Stop sharing forgets it.
  reloaded.stopSharing();
  assert.equal(workspace.get('logline.workspaceSharesAll.v1'), undefined);
  const after = new LogsController(
    fakeContext({ globalState: new FakeMemento(preferences), workspaceState: workspace }),
  );
  t.after(() => after.dispose());
  after.restoreSharing();
  assert.equal(after.agentAccess.status().active, false);
});

test('a folder change still stops sharing runs chosen before it', async (t) => {
  const controller = setup(t);
  controller.store.add({ level: 'info', id: 1, serverId: 'api', sessionId: 'a', message: 'first' });
  controller.agentAccess.share(['api'], undefined, ['a']);
  fake.events.onDidChangeWorkspaceFolders.fire({ added: [], removed: [] });
  assert.equal(controller.agentAccess.status().active, false);
});
