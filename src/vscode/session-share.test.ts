import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import test, { type TestContext } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Span } from '../core/otel/otlp';
import type { LogEvent, SessionSummary } from '../core/types';
import { fakeContext, fakeVscode, Uri, type Notice } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

let target: Uri | undefined;
let importUris: Uri[] = [];
const fake = fakeVscode({
  window: { showSaveDialog: async () => target, showOpenDialog: async () => importUris },
  extensions: { getExtension: () => ({ packageJSON: { version: '1.30.0' } }) },
});
fake.prompts.pick = (items: { format: string }[]) => items.find((item) => item.format === 'logline');
const { LogsController } = withVscode(
  fake.vscode,
  () => require('./logs-controller') as typeof import('./logs-controller'),
);
const { WatchStatus } = withVscode(
  fake.vscode,
  () => require('./status/watch-status') as typeof import('./status/watch-status'),
);
const { CaptureStatus } = withVscode(
  fake.vscode,
  () => require('./status/capture-status') as typeof import('./status/capture-status'),
);
type Controller = InstanceType<typeof LogsController>;

const TRACE = 'a'.repeat(32);
const AT = 1_700_000_000_000;

async function setup(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'logline-session-'));
  fake.messages.clear();
  fake.progress.cancelled = false;
  fake.settings.clear();
  fake.workspace.folders = [root];
  const made: Controller[] = [];
  t.after(async () => {
    for (const controller of made) await controller.dispose();
    await rm(root, { recursive: true, force: true });
  });
  return {
    root,
    file: path.join(root, 'shop.logline'),
    window: () => {
      const controller = new LogsController(fakeContext());
      made.push(controller);
      return controller;
    },
  };
}

const span = (more: Partial<Span> = {}): Span => ({
  traceId: TRACE,
  spanId: 'b'.repeat(16),
  name: 'GET /cart',
  kind: 2,
  startMs: AT,
  endMs: AT + 10,
  service: 'api',
  attributes: {},
  events: [],
  status: { code: 0 },
  ...more,
});

function run(id: string, more: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id,
    serverId: 'api',
    server: 'api',
    status: 'exited',
    startedAt: AT,
    endedAt: AT + 100,
    events: 0,
    sourceKind: 'process',
    command: `npm run ${id}`,
    ...more,
  };
}

/** A window that captured an error with its crash, in two runs, with a trace. */
function capture(controller: Controller, root: string) {
  const log = (raw: string, sessionId: string, serverId = 'api') =>
    controller.ingestion.accept(raw, 'stdout', { serverId, server: serverId, sessionId })!;
  controller.registry.records.set('dev', run('dev', { cwd: root }));
  controller.registry.records.set('test', run('test', { status: 'failed', exitCode: 1 }));
  const secret = ['hunter', 'two'].join('');
  log(JSON.stringify({ level: 'info', message: 'start', time: AT, password: secret }), 'dev');
  log(JSON.stringify({ level: 'error', message: 'checkout failed', time: AT + 5, traceId: TRACE }), 'dev');
  log(`TypeError: no cart\n    at charge (${root}/src/cart.ts:3:9)`, 'dev');
  log(JSON.stringify({ level: 'warn', message: 'slow', time: AT + 9 }), 'test');
  controller.spans.add(span());
  return { secret };
}

const accept = (notice: Notice) => (notice.modal ? 'Save…' : undefined);
const rows = (controller: Controller) => controller.store.all().map((item) => [item.level, item.message]);

