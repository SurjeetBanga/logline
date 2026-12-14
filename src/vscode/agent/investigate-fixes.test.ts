import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type * as vscode from 'vscode';
import { LogStore } from '../../core/log-store';
import type { SessionSummary } from '../../core/types';
import { EventEmitter, FakeMemento, fakeVscode, partial } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

interface Options {
  /** The workspace folder; `/w` unless given. */
  folder?: string;
  canRerun?: boolean;
  withRerun?: boolean;
  rerunFails?: boolean;
  /** The workspace paths git ignores. */
  ignored?: string[];
}

function harness(options: Options = {}) {
  // The workspace's files on disk, as Claude Code and Codex write them without the editor saving.
  const disk = { changed: new EventEmitter<vscode.Uri>(), created: new EventEmitter<vscode.Uri>(), watchers: 0 };
  const fake = fakeVscode({
    workspace: {
      createFileSystemWatcher: () => {
        disk.watchers++;
        return {
          onDidChange: disk.changed.event,
          onDidCreate: disk.created.event,
          dispose: () => undefined,
        };
      },
    },
  });
  fake.workspace.folders = [options.folder ?? '/w'];
  const queries: string[] = [];
  const reruns: string[] = [];
  const handoffs: string[] = [];
  const store = new LogStore(1000, 10 * 1024 * 1024);
  const runs: SessionSummary[] = [];
  const state = { canRerun: options.canRerun ?? true };
  for (const module of ['./investigate', './agent-setup', './agent-session'])
    delete require.cache[require.resolve(module)];
  const { Investigator, RERUN_QUIET_MS } = withVscode(
    fake.vscode,
    () => require('./investigate') as typeof import('./investigate'),
  );
  const sharedRuns = new Set(['api:run-1']);
  const investigator = new Investigator({
    store,
    runs: () => runs,
    shareStatus: () => ({
      active: true,
      shareId: 'share-1',
      revision: 1,
      scope: 'selected',
      sources: [{ id: 'api', runs: [{ id: 'run-1' }] }] as never,
    }),
    share: async () => undefined,
    sharesRun: (sourceId, sessionId) => sharedRuns.has(`${sourceId}:${sessionId}`),
    addRuns: (runs) => runs.forEach((run) => sharedRuns.add(`${run.sourceId}:${run.sessionId}`)),
    openChat: async () => true,
    showQuery: async (query) => {
      queries.push(query);
    },
    globalState: new FakeMemento(),
    connected: () => [],
    usage: { investigated: (_agent: string, from: string) => handoffs.push(from), record: () => undefined } as never,
    canRerun: () => state.canRerun,
    ignored: async (_root: string, paths: readonly string[]) =>
      new Set(paths.filter((path) => options.ignored?.includes(path))),
    ...(options.withRerun === false
      ? {}
      : {
          rerun: async (serverId: string) => {
            reruns.push(serverId);
            if (options.rerunFails) throw new Error('cannot start');
            return true;
          },
        }),
  });
  const error = (id: number, sessionId = 'run-1') =>
    store.add({ id, level: 'error', message: 'Error: boom', serverId: 'api', sessionId });
  const run = (extra: Partial<SessionSummary> = {}) =>
    runs.push({
      id: 'run-1',
      serverId: 'api',
      server: 'npm test',
      status: 'running',
      startedAt: 0,
      events: 1,
      ...extra,
    });
  const save = (path = '/w/a.ts', scheme = 'file') =>
    fake.events.onDidSaveTextDocument.fire(partial<vscode.TextDocument>({ uri: { scheme, fsPath: path } }));
  // Writes are looked at in batches; a test waits for the batch before it reads the fixes.
  const write = async (...paths: string[]) => {
    for (const path of paths) disk.changed.fire(partial<vscode.Uri>({ scheme: 'file', fsPath: path }));
    await investigator.settled();
  };
  const create = async (path: string) => {
    disk.created.fire(partial<vscode.Uri>({ scheme: 'file', fsPath: path }));
    await investigator.settled();
  };
  return {
    investigator,
    RERUN_QUIET_MS,
    queries,
    reruns,
    handoffs,
    store,
    runs,
    error,
    run,
    save,
    write,
    create,
    disk,
    state,
  };
}

const boom = { message: 'Error: boom', eventId: 1, query: 'message:/boom/', location: 'src/a.ts:4', serverId: 'api' };

