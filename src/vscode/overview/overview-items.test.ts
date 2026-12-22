import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  OverviewErrorGroup,
  OverviewFix,
  OverviewRequestStat,
  OverviewRun,
  OverviewRunnable,
  OverviewView,
} from '../../protocol/overview';
import {
  ERROR_GROUPS_SHOWN,
  FAILED_REQUESTS_SHOWN,
  RUNNABLES_SHOWN,
  attentionRows,
  durationText,
  errorTitle,
  md,
  runDetail,
  runRows,
  urlText,
} from './overview-items';

const view = (overrides: Partial<OverviewView> = {}): OverviewView => ({
  type: 'overview',
  logs: 0,
  errors: 0,
  errorGroups: [],
  errorGroupCount: 0,
  bytes: 0,
  maxBytes: 1,
  status: [],
  local: [],
  connections: [],
  run: { runs: [], runnables: [] },
  fixes: [],
  requests: { list: [], total: 0, failed: 0, slow: 0 },
  ai: { sessionsEnabled: true, sessions: [], sharing: { active: false, sources: 0 }, agents: [] },
  ...overrides,
});

const NOW = 10_000_000;

const run = (extra: Partial<OverviewRun> = {}): OverviewRun => ({
  id: 'dev',
  label: 'npm run dev',
  state: 'running',
  startedAt: NOW - 90_000,
  errors: 0,
  ...extra,
});

const runnable = (id: string): OverviewRunnable => ({
  id,
  name: id,
  origin: 'package.json' as never,
  file: 'package.json',
});

const fix = (extra: Partial<OverviewFix> = {}): OverviewFix => ({
  id: 'f1',
  message: 'boom',
  agent: 'Claude Code',
  phase: 'handed',
  files: 0,
  source: 'api',
  at: 0,
  ...extra,
});

const group = (key: string, extra: Partial<OverviewErrorGroup> = {}): OverviewErrorGroup => ({
  key,
  message: `error ${key}`,
  count: 5,
  ...extra,
});

const request = (operation: string, extra: Partial<OverviewRequestStat> = {}): OverviewRequestStat => ({
  operation,
  count: 3,
  failed: true,
  slow: false,
  trace: false,
  ...extra,
});

test('durations, addresses, and Markdown are written short and safe for a row', () => {
  assert.equal(durationText(12_000), '12s');
  assert.equal(durationText(4 * 60_000), '4m');
  assert.equal(durationText(2 * 3_600_000), '2h');
  assert.equal(durationText(-5), '0s');
  assert.equal(urlText('http://localhost:5173/'), 'localhost:5173');
  assert.equal(urlText('https://example.com/app'), 'example.com/app');
  assert.equal(md('a*b_c'), 'a\\*b\\_c');
  assert.equal(md('[x](y)'), '\\[x\\]\\(y\\)');
  assert.equal(md('plain'), 'plain');
});

test('runRows shows a running run with its address and actions, and leaves its errors to Needs attention', () => {
  const [row] = runRows(
    view({
      run: {
        runs: [run({ url: 'http://localhost:5173/', errors: 3, canRerun: true, canStop: true })],
        runnables: [],
      },
    }),
  );
  assert.equal(row.id, 'run:dev');
  assert.equal(row.label, 'npm run dev');
  assert.equal(row.description, 'localhost:5173');
  assert.deepEqual(row.icon, { id: 'circle-filled', color: 'testing.iconPassed' });
  assert.deepEqual(row.request, { type: 'showSource', id: 'dev' });
  assert.deepEqual(row.actions, {
    openUrl: { type: 'openUrl', id: 'dev' },
    restart: { type: 'rerun', id: 'dev' },
    stop: { type: 'stopSource', id: 'dev' },
  });
});

