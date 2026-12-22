import assert from 'node:assert/strict';
import test from 'node:test';
import type { Runnable } from '../../core/runnables';
import type { SessionSummary } from '../../core/types';
import { fakeVscode } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

const debugCalls: { folder: unknown; name: string }[] = [];
const fake = fakeVscode({
  debug: {
    startDebugging: async (folder: unknown, name: string) => {
      debugCalls.push({ folder, name });
      return true;
    },
  },
} as any);
const {
  overviewRuns,
  canRerun,
  endedAndRerunnable,
  runLabel,
  startRunnable,
  rerun,
  openRunUrl,
  pickRunnable,
  OVERVIEW_RUNS_MAX,
} = withVscode(fake.vscode, () => require('./run-actions') as typeof import('./run-actions'));

const record = (id: string, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  id,
  serverId: id,
  server: id,
  status: 'running',
  startedAt: 1000,
  events: 0,
  ...extra,
});

const dev: Runnable = {
  id: 'run:npm:app:dev',
  name: 'dev',
  origin: 'npm',
  file: 'package.json',
  command: 'npm run dev',
  cwd: '/ws',
  env: { A: 'b' },
};

function host(records: SessionSummary[] = []) {
  const calls: unknown[][] = [];
  const registry = { records: new Map(records.map((item) => [item.id, item])) };
  return {
    calls,
    registry,
    runner: {
      run: (...args: unknown[]) => {
        calls.push(['run', ...args]);
      },
    },
    stop: (id: string) => calls.push(['stop', id]),
    showSource: async (id: string) => {
      calls.push(['showSource', id]);
    },
  };
}

const list = (items: Runnable[] = []) => ({
  get: () => items,
  find: (id: string) => items.find((item) => item.id === id),
});

function reset() {
  fake.workspace.trusted = true;
  fake.workspace.folders = ['/ws', '/other'];
  fake.messages.clear?.();
  fake.commands.clear();
  fake.prompts.clear();
  debugCalls.length = 0;
  fake.opened.length = 0;
}

test('runLabel names a run by its command, compose service, or name', () => {
  assert.equal(runLabel(dev), 'npm run dev');
  assert.equal(runLabel({ ...dev, command: undefined }), 'dev');
  assert.equal(runLabel({ ...dev, origin: 'compose' }), 'dev (compose)');
  assert.equal(runLabel({ ...dev, origin: 'task' }), 'dev');
});

test('canRerun is true for a runnable, an owned command, and a debug run, and false otherwise', () => {
  const runnables = list([dev]);
  assert.equal(canRerun(runnables, record(dev.id)), true);
  assert.equal(canRerun(runnables, record('x', { owned: true, command: 'ls' })), true);
  assert.equal(canRerun(runnables, record('x', { owned: true })), false);
  assert.equal(canRerun(runnables, record('x', { command: 'ls' })), false);
  assert.equal(canRerun(runnables, record('debug:Launch')), true);
  assert.equal(canRerun(runnables, record('other')), false);
  // A followed container or pod is never run again as command text through a shell.
  for (const id of ['docker:api', 'k8s:dev/default/pod/api-1'])
    assert.equal(canRerun(runnables, record(id, { owned: true, command: 'docker logs x' })), false);
});

test('endedAndRerunnable is true only for an ended run that Logline can start again', () => {
  const runnables = list([dev]);
  const ended = (item: SessionSummary) => host([item]);
  assert.equal(endedAndRerunnable(ended(record(dev.id, { status: 'exited' })) as any, runnables, dev.id), true);
  assert.equal(endedAndRerunnable(ended(record(dev.id, { status: 'failed' })) as any, runnables, dev.id), true);
  assert.equal(endedAndRerunnable(ended(record(dev.id)) as any, runnables, dev.id), false, 'still running');
  assert.equal(endedAndRerunnable(ended(record(dev.id, { status: 'stopping' })) as any, runnables, dev.id), false);
  assert.equal(endedAndRerunnable(ended(record(dev.id, { status: 'exited' })) as any, runnables, 'unknown'), false);
  assert.equal(
    endedAndRerunnable(ended(record('other', { status: 'exited' })) as any, runnables, 'other'),
    false,
    'not something Logline can start',
  );
});

