import assert from 'node:assert/strict';
import test from 'node:test';
import { FakeMemento, fakeContext, fakeVscode } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

const opened: unknown[][] = [];
const fake = fakeVscode({
  window: {
    showTextDocument: async (...args: unknown[]) => {
      opened.push(args);
      return {};
    },
  },
});
const notices = fake.messages.said;
const commands = fake.commands.executed;
const copied = fake.clipboard.written;
const terminals = fake.terminals;
const { LogsController, agentCallQuery } = withVscode(
  fake.vscode,
  () => require('../logs-controller') as typeof import('../logs-controller'),
);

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

test('an agent call is searched around by every source but the agents, a second either side', () => {
  const start = Date.parse('2026-11-15T10:00:00.000Z');
  assert.equal(
    agentCallQuery({ level: 'info', id: 1, message: 'm', timestampMs: start, fields: { durationMs: 2000 } }),
    '-kind:agent @timestamp:[2026-11-15T09:59:59.000Z TO 2026-11-15T10:00:03.000Z]',
  );
  assert.equal(
    agentCallQuery({ level: 'info', id: 1, message: 'm', timestampMs: start }),
    '-kind:agent @timestamp:[2026-11-15T09:59:59.000Z TO 2026-11-15T10:00:01.000Z]',
  );
  assert.equal(agentCallQuery({ level: 'info', id: 1, message: 'm' }), undefined);
});

test('an agent call opens the logs around it, the transcript, or its command in a terminal', async (t) => {
  const controller = setup(t);
  terminals.length = 0;
  opened.length = 0;
  const shown: unknown[][] = [];
  controller.showSource = async (...args: unknown[]) => void shown.push(args);
  const start = Date.parse('2026-11-15T10:00:00.000Z');
  controller.registry.records.set('s1', { id: 's1', serverId: 'agent:claude-code', cwd: '/work/shop' } as never);
  controller.store.add({
    level: 'info',
    id: 1,
    serverId: 'agent:claude-code',
    sessionId: 's1',
    message: 'Bash',
    timestampMs: start,
    fields: { kind: 'agent', action: 'tool', command: 'npm test', durationMs: 1000 },
  });
  controller.store.add({ level: 'info', id: 2, serverId: 'api', message: 'not an agent' });
  controller.store.add({
    level: 'info',
    id: 3,
    serverId: 'agent:claude-code',
    sessionId: 's1',
    message: 'no time',
    fields: { kind: 'agent', action: 'tool' },
  });

  await controller.agentCall(1, 'logs');
  assert.deepEqual(shown, [
    ['', undefined, '-kind:agent @timestamp:[2026-11-15T09:59:59.000Z TO 2026-11-15T10:00:02.000Z]'],
  ]);

  await controller.agentCall(1, 'terminal');
  assert.equal(terminals.length, 1);
  assert.deepEqual(terminals[0].creationOptions, { name: 'Agent command', cwd: '/work/shop' });
  assert.equal(terminals[0].shown, true);
  assert.deepEqual(terminals[0].sends, [['npm test', false]]);

  // A command of several lines is copied, not sent: its line breaks would run it.
  controller.store.add({
    level: 'info',
    id: 4,
    serverId: 'agent:claude-code',
    sessionId: 's1',
    message: 'Bash',
    timestampMs: start,
    fields: { kind: 'agent', action: 'tool', command: 'cat <<EOF\nrm -rf build\nEOF' },
  });
  await controller.agentCall(4, 'terminal');
  assert.equal(terminals.length, 2);
  assert.deepEqual(terminals[1].sends, []);
  assert.deepEqual(copied, ['cat <<EOF\nrm -rf build\nEOF']);
  assert.match(notices.at(-1)!, /line break or a control character, so it was copied/);
  terminals.length = 1;

  await controller.agentCall(1, 'transcript');
  assert.equal(opened.length, 0, 'no followed transcript, nothing opened');
  assert.match(notices.at(-1)!, /transcript is no longer being read/);

  await controller.agentCall(3, 'logs');
  assert.match(notices.at(-1)!, /no time/);
  await controller.agentCall(3, 'terminal');
  assert.equal(terminals.length, 1, 'no command, no terminal');

  await controller.agentCall(2, 'logs');
  assert.match(notices.at(-1)!, /no longer available/);
  await controller.agentCall(99, 'terminal');
  assert.match(notices.at(-1)!, /no longer available/);

  (controller.agentSessions as { transcriptOf: (id: string) => string | undefined }).transcriptOf = () => '/x/s.jsonl';
  await controller.agentCall(1, 'transcript');
  assert.deepEqual(
    opened.map(([uri, options]) => [(uri as { fsPath: string }).fsPath, options]),
    [['/x/s.jsonl', { preview: true }]],
  );
});