test("a run's icon and description say how it stands: failed with Rerun, stopping, or done", () => {
  const only = (extra: Partial<OverviewRun>) => runRows(view({ run: { runs: [run(extra)], runnables: [] } }))[0];
  const failed = only({ state: 'exited', exitCode: 1, endedAt: NOW, canRerun: true, canStop: true });
  assert.equal(failed.description, 'exited 1');
  assert.deepEqual(failed.icon, { id: 'error', color: 'errorForeground' });
  assert.deepEqual(failed.actions, { rerun: { type: 'rerun', id: 'dev' } }, 'no Stop once ended');
  const stopping = only({ state: 'stopping', canStop: true });
  assert.deepEqual(stopping.icon, { id: 'loading~spin' });
  assert.equal(stopping.description, undefined);
  const done = only({ state: 'exited', exitCode: 0, endedAt: NOW });
  assert.equal(done.description, 'done');
  assert.deepEqual(done.icon, { id: 'check' });
  assert.deepEqual(done.actions, {});
});

test('a run row tooltip carries the run detail', () => {
  const live = run({ url: 'http://localhost:5173/', errors: 1 });
  const [row] = runRows(view({ run: { runs: [live], runnables: [] } }));
  const text = row.tooltip!(NOW);
  assert.equal(runDetail(live, NOW), 'running · 1m');
  assert.ok(text.includes(md('running · 1m')));
  assert.ok(text.includes('**npm run dev**'));
  assert.ok(text.includes('1 error'));
  assert.ok(text.endsWith('Choose it to show its logs.'));
  assert.equal(runDetail(run({ state: 'exited', exitCode: 2, endedAt: NOW - 5 * 60_000 }), NOW), 'exited 2 · 5m ago');
  assert.equal(runDetail(run({ state: 'failed', endedAt: NOW }), NOW), 'failed · just now');
  assert.equal(runDetail(run({ state: 'stopping' }), NOW), 'stopping…');
});

test('runRows keeps each runnable in place and shows its newest run on its row, under its own name', () => {
  const runs = [
    run({ url: 'http://localhost:5173/', canStop: true, canRerun: true }),
    run({ id: 'test', label: 'npm run test', state: 'exited', exitCode: 1, endedAt: NOW, canRerun: true }),
  ];
  const runnables = [runnable('build'), runnable('dev'), runnable('test')];
  const rows = runRows(view({ logs: 5, run: { runs, runnables, preferred: 'dev' } }));
  assert.deepEqual(
    rows.map((row) => [row.id, row.label, row.description, row.icon?.id]),
    [
      ['runnable:dev', 'dev', 'localhost:5173', 'circle-filled'],
      ['runnable:build', 'build', undefined, 'play'],
      ['runnable:test', 'test', 'exited 1', 'error'],
    ],
  );
  assert.deepEqual(rows[0].request, { type: 'showSource', id: 'dev' });
  assert.ok(rows[0].tooltip!(NOW).includes('`npm run dev`'));
  assert.ok(!runRows(view({ run: { runs: [run()], runnables: [] } }))[0].tooltip!(NOW).includes('`'));
});

test('runRows lists a run of no runnable after them, and a launch configuration by its debug run', () => {
  const launch: OverviewRunnable = { ...runnable('launch:Server'), name: 'Server', origin: 'launch' };
  const runs = [run({ id: 'custom', label: 'make serve' }), run({ id: 'debug:1', label: 'Server', kind: 'debug' })];
  const rows = runRows(view({ logs: 5, run: { runs, runnables: [runnable('lint'), launch] } }));
  assert.deepEqual(
    rows.map((row) => row.id),
    ['runnable:lint', 'runnable:launch:Server', 'run:custom'],
  );
  assert.deepEqual(rows[1].request, { type: 'showSource', id: 'debug:1' });
  assert.equal(
    runRows(view({ logs: 5, run: { runs: [run({ kind: 'debug', label: 'Other' })], runnables: [launch] } }))[0].id,
    'runnable:launch:Server',
  );
});

test('runRows names the file of each runnable only when they come from more than one', () => {
  const other: OverviewRunnable = { ...runnable('api'), file: 'api/package.json' };
  const rows = runRows(view({ logs: 5, run: { runs: [], runnables: [runnable('dev'), other] } }));
  assert.deepEqual(
    rows.map((row) => row.description),
    ['package.json', 'api/package.json'],
  );
});