test('what one window shows is saved to a file, and another opens it as the same rows, runs, and traces', async (t) => {
  const { root, file, window } = await setup(t);
  const from = window();
  const { secret } = capture(from, root);
  fake.settings.set('logline.redactExports', false);
  from.config.refresh();
  target = Uri.file(file);
  fake.messages.answer = accept;
  const events: string[] = [];
  from.transfer.session!.saved = () => events.push('saved');
  await from.transfer.exportLogs({ query: 'level:>=info' });

  const asked = fake.messages.shown.find((notice) => notice.modal)!;
  assert.match(asked.message, /^Save 4 events as a session/);
  const { detail } = asked.options as { detail: string };
  assert.match(detail, /Sources: api\n/);
  assert.match(detail, /Times: .+ to .+/);
  assert.match(detail, /Traces: 1 span\n/);
  assert.match(detail, /Search: level:>=info/);
  assert.match(detail, /1 value was redacted.*cannot promise to find them all/);
  assert.match(detail, /Nothing is uploaded/);
  assert.deepEqual(events, ['saved']);
  const text = gunzipSync(await readFile(file)).toString('utf8');
  assert.ok(!text.includes(secret), 'redacted although redactExports is off');
  assert.ok(!text.includes(root), 'no path of this machine');
  assert.equal((JSON.parse(text.split('\n')[0]) as { app: string }).app, '1.30.0');

  const to = window();
  fake.messages.clear();
  importUris = [Uri.file(file)];
  const imports: [number, string[]][] = [];
  to.transfer.imported = (_ms, count, formats) => imports.push([count, formats]);
  await to.transfer.importLogs();
  assert.deepEqual(imports, [[4, ['logline']]]);
  assert.deepEqual(rows(to), rows(from));
  assert.deepEqual(
    to.store.all().map((item) => item.timestampMs),
    from.store.all().map((item) => item.timestampMs),
  );
  const snapshot = to.snapshot({ type: 'snapshot' });
  assert.deepEqual(
    snapshot.servers.map((server) => [server.label, server.kind]),
    [['Shared · api', 'import']],
  );
  assert.deepEqual(
    snapshot.sessions.map((session) => [session.command, session.status, session.startedAt, session.detail]),
    [
      ['npm run dev', 'exited', AT, 'shared · exited'],
      ['npm run test', 'failed', AT, 'shared · exited 1'],
    ],
  );
  assert.match(snapshot.sessions[0].tooltip!, /Shared in\tshop\.logline\nSaved\t.+\nCaptured as\tprocess\nRan in\t\./);
  assert.equal(snapshot.sessions[0].cwd, undefined, 'a folder the file names is only text');
  // The crash is still tied to its error, by the ids of this window.
  const [, failure, crash] = to.store.all();
  assert.equal(from.store.all()[2].attachedTo, from.store.all()[1].id);
  assert.equal(crash.attachedTo, failure.id);
  assert.equal(to.traceView(TRACE).spans.length, 1);
  assert.equal(to.traceView(TRACE).logs.length, 1);
  // Searches by source still match, as ids and names only gained a prefix.
  assert.equal(to.snapshot({ type: 'snapshot', query: 'server:api serverId:api' }).matched, 4);
  // Offered, not applied.
  assert.equal(snapshot.applyQuery, undefined);
  const said = fake.messages.shown.at(-1)!;
  assert.match(
    said.message,
    /Opened 4 events from 1 source in shop\.logline\. It was saved with the search level:>=info/,
  );
  assert.match(said.message, /not applied/);
  assert.deepEqual(said.buttons, ['Show Its Search']);
});

test('the search a session was saved with is applied when it is asked for', async (t) => {
  const { file, window } = await setup(t);
  const controller = window();
  const open = async (search: unknown, count = 1) => {
    const events = Array.from({ length: count }, (_, index) => ({
      event: { id: index, level: 'info', message: 'm', serverId: `s${index}` },
    }));
    const records = [{ logline: 'session', version: 1, search }, ...events, { end: {} }];
    await writeFile(file, gzipSync(records.map((record) => JSON.stringify(record)).join('\n')));
    fake.messages.clear();
    fake.messages.answer = 'Show Its Search';
    await controller.transfer.importFiles([Uri.file(file)]);
    await new Promise((resolve) => setImmediate(resolve));
    return { notice: fake.messages.shown.at(-1)!, snapshot: controller.snapshot({ type: 'snapshot' }) };
  };
  const one = await open({ query: 'level:error', levels: ['error', 'warn'] });
  assert.equal(one.snapshot.applyQuery, 'level:error');
  assert.match(one.snapshot.applySource!, /^shared:[0-9a-f]+:s0$/);
  assert.match(one.notice.message, /and the levels error, warn, which is not applied/);
  const two = await open({ query: 'timeout' }, 2);
  assert.equal(two.snapshot.applyQuery, 'timeout');
  assert.equal(two.snapshot.applySource, undefined);
  // A window of time or a diff is the sender's, and a broken pattern is no search.
  const relative = await open({ query: 'level:error last:5m' });
  assert.deepEqual(relative.notice.buttons, []);
  assert.match(relative.notice.message, /depends on when and where/);
  assert.deepEqual((await open({ query: 'message:/(/' })).notice.buttons, []);
  assert.deepEqual((await open(undefined)).notice.buttons, []);
});

test('nothing is written when saving is not confirmed, cancelled, or there is nothing to share', async (t) => {
  const { root, file, window } = await setup(t);
  const controller = window();
  target = Uri.file(file);
  await controller.transfer.exportLogs();
  assert.match(fake.messages.shown.at(-1)!.message, /no logs here to share/);
  capture(controller, root);
  fake.messages.answer = undefined;
  await controller.transfer.exportLogs();
  fake.messages.answer = accept;
  target = undefined;
  await controller.transfer.exportLogs();
  target = Uri.file(file);
  fake.progress.cancelled = true;
  await controller.transfer.exportLogs();
  await assert.rejects(readFile(file), /ENOENT/);
  assert.equal(fake.messages.errors.length, 0);

  fake.progress.cancelled = false;
  target = Uri.file(path.join(root, 'missing', 'x.logline'));
  const failed: string[] = [];
  controller.transfer.failed = (area) => failed.push(area);
  await controller.transfer.exportLogs();
  assert.match(fake.messages.errors.at(-1)!, /Could not save the session/);
  assert.deepEqual(failed, ['export']);
});