test('overviewRuns lists only runs of commands, tasks, and debug sessions, running first and then newest ended', () => {
  const records = new Map([
    ['r1', record('r1', { startedAt: 100, status: 'running' })],
    ['r2', record('r2', { startedAt: 50, endedAt: 900, status: 'exited', exitCode: 1 })],
    ['r3', record('r3', { startedAt: 60, endedAt: 500, status: 'exited', exitCode: 0 })],
    ['r4', record('r4', { startedAt: 10, status: 'stopping' })],
    ['r5', record('r5')],
  ]);
  const runs = overviewRuns({
    summaries: [
      { id: 's3', label: 'Three', status: 'exited', activeSessions: 0, lastSession: 'r3', kind: 'task' },
      { id: 's2', label: 'Two', status: 'exited', activeSessions: 0, lastSession: 'r2', kind: 'debug' },
      {
        id: 's1',
        label: 'One',
        status: 'running',
        activeSessions: 1,
        lastSession: 'r1',
        kind: 'process',
        canStop: true,
      },
      { id: 's4', label: 'Four', status: 'stopping', activeSessions: 1, lastSession: 'r4', kind: 'process' },
      { id: 'f', label: 'File', status: 'running', activeSessions: 1, lastSession: 'r5', kind: 'file' },
      { id: 'n', label: 'NoKind', status: 'running', activeSessions: 1, lastSession: 'r5' },
      { id: 'idle', label: 'Idle', status: 'idle', activeSessions: 0, kind: 'process' },
      { id: 'gone', label: 'Gone', status: 'idle', activeSessions: 0, lastSession: 'missing', kind: 'process' },
    ],
    records,
    runnables: list(),
    errors: (id) => (id === 'r2' ? 4 : 0),
    url: (id) => `http://localhost/${id}`,
  });
  assert.deepEqual(
    runs.map((run) => run.id),
    ['s1', 's4', 's2', 's3'],
  );
  assert.deepEqual(runs[0], {
    id: 's1',
    label: 'One',
    kind: 'process',
    state: 'running',
    startedAt: 100,
    url: 'http://localhost/r1',
    errors: 0,
    canStop: true,
  });
  assert.equal(runs[1].url, 'http://localhost/r4');
  const ended = runs[2];
  assert.equal(ended.url, undefined);
  assert.equal(ended.errors, 4);
  assert.equal(ended.exitCode, 1);
  assert.equal(ended.endedAt, 900);
  assert.equal(ended.canStop, undefined);
  assert.equal(ended.canRerun, undefined);
  assert.ok(!('at' in ended));
});

test('overviewRuns lists at most OVERVIEW_RUNS_MAX runs, labels a custom run by its command, and flags reruns', () => {
  const records = new Map<string, SessionSummary>();
  const summaries = [];
  for (let index = 0; index < OVERVIEW_RUNS_MAX + 2; index++) {
    const id = `r${index}`;
    records.set(id, record(id, { status: 'exited', startedAt: index, endedAt: index + 1 }));
    summaries.push({
      id: index === 0 ? 'custom' : id,
      label: 'Custom',
      status: 'exited' as const,
      activeSessions: 0,
      lastSession: id,
      kind: 'process' as const,
    });
  }
  records.set('r6', record('r6', { status: 'exited', startedAt: 6, endedAt: 7, owned: true, command: 'ls' }));
  const runs = overviewRuns({ summaries, records, runnables: list(), errors: () => 0, url: () => undefined });
  assert.equal(runs.length, OVERVIEW_RUNS_MAX);
  assert.deepEqual(
    runs.map((run) => run.id),
    ['r6', 'r5', 'r4', 'r3', 'r2'],
  );
  assert.equal(runs[0].canRerun, true);
  assert.equal(runs[1].canRerun, undefined);

  const custom = overviewRuns({
    summaries: [summaries[0]],
    records: new Map([['r0', record('r0', { status: 'exited', command: 'make test', server: 'Custom' })]]),
    runnables: list(),
    errors: () => 0,
    url: () => undefined,
  });
  assert.equal(custom[0].label, 'make test');
});

test('startRunnable refuses in an untrusted workspace and warns', async () => {
  reset();
  fake.workspace.trusted = false;
  const h = host();
  assert.equal(await startRunnable(h as never, dev), false);
  assert.deepEqual(h.calls, []);
  assert.equal(fake.messages.shown.at(-1)?.message, 'Trust this workspace before running its commands.');
});

test('startRunnable runs a command through the runner and shows its source', async () => {
  reset();
  const h = host();
  assert.equal(await startRunnable(h as never, dev), true);
  assert.deepEqual(h.calls, [
    ['run', 'npm run dev', '/ws', { id: dev.id, label: 'npm run dev', command: 'npm run dev' }, undefined, { A: 'b' }],
    ['showSource', dev.id],
  ]);
  assert.equal(await startRunnable(h as never, { ...dev, command: undefined }), false);
});

test('startRunnable starts a launch configuration in its folder, or the first one', async () => {
  reset();
  const h = host();
  const launch: Runnable = { id: 'debug:Api', name: 'Api', origin: 'launch', file: 'launch.json', cwd: '/other' };
  assert.equal(await startRunnable(h as never, launch), true);
  assert.equal((debugCalls[0].folder as { uri: { fsPath: string } }).uri.fsPath, '/other');
  assert.equal(debugCalls[0].name, 'Api');
  await startRunnable(h as never, { ...launch, cwd: '/nowhere' });
  assert.equal((debugCalls[1].folder as { uri: { fsPath: string } }).uri.fsPath, '/ws');
  assert.deepEqual(h.calls, []);
});