test('runRows caps the runnables that have not run, and a run runnable does not count toward it', () => {
  const runnables = Array.from({ length: RUNNABLES_SHOWN + 1 }, (_, i) => runnable(`r${i}`));
  const rows = runRows(view({ logs: 5, run: { runs: [run({ id: 'r0' })], runnables } }));
  assert.equal(rows.length, RUNNABLES_SHOWN + 1);
  assert.equal(rows.at(-1)!.id, 'runnable:r6');
});

test('runRows lists runnables with the preferred one first and caps them', () => {
  const runnables = Array.from({ length: RUNNABLES_SHOWN + 2 }, (_, i) => runnable(`r${i}`));
  const rows = runRows(view({ logs: 5, run: { runs: [], runnables, preferred: 'r3' } }));
  assert.equal(rows.length, RUNNABLES_SHOWN + 1);
  assert.equal(rows[0].id, 'runnable:r3');
  assert.equal(rows[1].id, 'runnable:r0');
  assert.deepEqual(rows[0].icon, { id: 'play' });
  assert.deepEqual(rows[0].request, { type: 'runRunnable', id: 'r3' });
  assert.equal(rows[0].description, undefined);
  assert.deepEqual(rows[RUNNABLES_SHOWN], {
    id: 'runnables:all',
    label: 'Show all…',
    icon: { id: 'ellipsis' },
    request: { type: 'command', command: 'pickRunnable' },
  });
});

test('runRows offers the first-run rows only while there are no logs', () => {
  const runnables = [runnable('dev')];
  const first = runRows(view({ run: { runs: [], runnables } }));
  assert.deepEqual(
    first.map((row) => row.label),
    ['dev', 'Capture my terminals', 'Open a log file…'],
  );
  assert.deepEqual(first[1].request, { type: 'command', command: 'captureTerminals' });
  assert.deepEqual(first[2].request, { type: 'command', command: 'openFile' });
  assert.equal(runRows(view({ logs: 1, run: { runs: [], runnables } })).length, 1);
  assert.equal(runRows(view({ run: { runs: [run({ id: 'other' })], runnables } })).length, 2);
  assert.deepEqual(runRows(view()), []);
});

test('a runnable tooltip shows its detail or command as code', () => {
  const rows = runRows(
    view({
      run: {
        runs: [],
        runnables: [
          { ...runnable('dev'), command: 'node `x`' },
          { ...runnable('b'), detail: 'vite' },
        ],
      },
    }),
  );
  assert.equal(rows[0].tooltip!(NOW), "Run **dev** with its logs captured\n\n`node 'x'`");
  assert.equal(rows[1].tooltip!(NOW), 'Run **b** with its logs captured\n\n`vite`');
});

test('attentionRows shows a fix that is under way with its agent and a spinner', () => {
  for (const phase of ['handed', 'changed', 'checking'] as const) {
    const [row] = attentionRows(view({ logs: 1, fixes: [fix({ phase, files: 2, rerun: true })] }));
    assert.equal(row.label, 'Fixing: boom');
    assert.equal(row.description, 'Claude Code');
    assert.deepEqual(row.icon, { id: 'loading~spin' });
    assert.deepEqual(row.request, { type: 'fix', id: 'f1', action: 'show' });
    assert.deepEqual(row.actions, { dismiss: { type: 'fix', id: 'f1', action: 'dismiss' } });
  }
});

test('a fix that settled says how: Fixed with Review, or Not fixed with Send back, each with Dismiss', () => {
  const [fixed] = attentionRows(view({ fixes: [fix({ phase: 'fixed', events: 40, errors: 0 })] }));
  assert.equal(fixed.label, 'Fixed: boom');
  assert.equal(fixed.description, 'not seen in 40 events, no other errors');
  assert.deepEqual(fixed.icon, { id: 'pass', color: 'testing.iconPassed' });
  assert.deepEqual(fixed.actions, {
    review: { type: 'fix', id: 'f1', action: 'changes' },
    dismiss: { type: 'fix', id: 'f1', action: 'dismiss' },
  });
  const [failing] = attentionRows(view({ fixes: [fix({ phase: 'failing', occurrences: 3 })] }));
  assert.equal(failing.label, 'Not fixed: boom');
  assert.equal(failing.description, 'happened 3 more times in api');
  assert.deepEqual(failing.icon, { id: 'error', color: 'errorForeground' });
  assert.deepEqual(failing.actions, {
    sendBack: { type: 'fix', id: 'f1', action: 'again' },
    dismiss: { type: 'fix', id: 'f1', action: 'dismiss' },
  });
});

