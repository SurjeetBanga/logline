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
  ageText,
  attentionRows,
  durationText,
  md,
  runDetail,
  runRows,
  shortCount,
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

test('shortCount abbreviates thousands and millions', () => {
  assert.equal(shortCount(950), '950');
  assert.equal(shortCount(1200), '1.2k');
  assert.equal(shortCount(256000), '256k');
  assert.equal(shortCount(1_300_000), '1.3M');
});

test('ageText is coarse and never negative', () => {
  assert.equal(ageText(NOW - 30_000, NOW), 'now');
  assert.equal(ageText(NOW + 5000, NOW), 'now');
  assert.equal(ageText(NOW - 4 * 60_000, NOW), '4m');
  assert.equal(ageText(NOW - 2 * 3_600_000, NOW), '2h');
  assert.equal(ageText(NOW - 3 * 86_400_000, NOW), '3d');
});

test('durationText gives seconds, minutes, and hours', () => {
  assert.equal(durationText(12_000), '12s');
  assert.equal(durationText(4 * 60_000), '4m');
  assert.equal(durationText(2 * 3_600_000), '2h');
  assert.equal(durationText(-5), '0s');
});

test('urlText drops the scheme and a trailing slash', () => {
  assert.equal(urlText('http://localhost:5173/'), 'localhost:5173');
  assert.equal(urlText('https://example.com/app'), 'example.com/app');
});

test('md escapes the characters Markdown reads', () => {
  assert.equal(md('a*b_c'), 'a\\*b\\_c');
  assert.equal(md('[x](y)'), '\\[x\\]\\(y\\)');
  assert.equal(md('plain'), 'plain');
});

test('runRows shows a running run with its address, errors, and actions', () => {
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
  assert.equal(row.description, 'localhost:5173 · 3 errors');
  assert.deepEqual(row.icon, { id: 'circle-filled', color: 'testing.iconPassed' });
  assert.deepEqual(row.request, { type: 'showSource', id: 'dev' });
  assert.deepEqual(row.actions, {
    openUrl: { type: 'openUrl', id: 'dev' },
    restart: { type: 'rerun', id: 'dev' },
    stop: { type: 'stopSource', id: 'dev' },
  });
});

test('runRows shows an ended failed run with rerun and no stop', () => {
  const [row] = runRows(
    view({
      run: {
        runs: [run({ state: 'exited', exitCode: 1, endedAt: NOW, canRerun: true, canStop: true })],
        runnables: [],
      },
    }),
  );
  assert.equal(row.description, 'exited 1');
  assert.deepEqual(row.icon, { id: 'error', color: 'errorForeground' });
  assert.deepEqual(row.actions, { rerun: { type: 'rerun', id: 'dev' } });
});

test('runRows spins while a run is stopping', () => {
  const [row] = runRows(view({ run: { runs: [run({ state: 'stopping', canStop: true })], runnables: [] } }));
  assert.deepEqual(row.icon, { id: 'loading~spin' });
  assert.equal(row.description, '');
});