test('an agent offered in the rail can be shown, or dismissed in this folder only', async (t) => {
  const saved = new Map<string, unknown>();
  const controller = new LogsController(fakeContext({ globalState: new FakeMemento(saved) }));
  t.after(() => {
    fake.workspace.folders = undefined;
    return controller.dispose();
  });
  const hints = [
    { agent: 'claude-code' as const, label: 'Claude Code', sessions: 3 },
    { agent: 'codex' as const, label: 'Codex', sessions: 1 },
  ];
  Object.defineProperty(controller.agentSessions, 'hints', { get: () => hints });
  fake.workspace.folders = ['/work/shop'];
  assert.deepEqual(controller.snapshot({ type: 'snapshot' }).agentHints, hints);

  commands.length = 0;
  await controller.agentHint('show', 'claude-code');
  assert.deepEqual(commands, ['logline.showAgentSessions'], 'Show asks first, as the command does');
  assert.deepEqual(fake.commands.calls.at(-1)?.slice(1), [['Claude Code', 'Codex']], 'naming the agents on offer');

  await controller.agentHint('dismiss', 'claude-code');
  assert.deepEqual(
    controller.snapshot({ type: 'snapshot' }).agentHints?.map((hint) => hint.agent),
    ['codex'],
    'only the agent dismissed goes',
  );
  fake.workspace.folders = ['/work/other'];
  assert.equal(controller.snapshot({ type: 'snapshot' }).agentHints?.length, 2, 'another folder still offers it');
});

test('reloading agent sessions drops their logs before they are read again, and does nothing while they are off', (t) => {
  const controller = setup(t);
  const sessions = controller.agentSessions;
  controller.store.add({ level: 'info', id: 1, serverId: 'agent:codex', sessionId: 'x1', message: 'old' });
  controller.store.add({ level: 'info', id: 2, serverId: 'api', sessionId: 'a1', message: 'app' });
  const asked: unknown[] = [];
  sessions.reload = (target) => (asked.push(target), ['x1']);
  assert.equal(controller.reloadAgentSessions('agent:codex'), 0, 'off: nothing is read again');
  assert.deepEqual(asked, []);
  Object.defineProperty(sessions, 'enabled', { get: () => true });
  assert.equal(controller.reloadAgentSessions(undefined, 'x1'), 1);
  assert.deepEqual(asked, [{ serverId: undefined, sessionId: 'x1' }]);
  assert.deepEqual(
    controller.store.all().map((event) => event.message),
    ['app'],
  );
  assert.equal(controller.state.status, 'Reading the agent session again');
});

test('a removed agent is offered again, even where dismissed, and Show restores it without asking', async (t) => {
  const saved = new Map<string, unknown>([['logline.agentHints.dismissed', ['claude-code /work/shop']]]);
  const controller = new LogsController(fakeContext({ globalState: new FakeMemento(saved) }));
  t.after(() => {
    fake.workspace.folders = undefined;
    return controller.dispose();
  });
  fake.workspace.folders = ['/work/shop'];
  const sessions = controller.agentSessions;
  const restored: unknown[] = [];
  Object.defineProperty(sessions, 'enabled', { get: () => true });
  Object.defineProperty(sessions, 'removedAgents', { get: () => ['claude-code'] });
  Object.defineProperty(sessions, 'hints', {
    get: () => [{ agent: 'claude-code' as const, label: 'Claude Code', sessions: 1 }],
  });
  sessions.restore = (agent?: 'claude-code' | 'codex') => (restored.push(agent), true);
  assert.equal(controller.snapshot({ type: 'snapshot' }).agentSessionsOffer, true, 'Add logs offers it');
  assert.equal(controller.snapshot({ type: 'snapshot' }).agentHints, undefined, 'dismissed before');

  controller.stop('agent:claude-code');
  assert.deepEqual(saved.get('logline.agentHints.dismissed'), [], 'removing it lifts the dismissal');
  assert.equal(controller.snapshot({ type: 'snapshot' }).agentHints?.length, 1);

  commands.length = 0;
  await controller.agentHint('show', 'claude-code');
  assert.deepEqual(restored, ['claude-code']);
  assert.ok(!commands.includes('logline.showAgentSessions'), 'no dialog: sessions are already on');
});