test('attentionRows lists an error group once, as its fix', () => {
  const rows = attentionRows(
    view({ fixes: [fix({ message: 'error a' })], errorGroups: [group('a')], errorGroupCount: 1 }),
  );
  assert.deepEqual(
    rows.map((row) => row.id),
    ['fix:f1'],
  );
});

test('error groups are capped and the rest counted, a group shown as its fix counting once', () => {
  const groups = Array.from({ length: 6 }, (_, i) => group(`g${i}`));
  const rows = attentionRows(view({ errorGroups: groups, errorGroupCount: 6 }));
  assert.equal(rows.length, ERROR_GROUPS_SHOWN + 1);
  assert.equal(rows[ERROR_GROUPS_SHOWN].label, '3 more in Analyze');
  assert.deepEqual(rows[ERROR_GROUPS_SHOWN].request, { type: 'command', command: 'showErrors' });
  const five = Array.from({ length: 5 }, (_, i) => group(`g${i}`));
  const withFix = attentionRows(view({ fixes: [fix({ message: 'error g0' })], errorGroups: five, errorGroupCount: 5 }));
  assert.equal(withFix.length, 1 + ERROR_GROUPS_SHOWN + 1);
  assert.equal(withFix.at(-1)!.label, '1 more in Analyze');
});

test('an error row shows its count, source, new marker, and a fix action', () => {
  const [row] = attentionRows(
    view({ errorGroups: [group('a', { count: 1200, isNew: true, source: 'dev' })], errorGroupCount: 1 }),
  );
  assert.equal(row.id, 'error:a');
  assert.equal(row.label, 'error a');
  assert.equal(row.description, '×1.2k · dev · new');
  assert.ok(row.tooltip!(NOW).includes('1,200 errors in dev · new'));
  assert.deepEqual(row.icon, { id: 'error', color: 'errorForeground' });
  assert.deepEqual(row.request, { type: 'showError', key: 'a' });
  assert.deepEqual(row.actions, { fix: { type: 'investigateError', key: 'a' } });
  const [plain] = attentionRows(view({ errorGroups: [group('b')], errorGroupCount: 1 }));
  assert.equal(plain.description, '×5');
});

test('errorTitle keeps what tells an error apart, and the tooltip keeps the message', () => {
  assert.equal(errorTitle('Error: connect ECONNREFUSED 127.0.0.1:5432'), 'ECONNREFUSED 127.0.0.1:5432');
  assert.equal(errorTitle('getaddrinfo ENOTFOUND db.local'), 'ENOTFOUND db.local');
  assert.equal(errorTitle('spawn npm ENOENT'), 'spawn npm ENOENT');
  assert.equal(
    errorTitle("TypeError: Cannot read properties of undefined (reading 'id')"),
    "TypeError: Cannot read 'id' of undefined",
  );
  assert.equal(errorTitle("Cannot read property 'x' of null"), "Cannot read property 'x' of null");
  assert.equal(errorTitle('Uncaught Error: boom\n    at main.js:1'), 'boom');
  assert.equal(errorTitle('Error: '), 'Error:');
  assert.equal(errorTitle('   '), '   ');
  const message = 'Error: connect ECONNREFUSED 127.0.0.1:5432';
  const [row] = attentionRows(view({ errorGroups: [group('a', { message })], errorGroupCount: 1 }));
  assert.equal(row.label, 'ECONNREFUSED 127.0.0.1:5432');
  assert.ok(row.tooltip!(NOW).startsWith(md(message)));
});