test('rerun does nothing for an unknown id', async () => {
  reset();
  const h = host();
  assert.equal(await rerun(h as never, list(), 'nope'), false);
  assert.deepEqual(h.calls, []);
  const h2 = host([record('x', { status: 'exited' })]);
  assert.equal(await rerun(h2 as never, list(), 'x'), false);
  assert.deepEqual(h2.calls, []);
});

test('rerun starts an ended run of a runnable again', async () => {
  reset();
  const h = host([record('a', { serverId: dev.id, status: 'exited' })]);
  assert.equal(await rerun(h as never, list([dev]), dev.id), true);
  assert.equal(h.calls[0][0], 'run');
  assert.deepEqual(h.calls[1], ['showSource', dev.id]);
  const none = host();
  assert.equal(await rerun(none as never, list([dev]), dev.id), true);
});

test('rerun refuses in an untrusted workspace', async () => {
  reset();
  fake.workspace.trusted = false;
  const h = host([record('a', { serverId: dev.id, status: 'exited' })]);
  assert.equal(await rerun(h as never, list([dev]), dev.id), false);
  assert.deepEqual(h.calls, []);
});

test('rerun stops a running run, waits for it to end, then starts it again', async () => {
  reset();
  const running = record('a', { serverId: dev.id });
  const h = host([running]);
  let waits = 0;
  const wait = async () => {
    if (++waits === 3) running.status = 'exited';
  };
  assert.equal(await rerun(h as never, list([dev]), dev.id, wait), true);
  assert.equal(waits, 3);
  assert.deepEqual(h.calls[0], ['stop', dev.id]);
  assert.equal(h.calls[1][0], 'run');
});

test('rerun gives up with a warning when the run does not stop', async () => {
  reset();
  const h = host([record('a', { serverId: dev.id, server: 'Dev' })]);
  let waits = 0;
  assert.equal(await rerun(h as never, list([dev]), dev.id, async () => void waits++), false);
  assert.ok(waits > 10);
  assert.deepEqual(h.calls, [['stop', dev.id]]);
  assert.match(fake.messages.shown.at(-1)!.message, /Dev did not stop/);
});

test('rerun starts an owned custom command again with its command and folder', async () => {
  reset();
  const h = host([
    record('c1', {
      serverId: 'custom',
      server: 'make',
      status: 'exited',
      owned: true,
      command: 'make test',
      cwd: '/ws',
    }),
  ]);
  assert.equal(await rerun(h as never, list(), 'custom'), true);
  assert.deepEqual(h.calls, [['run', 'make test', '/ws', { id: 'custom', label: 'make', command: 'make test' }]]);
});

test('rerun starts a debug run without a runnable by its configuration name', async () => {
  reset();
  const h = host([record('d1', { serverId: 'debug:Api', status: 'exited' })]);
  assert.equal(await rerun(h as never, list(), 'debug:Api'), true);
  assert.equal(debugCalls[0].name, 'Api');
  assert.equal((debugCalls[0].folder as { uri: { fsPath: string } }).uri.fsPath, '/ws');
});

test('openRunUrl opens only a given address', async () => {
  reset();
  await openRunUrl(undefined);
  assert.deepEqual(fake.opened, []);
  await openRunUrl('http://localhost:5173/');
  assert.deepEqual(fake.opened, ['http://localhost:5173/']);
});

test('pickRunnable starts the chosen runnable, offers another command, and does nothing when cancelled', async () => {
  reset();
  const h = host();
  const runnables = list([dev, { id: 'debug:Api', name: 'Api', origin: 'launch', file: 'launch.json' }]);
  fake.prompts.pick = (items: { runnable?: Runnable }[]) => items[0];
  await pickRunnable(h as never, runnables);
  assert.deepEqual(fake.prompts.labels, ['dev', 'Api', 'Run another command…']);
  const offered = fake.prompts.picks.at(-1)!.items as { description?: string; detail?: string }[];
  assert.equal(offered[0].description, 'npm run dev');
  assert.equal(offered[0].detail, 'package.json');
  assert.equal(offered[1].description, 'Debug');
  assert.equal(h.calls[0][0], 'run');

  h.calls.length = 0;
  fake.prompts.pick = (items: unknown[]) => items.at(-1);
  await pickRunnable(h as never, runnables);
  assert.deepEqual(fake.commands.executed, ['logline.runCommand']);
  assert.deepEqual(h.calls, []);

  fake.commands.clear();
  fake.prompts.pick = () => undefined;
  await pickRunnable(h as never, runnables);
  assert.deepEqual(fake.commands.executed, []);
  assert.deepEqual(h.calls, []);
});
