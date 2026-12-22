import assert from 'node:assert/strict';
import test from 'node:test';
import { fakeContext, fakeVscode } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

const fake = fakeVscode();
const notices = fake.messages.said;
const { LogsController } = withVscode(
  fake.vscode,
  () => require('./logs-controller') as typeof import('./logs-controller'),
);

function setup(t: { after(fn: () => Promise<void>): void }) {
  fake.messages.clear();
  fake.settings.clear();
  // Terminal capture is on by default on this machine; these windows start with it turned off.
  fake.settings.set('logline.captureTerminals', false);
  fake.prompts.clear();
  const controller = new LogsController(fakeContext());
  t.after(() => controller.dispose());
  return controller;
}

test("a clear drops the app's logs and finished runs, and keeps the agents' sessions", (t) => {
  const controller = setup(t);
  controller.store.add({ level: 'info', id: 1, serverId: 'api', server: 'API', sessionId: 'a', message: 'app' });
  controller.store.add({
    level: 'info',
    id: 2,
    serverId: 'agent:claude-code',
    server: 'Claude Code',
    sessionId: 'c',
    message: 'agent',
  });
  for (const [id, serverId] of [
    ['a', 'api'],
    ['c', 'agent:claude-code'],
  ])
    controller.registry.records.set(id, { id, serverId, status: 'exited', startedAt: 0, events: 1 } as never);
  controller.clear();
  assert.deepEqual(
    controller.store.all().map((event) => event.message),
    ['agent'],
  );
  assert.deepEqual([...controller.registry.records.keys()], ['c']);
  assert.equal(controller.registry.records.get('c')?.events, 1);
});

test('removing a source drops its logs, runs, and share, and says so', async (t) => {
  const controller = setup(t);
  controller.store.add({ level: 'info', id: 1, serverId: 'api', server: 'API', sessionId: 'a', message: 'one' });
  controller.store.add({ level: 'info', id: 2, serverId: 'web', server: 'Web', sessionId: 'w', message: 'two' });
  controller.store.add({ level: 'info', id: 3, serverId: 'api', server: 'API', sessionId: 'a', message: 'three' });
  controller.registry.records.set('a', {
    id: 'a',
    serverId: 'api',
    server: 'API',
    status: 'exited',
    startedAt: 0,
    events: 2,
  } as never);
  controller.registry.records.set('o', {
    id: 'o',
    serverId: 'api',
    server: 'API',
    status: 'running',
    startedAt: 0,
    events: 0,
  } as never);
  controller.agentAccess.share(['api', 'web']);
  // A running source that Logline can stop is stopped only after asking.
  controller.registry.records.set('p', {
    id: 'p',
    serverId: 'web',
    server: 'Web',
    status: 'running',
    canStop: true,
    startedAt: 0,
    events: 1,
  } as never);
  assert.equal(await controller.removeSource('web'), 0);
  assert.equal(notices.at(-1), 'Stop Web and remove its logs?');
  assert.equal(controller.store.all().length, 3, 'declining keeps everything');
  controller.registry.records.delete('p');
  const generation = controller.state.generation;
  assert.equal(await controller.removeSource('api'), 2);
  assert.deepEqual(
    controller.store.all().map((event) => event.id),
    [2],
  );
  assert.equal(controller.registry.records.has('a'), false);
  assert.equal(controller.registry.records.has('o'), true, 'a run that keeps capturing keeps its record');
  assert.deepEqual(
    controller.agentAccess.status().sources.map((source) => source.id),
    ['web'],
  );
  assert.equal(controller.state.status, 'Removed API and its 2 logs');
  assert.ok(controller.state.generation > generation, 'the view starts over from what is retained');
  assert.equal(await controller.removeSource(''), 0);
});