/** An error logged, its run going (or as given), and the error handed to an agent. */
async function handOver(
  h: ReturnType<typeof harness>,
  run: Partial<SessionSummary> = {},
  agent: 'copy' | 'claude' = 'copy',
) {
  h.error(1);
  h.run(run);
  await h.investigator.investigate(boom, agent);
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** A running run that has logged `count` quiet events after the save: enough to call the fix. */
function fixIt(h: ReturnType<typeof harness>, count = 58) {
  for (let id = 2; id < count + 2; id++)
    h.store.add({ id, level: 'info', message: 'ok', serverId: 'api', sessionId: 'run-1' });
  h.investigator.check();
}

test('a handed error is listed as handed with its agent, message, location, source, and when', async () => {
  const h = harness();
  const before = Date.now();
  await handOver(h);
  const [fix] = h.investigator.fixStates().filter((state) => state.message === 'Error: boom');
  assert.deepEqual(fix, {
    id: fix.id,
    message: 'Error: boom',
    location: 'src/a.ts:4',
    agent: 'your agent',
    phase: 'handed',
    files: 0,
    source: 'npm test',
    rerun: true,
    at: fix.at,
  });
  assert.ok(fix.at >= before && fix.at <= Date.now(), 'when it was handed over');
  assert.equal(fix.settledAt, undefined, 'not settled yet');
});

test('the agent is named as Claude Code, GitHub Copilot, or your agent', async () => {
  const h = harness();
  h.error(1);
  await h.investigator.investigate({ ...boom, message: 'a' }, 'claude');
  await h.investigator.investigate({ ...boom, message: 'b' }, 'copilot');
  await h.investigator.investigate({ ...boom, message: 'c' }, 'copy');
  assert.deepEqual(
    h.investigator.fixStates().map((fix) => fix.agent),
    ['your agent', 'GitHub Copilot', 'Claude Code'],
    'newest first',
  );
});

test('an error without a source is not tracked', async () => {
  const h = harness();
  h.store.add({ id: 1, level: 'error', message: 'Error: boom' });
  await h.investigator.investigate({ message: 'Error: boom', eventId: 1 }, 'copy');
  assert.deepEqual(h.investigator.fixStates(), []);
});

test('a save moves a fix to changed and counts each saved file once', async () => {
  const h = harness();
  await handOver(h);
  h.save('/w/a.ts');
  h.save('/w/a.ts');
  assert.deepEqual([h.investigator.fixStates()[0].phase, h.investigator.fixStates()[0].files], ['changed', 1]);
  h.save('/w/b.ts');
  assert.equal(h.investigator.fixStates()[0].files, 2);
});

test('an agent writing a file on disk, without the editor saving it, moves the fix to changed', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  await handOver(h, { status: 'exited' });
  assert.equal(h.disk.watchers, 1, 'the disk is watched from the start');
  await h.write('/w/src/math.js');
  await h.create('/w/src/new.js');
  await h.write('/w/src/math.js');
  assert.deepEqual([h.investigator.fixStates()[0].phase, h.investigator.fixStates()[0].files], ['changed', 2]);
  t.mock.timers.tick(h.RERUN_QUIET_MS);
  assert.deepEqual(h.reruns, ['api'], 'and the command runs again once the writes stop');
  await h.investigator.investigate(boom, 'copy');
  assert.equal(h.disk.watchers, 1, 'one watcher serves every fix');
});

test('what a build, an install, a test run, the app, the editor, or the agent writes is not a change to the code', async () => {
  const h = harness({ ignored: ['vendor/lib.php', 'db.sqlite3.bak'] });
  await handOver(h, { status: 'exited' });
  await h.write(
    '/w/node_modules/x/index.js',
    '/w/.git/index',
    '/w/.claude/settings.local.json',
    '/w/.idea/workspace.xml',
    '/w/.DS_Store',
    '/w/coverage/lcov.info',
    '/w/dist/app.js',
    '/w/app.log',
    '/w/db.sqlite3',
    '/w/db.sqlite3-journal',
    '/w/vendor/lib.php',
    '/w/db.sqlite3.bak',
  );
  assert.equal(h.investigator.fixStates()[0].phase, 'handed');
});

test('a write or a save outside the workspace is not a change to its code', async () => {
  const h = harness();
  await handOver(h, { status: 'exited' });
  await h.write('/elsewhere/src/a.ts', 'C:\\w\\src\\a.ts');
  h.save('/Users/me/Library/settings.json');
  assert.equal(h.investigator.fixStates()[0].phase, 'handed');
});