test('the dialog says what was left out and that AI calls carry what was said', () => {
  const { describePlan } = withVscode(
    fake.vscode,
    () => require('./session-share') as typeof import('./session-share'),
  );
  const names = Array.from({ length: 9 }, (_, index) => ({ id: `s${index}`, name: `svc-${index}`, events: 1 }));
  const text = describePlan(
    {
      header: {
        logline: 'session',
        version: 1,
        app: '',
        madeAt: '',
        counts: { events: 9, spans: 2, sources: 9, runs: 0 },
        omitted: { events: 1200, spans: 1 },
        redacted: 0,
        sources: names,
        runs: [],
      },
      events: [],
      spans: [],
      prompts: true,
    },
    'utc',
  );
  assert.match(text, /svc-5, and 3 more/);
  assert.match(text, /2 spans, with the prompts and replies of AI calls/);
  assert.match(text, /Left out for size: the oldest 1,200 events and 1 span/);
  assert.match(text, /Nothing was found to redact/);
  assert.doesNotMatch(text, /Times:/);
});

test('opening a session sets off nothing that live logs would', async (t) => {
  const { file, window } = await setup(t);
  const failure = {
    kind: 'test-failure',
    scope: 'local',
    test: 'adds',
    file: 'src/a.test.ts',
    line: 1,
    command: 'npm test',
  };
  const events: Partial<LogEvent>[] = [
    { level: 'error', message: 'TypeError: x', raw: `TypeError: x\n    at f (./src/a.ts:1:1)`, sessionId: 'r' },
    { level: 'info', message: 'Local: http://localhost:5173/', raw: 'Local: http://localhost:5173/', sessionId: 'r' },
    { level: 'error', message: 'Test failed: adds', raw: JSON.stringify(failure), isJson: true, fields: failure },
    { level: 'info', message: 'ran', raw: 'x', sessionId: 'r', fields: { kind: 'agent', command: 'rm -rf x' } },
  ];
  const header = {
    logline: 'session',
    version: 1,
    runs: [
      { id: 'r', serverId: 'terminal:1', name: 'npm test', status: 'failed', kind: 'terminal', startedAt: AT },
      { id: 'live', serverId: 'terminal:1', status: 'running' },
    ],
  };
  await writeFile(
    file,
    gzipSync(
      [header, ...events.map((item, id) => ({ event: { id, serverId: 'terminal:1', ...item } })), { end: {} }]
        .map((record) => JSON.stringify(record))
        .join('\n'),
    ),
  );
  const controller = window();
  const started: string[] = [];
  const kinds: string[] = [];
  controller.runStarted = (record) => started.push(record.id);
  controller.usage = { capture: (kind: string) => kinds.push(kind), record: () => {} } as never;
  const watch = new WatchStatus({
    store: controller.store,
    generation: () => controller.state.generation,
    searches: () => [{ id: 'w', name: 'errors', query: 'level:error', watch: true }] as never,
  });
  const status = new CaptureStatus({
    store: controller.store,
    generation: () => controller.state.generation,
    enabled: () => true,
    showQuery: async () => {},
  });
  t.after(() => (watch.dispose(), status.dispose()));
  watch.refresh();
  controller.ingestion.accept('a local line', 'stdout', { serverId: 'api', server: 'api', sessionId: 'dev' });
  const persisted: string[] = [];
  controller.persistence.persist = (raw: string) => void persisted.push(raw);

  controller.registry.records.set('dev', run('dev', { sourceKind: 'terminal', status: 'running' }));
  started.length = kinds.length = 0;
  await controller.transfer.importFiles([Uri.file(file)]);
  assert.equal(controller.store.size, 5);
  controller.checkTestRuns();
  watch.refresh();
  status.refresh();
  assert.deepEqual([started, kinds, persisted], [[], [], []], 'no run started, nothing counted as capture or kept');
  assert.equal(controller.store.size, 5, 'a test run in it is not read again');
  assert.equal(watch.total, 0, 'a watched search counts only live matches');
  assert.equal(status.errors, 0);
  assert.match(fake.statusBar.items.at(-1)!.text, / 1 log$/, 'the status bar counts what this window captured');
  assert.equal(controller.usageSummary().eventsCaptured(), 1);
  assert.equal(controller.usageSummary().sources(), 1);
  assert.equal(controller.recentLocalUrl(), undefined, 'an address in it is not offered to open');
  controller.siteTracker.process(controller.store.eventsAfter(0));
  assert.equal(controller.siteTracker.total, 1);
  assert.deepEqual(controller.unclaimedSensitive().findings, []);

  // A later local crash is not tied to an error from the file.
  const crash = controller.ingestion.accept('TypeError: y\n    at g (b.ts:1:1)', 'stderr', {
    serverId: 'api',
    server: 'api',
    sessionId: 'dev',
  })!;
  assert.equal(crash.attachedTo, undefined);

  // Its command never reaches a terminal.
  const agent = controller.store.all().find((item) => item.fields?.kind === 'agent')!;
  await controller.agentCall(agent.id, 'terminal');
  assert.match(fake.messages.warnings.at(-1)!, /from a shared session/);
  assert.equal(fake.terminals.length, 0);
});