test('removing a browser that is closing takes its run at once, while a process shutting down keeps its own', async (t) => {
  const controller = setup(t);
  const closing = (id: string, serverId: string, sourceKind: 'browser' | 'process') => {
    controller.registry.records.set(id, {
      id,
      serverId,
      server: serverId,
      status: 'stopping',
      startedAt: 1,
      events: 1,
      sourceKind,
    });
    controller.ingestion.accept('{"message":"last words"}', 'stdout', { serverId, server: serverId, sessionId: id });
  };
  // Stop has been pressed on both; neither process has gone yet.
  closing('browser-1', 'browser:localhost:5173', 'browser');
  closing('api-1', 'api', 'process');
  assert.equal(await controller.removeSource('browser:localhost:5173'), 1);
  assert.equal(controller.registry.records.has('browser-1'), false, 'gone with one press');
  assert.equal(await controller.removeSource('api'), 1);
  assert.equal(controller.registry.records.has('api-1'), true, 'it may still log as it shuts down');
});

test('removing a finished run drops its logs and record, and keeps a running one', async (t) => {
  const controller = setup(t);
  controller.store.add({ level: 'info', id: 1, serverId: 'db', sessionId: 'f1', message: 'one' });
  controller.store.add({ level: 'info', id: 2, serverId: 'db', sessionId: 'f2', message: 'two' });
  controller.registry.records.set('f1', {
    id: 'f1',
    serverId: 'db',
    server: 'DB',
    command: 'level:error · last 1h',
    status: 'exited',
    startedAt: 0,
    events: 1,
  } as never);
  controller.registry.records.set('f2', {
    id: 'f2',
    serverId: 'db',
    server: 'DB',
    status: 'running',
    startedAt: 0,
    events: 1,
  } as never);
  assert.equal(controller.removeRun('f2'), 0, 'a run still capturing stays');
  assert.equal(controller.removeRun('missing'), 0);
  const forgotten: string[] = [];
  controller.agentSessions.forgetRun = (id) => void forgotten.push(id);
  const generation = controller.state.generation;
  assert.equal(controller.removeRun('f1'), 1);
  assert.deepEqual(forgotten, ['f1'], 'an agent session whose run is removed leaves its usage too');
  assert.deepEqual(
    controller.store.all().map((event) => event.id),
    [2],
  );
  assert.equal(controller.registry.records.has('f1'), false);
  assert.equal(controller.state.status, 'Removed level:error · last 1h and its 1 log');
  assert.ok(controller.state.generation > generation);
  // Every finished run of a source at once, its containers' too; the running one stays.
  for (const [id, serverId] of [
    ['g1', 'db'],
    ['g2', 'db::worker'],
    ['g3', 'dbx'],
  ]) {
    controller.store.add({
      level: 'info',
      id: controller.store.all().length + 10,
      serverId,
      sessionId: id,
      message: id,
    });
    controller.registry.records.set(id, {
      id,
      serverId,
      server: 'DB',
      status: 'exited',
      startedAt: 0,
      events: 1,
    } as never);
  }
  assert.equal(controller.removeFinishedRuns('db'), 2);
  assert.deepEqual(
    controller.store.all().map((event) => event.message),
    ['two', 'g3'],
  );
  assert.equal(controller.state.status, 'Removed 2 finished runs of DB and their 2 logs');
  assert.equal(controller.removeFinishedRuns('db'), 0, 'only a running run is left');
});

test('a piped command counts as running, stops with the rest, and is not said to be ended by removing it', async (t) => {
  const controller = setup(t);
  const stopped: string[] = [];
  const open = (name: string) => controller.pipes.open({ name }, () => stopped.push(name));
  const one = open('one');
  open('two');
  open('three');
  assert.equal(controller.snapshot({ type: 'snapshot', requestId: 1 } as never).running, true);
  controller.stop(undefined, one.id);
  assert.deepEqual(stopped, ['one']);
  fake.messages.answer = 'Stop and Remove';
  await controller.removeSource('pipe:two');
  assert.match(fake.messages.shown[0].options!.detail!, /^Its command goes on without Logline, and its logs/);
  assert.deepEqual(stopped, ['one', 'two']);
  assert.equal([...controller.registry.records.values()].filter((run) => run.serverId === 'pipe:two').length, 0);
  controller.stop();
  assert.deepEqual(stopped, ['one', 'two', 'three']);
});