test('a folder named like a build folder is code below the top of the workspace or a package', async () => {
  const h = harness();
  await handOver(h, { status: 'exited' });
  await h.write('/w/src/logs/logger.ts', '/w/scripts/build/index.ts');
  assert.equal(h.investigator.fixStates()[0].files, 2);
  h.save('/w/out/edited-by-hand.js');
  assert.equal(h.investigator.fixStates()[0].files, 3, 'a save in the editor always counts');
});

test('a project under a folder named like a build folder still has its edits counted', async () => {
  const h = harness({ folder: '/tmp/build/app' });
  await handOver(h, { status: 'exited' });
  await h.write('/tmp/build/app/src/math.js');
  assert.equal(h.investigator.fixStates()[0].phase, 'changed');
  await h.write('/tmp/build/app/dist/math.js');
  assert.equal(h.investigator.fixStates()[0].files, 1, 'its own build folder is still skipped');
});

test('writes to many files are looked at together, once', async () => {
  const h = harness();
  await handOver(h, { status: 'exited' });
  let changes = 0;
  h.investigator.onChange(() => changes++);
  await h.write(...Array.from({ length: 500 }, (_, i) => `/w/src/gen/file${i}.ts`));
  assert.equal(changes, 1);
  assert.equal(h.investigator.fixStates()[0].files, 500);
});

test('what the check Logline started writes while it runs does not start another check', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  await handOver(h, { status: 'exited' });
  await h.write('/w/src/math.js');
  t.mock.timers.tick(h.RERUN_QUIET_MS);
  assert.deepEqual(h.reruns, ['api']);
  h.run({ id: 'run-2', startedAt: Date.now() + 1, status: 'running' });
  assert.equal(h.investigator.fixStates()[0].phase, 'checking');
  await h.write('/w/src/snapshot.json');
  t.mock.timers.tick(h.RERUN_QUIET_MS * 2);
  assert.deepEqual(h.reruns, ['api'], 'once');
  assert.equal(h.investigator.fixStates()[0].files, 1);
  // A save in the editor during the check is an edit: it counts, and the check runs again after it.
  h.save('/w/src/math.js');
  h.save('/w/src/other.ts');
  assert.equal(h.investigator.fixStates()[0].files, 2);
  t.mock.timers.tick(h.RERUN_QUIET_MS);
  assert.deepEqual(h.reruns, ['api', 'api']);
});

test('edits on disk while a run you started yourself is going still count', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  await handOver(h, { status: 'exited' });
  await h.write('/w/src/a.ts');
  // You restart the dev server before Logline's check: its run is going, but Logline did not start it.
  h.run({ id: 'run-2', startedAt: Date.now() + 1, status: 'running' });
  await h.write('/w/src/b.ts');
  await h.write('/w/src/c.ts');
  assert.equal(h.investigator.fixStates()[0].files, 3);
});

test('a save of a file that is not on disk does not count', async () => {
  const h = harness();
  await handOver(h);
  h.save('/w/a.ts', 'untitled');
  h.save('/w/a.ts', 'output');
  assert.deepEqual([h.investigator.fixStates()[0].phase, h.investigator.fixStates()[0].files], ['handed', 0]);
});

test('a run of the source started after the save and still going is checking', async () => {
  const h = harness();
  await handOver(h);
  h.save();
  assert.equal(h.investigator.fixStates()[0].phase, 'changed');
  h.run({ id: 'run-2', startedAt: Date.now() + 1000 });
  assert.equal(h.investigator.fixStates()[0].phase, 'checking');
  h.runs[1].status = 'stopping';
  assert.equal(h.investigator.fixStates()[0].phase, 'checking');
  h.runs[1].status = 'exited';
  assert.equal(h.investigator.fixStates()[0].phase, 'changed', 'an ended run is not being checked');
});

test('a run still going from before the save is not checking', async () => {
  const h = harness();
  await handOver(h, { startedAt: 1 });
  h.save();
  assert.equal(h.investigator.fixStates()[0].phase, 'changed');
});

test('a fix that settled as fixed carries the events and other errors of the run that showed it', async () => {
  const h = harness();
  await handOver(h);
  h.save();
  h.store.add({ id: 2, level: 'error', message: 'Error: other', serverId: 'api', sessionId: 'run-1' });
  fixIt(h, 58);
  const [fix] = h.investigator.fixStates();
  assert.equal(fix.phase, 'fixed');
  assert.equal(fix.events, 59, 'the other error counts as an event');
  assert.equal(fix.errors, 1);
  assert.equal(fix.rerun, undefined);
  assert.equal(fix.occurrences, undefined);
  assert.ok(fix.settledAt! >= fix.at, 'when it settled');
});