test('runRows marks a run that exited 0 as done', () => {
  const [row] = runRows(view({ run: { runs: [run({ state: 'exited', exitCode: 0, endedAt: NOW })], runnables: [] } }));
  assert.equal(row.description, 'done');
  assert.deepEqual(row.icon, { id: 'check' });
  assert.deepEqual(row.actions, {});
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

test('runRows ends with a sources row that opens the Logs panel', () => {
  const rows = runRows(
    view({
      local: [
        { id: 'a', label: 'a', running: true, events: 1 },
        { id: 'b', label: 'b', running: false, events: 1 },
      ],
    }),
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].label, '2 sources in Logs');
  assert.equal(rows[0].description, '1 running');
  assert.deepEqual(rows[0].request, { type: 'command', command: 'showLogs' });
  const idle = runRows(view({ connections: [{ id: 'c', label: 'c', running: false, events: 0 }] }));
  assert.equal(idle[0].label, '1 source in Logs');
  assert.equal(idle[0].description, undefined);
});

test('runRows lists runnables with the preferred one first and caps them', () => {
  const runnables = Array.from({ length: RUNNABLES_SHOWN + 2 }, (_, i) => runnable(`r${i}`));
  const rows = runRows(view({ logs: 5, run: { runs: [], runnables, preferred: 'r3' } }));
  assert.equal(rows.length, RUNNABLES_SHOWN + 1);
  assert.equal(rows[0].id, 'runnable:r3');
  assert.equal(rows[1].id, 'runnable:r0');
  assert.deepEqual(rows[0].icon, { id: 'play' });
  assert.deepEqual(rows[0].request, { type: 'runRunnable', id: 'r3' });
  assert.equal(rows[0].description, 'package.json');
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

test('attentionRows shows a fixed fix with review and dismiss', () => {
  const [row] = attentionRows(view({ fixes: [fix({ phase: 'fixed', events: 40, errors: 0 })] }));
  assert.equal(row.label, 'Fixed: boom');
  assert.equal(row.description, 'not seen in 40 events, no other errors');
  assert.deepEqual(row.icon, { id: 'pass', color: 'testing.iconPassed' });
  assert.deepEqual(row.actions, {
    review: { type: 'fix', id: 'f1', action: 'changes' },
    dismiss: { type: 'fix', id: 'f1', action: 'dismiss' },
  });
});

test('attentionRows shows a failing fix with send back and dismiss', () => {
  const [row] = attentionRows(view({ fixes: [fix({ phase: 'failing', occurrences: 3 })] }));
  assert.equal(row.label, 'Not fixed: boom');
  assert.equal(row.description, 'happened 3 more times in api');
  assert.deepEqual(row.icon, { id: 'error', color: 'errorForeground' });
  assert.deepEqual(row.actions, {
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

test('attentionRows caps error groups and counts the rest', () => {
  const groups = Array.from({ length: 6 }, (_, i) => group(`g${i}`));
  const rows = attentionRows(view({ errorGroups: groups, errorGroupCount: 6 }));
  assert.equal(rows.length, ERROR_GROUPS_SHOWN + 1);
  assert.equal(rows[ERROR_GROUPS_SHOWN].label, '3 more in Analyze');
  assert.deepEqual(rows[ERROR_GROUPS_SHOWN].request, { type: 'command', command: 'showErrors' });
});

test('attentionRows counts the overflow correctly when a group is shown as its fix', () => {
  const groups = Array.from({ length: 5 }, (_, i) => group(`g${i}`));
  const rows = attentionRows(view({ fixes: [fix({ message: 'error g0' })], errorGroups: groups, errorGroupCount: 5 }));
  assert.equal(rows.length, 1 + ERROR_GROUPS_SHOWN + 1);
  assert.equal(rows.at(-1)!.label, '1 more in Analyze');
});

test('an error row shows its count, new marker, and a fix action', () => {
  const [row] = attentionRows(view({ errorGroups: [group('a', { count: 1200, isNew: true })], errorGroupCount: 1 }));
  assert.equal(row.id, 'error:a');
  assert.equal(row.label, 'error a');
  assert.equal(row.description, '1.2k · new');
  assert.deepEqual(row.icon, { id: 'error', color: 'errorForeground' });
  assert.deepEqual(row.request, { type: 'showError', key: 'a' });
  assert.deepEqual(row.actions, { fix: { type: 'investigateError', key: 'a' } });
  const [plain] = attentionRows(view({ errorGroups: [group('b')], errorGroupCount: 1 }));
  assert.equal(plain.description, '5');
});

test('attentionRows lists failing requests with a trace action only when there is a trace', () => {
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
});

test('attentionRows caps failing requests and counts the overflow', () => {
  const list = Array.from({ length: 4 }, (_, i) => request(`GET /${i}`, { status: 500 }));
  const rows = attentionRows(view({ requests: { list, total: 4, failed: 4, slow: 0 } }));
  assert.equal(rows.length, FAILED_REQUESTS_SHOWN + 1);
  assert.equal(rows.at(-1)!.label, '2 more in Analyze');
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