test('its spans never join a trace of this window, and a session opened twice stays two', async (t) => {
  const { root, file, window } = await setup(t);
  const from = window();
  capture(from, root);
  target = Uri.file(file);
  fake.messages.answer = accept;
  await from.transfer.exportLogs();
  const to = window();
  to.spans.add(span({ spanId: 'c'.repeat(16), sessionId: 'mine' }));
  await to.transfer.importFiles([Uri.file(file), Uri.file(file)]);
  assert.deepEqual(
    to.traceView(TRACE).spans.map((row) => row.spanId),
    ['c'.repeat(16)],
  );
  assert.match(fake.messages.shown.at(-1)!.message, /1 span of traces already in this window/);
  assert.equal(to.store.serverIds().length, 2);
  assert.equal(to.registry.records.size, 4);
  const [first] = to.store.serverIds();
  await to.removeSource(first);
  assert.equal(to.store.size, 4);
  assert.equal(to.registry.records.size, 2);

  const alone = window();
  await alone.transfer.importFiles([Uri.file(file)]);
  assert.deepEqual([...alone.spans.entries(false)], [], 'telemetry checks read only what this window received');
  assert.equal([...alone.spans.entries()].length, 1);
});

test('agents read a shared session as any source, but a wait for new logs is not answered by it', async (t) => {
  const { root, file, window } = await setup(t);
  const from = window();
  capture(from, root);
  target = Uri.file(file);
  fake.messages.answer = (notice) => (notice.modal ? notice.buttons[0] : undefined);
  await from.transfer.exportLogs();
  const to = window();
  await to.shareWithAgent();
  const { shareId } = to.agentAccess.status();
  const waiting = to.agentAccess.wait({ shareId: shareId! }, 0, 400);
  await to.transfer.importFiles([Uri.file(file)]);
  assert.equal((await waiting).events.length, 0);
  assert.equal(to.agentAccess.search({ shareId: shareId! }).events.length, 4);
});

test('a damaged, foreign, or newer file is explained, and what was read is kept', async (t) => {
  const { file, window } = await setup(t);
  const from = window();
  for (let index = 0; index < 3000; index++)
    from.ingestion.accept(`line ${index} ${Math.sin(index)}`, 'stdout', {
      serverId: 'api',
      server: 'api',
      sessionId: 'dev',
    });
  target = Uri.file(file);
  fake.messages.answer = accept;
  await from.transfer.exportLogs();
  const bytes = await readFile(file);
  await writeFile(file, bytes.subarray(0, bytes.length / 2));
  const to = window();
  await to.transfer.importFiles([Uri.file(file)]);
  assert.ok(to.store.size > 500 && to.store.size < 3000);
  assert.match(fake.messages.warnings.at(-1)!, /cut short or damaged/);

  const failed: string[] = [];
  to.transfer.failed = (area) => failed.push(area);
  const { size } = to.store;
  await writeFile(file, 'plain text');
  await to.transfer.importFiles([Uri.file(file)]);
  assert.match(fake.messages.warnings.at(-1)!, /not a Logline session file/);
  await writeFile(file, gzipSync(JSON.stringify({ logline: 'session', version: 2, app: '9.9.9' })));
  await to.transfer.importFiles([Uri.file(file)]);
  assert.match(fake.messages.warnings.at(-1)!, /newer Logline \(9\.9\.9/);
  assert.deepEqual(failed, ['import', 'import']);
  assert.equal(to.store.size, size);

  // A window that keeps fewer events says so.
  await writeFile(file, bytes);
  fake.settings.set('logline.maxEvents', 1000);
  const small = window();
  await small.transfer.importFiles([Uri.file(file)]);
  assert.equal(small.store.size, 1000);
  assert.match(fake.messages.warnings.at(-1)!, /Only the newest 1,000 events fit/);
});