test('a fix that settled as failing carries how often the error happened again', async () => {
  const h = harness();
  await handOver(h);
  h.run({ id: 'run-2', startedAt: Date.now() + 1 });
  h.error(2, 'run-2');
  h.error(3, 'run-2');
  h.investigator.check();
  const [fix] = h.investigator.fixStates();
  assert.equal(fix.phase, 'failing');
  assert.equal(fix.occurrences, 2);
  assert.equal(fix.events, undefined);
  assert.equal(fix.rerun, undefined);
});

test('listeners hear a handoff, a save, and a settled fix, until they stop listening', async () => {
  const h = harness();
  let heard = 0;
  const subscription = h.investigator.onChange(() => heard++);
  await handOver(h);
  assert.equal(heard, 1, 'handoff');
  h.save();
  assert.equal(heard, 2, 'save');
  fixIt(h);
  assert.equal(heard, 3, 'settled');
  subscription.dispose();
  h.save();
  await h.investigator.investigate({ ...boom, message: 'again' }, 'copy');
  assert.equal(heard, 3);
});

test('a save with nothing being watched tells no one', () => {
  const h = harness();
  let heard = 0;
  h.investigator.onChange(() => heard++);
  h.save();
  assert.equal(heard, 0);
});

test('after a save, the failed command runs again once the saves have been quiet', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  await handOver(h, { status: 'exited' });
  let heard = 0;
  h.investigator.onChange(() => heard++);
  h.save();
  t.mock.timers.tick(h.RERUN_QUIET_MS - 1);
  assert.deepEqual(h.reruns, []);
  t.mock.timers.tick(1);
  assert.deepEqual(h.reruns, ['api']);
  await settle();
  assert.equal(heard, 2, 'the save, then the rerun');
  t.mock.timers.tick(h.RERUN_QUIET_MS * 3);
  assert.deepEqual(h.reruns, ['api'], 'once');
});

test('a rerun that fails to start still tells listeners, and the fix waits for a run', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness({ rerunFails: true });
  await handOver(h, { status: 'exited' });
  let heard = 0;
  h.investigator.onChange(() => heard++);
  h.save();
  t.mock.timers.tick(h.RERUN_QUIET_MS);
  await settle();
  assert.deepEqual(h.reruns, ['api']);
  assert.equal(heard, 2, 'the save, then the failed rerun');
  assert.equal(h.investigator.fixStates()[0].phase, 'changed');
});

test('each save restarts the wait before the rerun', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  await handOver(h, { status: 'exited' });
  h.save('/w/a.ts');
  t.mock.timers.tick(h.RERUN_QUIET_MS - 100);
  h.save('/w/b.ts');
  t.mock.timers.tick(h.RERUN_QUIET_MS - 100);
  assert.deepEqual(h.reruns, [], 'the second save pushed it back');
  t.mock.timers.tick(100);
  assert.deepEqual(h.reruns, ['api']);
});

test('nothing is rerun when Logline cannot rerun the source, or has no way to', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const cannot = harness({ canRerun: false });
  await handOver(cannot);
  cannot.save();
  t.mock.timers.tick(cannot.RERUN_QUIET_MS * 2);
  assert.deepEqual(cannot.reruns, []);
  assert.equal(cannot.investigator.fixStates()[0].rerun, undefined);

  const without = harness({ withRerun: false });
  await handOver(without);
  without.save();
  t.mock.timers.tick(without.RERUN_QUIET_MS * 2);
  assert.deepEqual(without.reruns, []);
  assert.equal(without.investigator.fixStates()[0].rerun, undefined);
});

test('a rerun that is no longer possible when the wait ends is not started', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  await handOver(h, { status: 'exited' });
  h.save();
  h.state.canRerun = false;
  t.mock.timers.tick(h.RERUN_QUIET_MS);
  assert.deepEqual(h.reruns, []);
});

test('a fix that settled is not rerun', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  await handOver(h);
  h.save();
  fixIt(h);
  t.mock.timers.tick(h.RERUN_QUIET_MS * 2);
  assert.deepEqual(h.reruns, []);
});