test('failing requests are listed with a trace action only when there is a trace, capped with the rest counted', () => {
  const rows = attentionRows(
    view({
      requests: {
        list: [
          request('GET /a', { status: 500, trace: true }),
          request('GET /b'),
          request('GET /ok', { failed: false }),
        ],
        total: 3,
        failed: 2,
        slow: 0,
      },
    }),
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].label, 'GET /a fails');
  assert.equal(rows[0].description, '500');
  assert.deepEqual(rows[0].request, { type: 'showRequest', operation: 'GET /a' });
  assert.deepEqual(rows[0].actions, { trace: { type: 'showRequest', operation: 'GET /a', trace: true } });
  assert.equal(rows[1].description, 'errors');
  assert.equal(rows[1].actions, undefined);
  const list = Array.from({ length: 4 }, (_, i) => request(`GET /${i}`, { status: 500 }));
  const capped = attentionRows(view({ requests: { list, total: 4, failed: 4, slow: 0 } }));
  assert.equal(capped.length, FAILED_REQUESTS_SHOWN + 1);
  assert.equal(capped.at(-1)!.label, '2 more in Analyze');
});

test('attentionRows lists only status problems, with a request when they have an action', () => {
  const rows = attentionRows(
    view({
      status: [
        { area: 'Receiver', state: 'problem', summary: 'Not running', action: 'Start the receiver' },
        { area: 'Capture', state: 'problem', summary: 'Off' },
        { area: 'Storage', state: 'ok', summary: 'Fine' },
      ],
    }),
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].id, 'status:Receiver');
  assert.equal(rows[0].description, 'Not running');
  assert.deepEqual(rows[0].icon, { id: 'warning', color: 'problemsWarningIcon.foreground' });
  assert.deepEqual(rows[0].request, { type: 'runStatus', area: 'Receiver' });
  assert.equal(rows[1].request, undefined);
});

test('attentionRows warns about memory from 80 percent', () => {
  const [row] = attentionRows(view({ bytes: 80, maxBytes: 100 }));
  assert.equal(row.id, 'memory');
  assert.equal(row.description, '80% of the limit used');
  assert.deepEqual(row.request, { type: 'command', command: 'showStatus' });
  assert.equal(attentionRows(view({ bytes: 79, maxBytes: 100 })).length, 0);
  assert.equal(attentionRows(view({ bytes: 500, maxBytes: 100 }))[0].description, '100% of the limit used');
});

test('attentionRows says nothing needs you only when there are logs', () => {
  const [row] = attentionRows(view({ logs: 3 }));
  assert.deepEqual(row, { id: 'clear', label: 'Nothing needs you', icon: { id: 'check' } });
  assert.deepEqual(attentionRows(view()), []);
  assert.equal(attentionRows(view({ logs: 3, errorGroups: [group('a')], errorGroupCount: 1 })).length, 1);
});

test('an alert that fires is a line after the fixes, with its logs, its change, and its removal', () => {
  const rows = attentionRows(
    view({
      logs: 1,
      fixes: [fix()],
      errorGroups: [group('a')],
      errorGroupCount: 1,
      alerts: [{ name: 'api *errors*', text: '12% failing', detail: '12 of 100 requests failed.' }],
    }),
  );
  assert.deepEqual(
    rows.map((row) => row.id),
    ['fix:f1', 'alert:api *errors*', 'error:a'],
  );
  const { tooltip, ...row } = rows[1];
  assert.deepEqual(row, {
    id: 'alert:api *errors*',
    label: 'api *errors*',
    description: '12% failing',
    icon: { id: 'bell', color: 'problemsWarningIcon.foreground' },
    request: { type: 'showAlert', name: 'api *errors*' },
    actions: {
      editAlert: { type: 'editAlert', name: 'api *errors*' },
      removeAlert: { type: 'removeAlert', name: 'api *errors*' },
    },
  });
  assert.match(tooltip!(0), /^\*\*api \\\*errors\\\*\*\*\n\n12 of 100 requests failed\\\./);
});