test('dismissing a fix removes it and cancels its rerun', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  await handOver(h, { status: 'exited' });
  h.save();
  let heard = 0;
  h.investigator.onChange(() => heard++);
  h.investigator.dismissFix(h.investigator.fixStates()[0].id);
  assert.deepEqual(h.investigator.fixStates(), []);
  assert.equal(heard, 1);
  t.mock.timers.tick(h.RERUN_QUIET_MS * 2);
  assert.deepEqual(h.reruns, []);
  h.investigator.dismissFix('nope');
  assert.equal(heard, 1, 'an unknown id changes nothing');
});

test('showing a fix searches for the event it started from, or the one that failed again', async () => {
  const h = harness();
  await handOver(h);
  await h.investigator.showFix(h.investigator.fixStates()[0].id);
  h.run({ id: 'run-2', startedAt: Date.now() + 1 });
  h.error(7, 'run-2');
  h.investigator.check();
  await h.investigator.showFix(h.investigator.fixStates()[0].id);
  await h.investigator.showFix('nope');
  assert.deepEqual(h.queries, ['id:1', 'id:7']);
});

test('a fixed fix is shown by the event it started from', async () => {
  const h = harness();
  await handOver(h);
  h.save();
  fixIt(h);
  await h.investigator.showFix(h.investigator.fixStates()[0].id);
  assert.deepEqual(h.queries, ['id:1']);
});

test('a failing fix is handed back to the same agent, from again, with the error as it happened again', async () => {
  const h = harness();
  await handOver(h);
  h.run({ id: 'run-2', startedAt: Date.now() + 1 });
  h.error(5, 'run-2');
  h.error(6, 'run-2');
  h.investigator.check();
  assert.deepEqual(h.handoffs, ['editor']);
  await h.investigator.fixAgain(h.investigator.fixStates()[0].id);
  assert.deepEqual(h.handoffs, ['editor', 'again']);
  const [fix] = h.investigator.fixStates();
  assert.equal(fix.agent, 'your agent');
  assert.equal(fix.phase, 'handed', 'the earlier fix is replaced by a new one');
  assert.equal(h.investigator.fixStates().length, 1);
});

test('a fix that is not failing is not handed back', async () => {
  const h = harness();
  await handOver(h);
  await h.investigator.fixAgain(h.investigator.fixStates()[0].id);
  h.save();
  fixIt(h);
  await h.investigator.fixAgain(h.investigator.fixStates()[0].id);
  await h.investigator.fixAgain('nope');
  assert.deepEqual(h.handoffs, ['editor']);
});

test('only the latest three settled fixes are kept', async () => {
  const h = harness();
  const sources = ['a', 'b', 'c', 'd'];
  for (const [index, name] of sources.entries()) {
    h.store.add({ id: index + 1, level: 'error', message: `Error: ${name}`, serverId: 'api', sessionId: 'run-1' });
  }
  h.run();
  for (const [index, name] of sources.entries())
    await h.investigator.investigate({ message: `Error: ${name}`, eventId: index + 1, serverId: 'api' }, 'copy');
  h.save();
  for (let id = 10; id < 80; id++)
    h.store.add({ id, level: 'info', message: 'ok', serverId: 'api', sessionId: 'run-1' });
  h.investigator.check();
  const kept = h.investigator.fixStates();
  assert.equal(kept.length, 3);
  assert.ok(kept.every((fix) => fix.phase === 'fixed'));
  assert.deepEqual(
    kept.map((fix) => fix.message),
    ['Error: d', 'Error: c', 'Error: b'],
  );
});

test('handing over the same error again replaces its earlier fix, settled or not', async () => {
  const h = harness();
  await handOver(h);
  const first = h.investigator.fixStates()[0].id;
  h.save();
  await h.investigator.investigate(boom, 'claude');
  const [second, ...rest] = h.investigator.fixStates();
  assert.equal(rest.length, 0);
  assert.notEqual(second.id, first);
  assert.deepEqual([second.agent, second.phase, second.files], ['Claude Code', 'handed', 0]);
  h.save();
  fixIt(h);
  await h.investigator.investigate(boom, 'copy');
  assert.deepEqual(
    h.investigator.fixStates().map((fix) => fix.phase),
    ['handed'],
  );
});

test('disposing stops a pending rerun', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  await handOver(h, { status: 'exited' });
  h.save();
  h.investigator.dispose();
  t.mock.timers.tick(h.RERUN_QUIET_MS * 2);
  assert.deepEqual(h.reruns, []);
});
