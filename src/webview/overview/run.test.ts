import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OverviewRun, OverviewRunnable } from '../../protocol/overview';
import { NOW, setup, view } from '../../test/overview-harness';
import { durationText, runDetail, runSignature, RUNNABLES_SHOWN, urlText } from './run';

const run = (extra: Partial<OverviewRun> = {}): OverviewRun => ({
  id: 'a',
  label: 'npm run dev',
  state: 'running',
  startedAt: NOW - 90_000,
  errors: 0,
  ...extra,
});

const runnable = (name: string, extra: Partial<OverviewRunnable> = {}): OverviewRunnable => ({
  id: `run:npm:app:${name}`,
  name,
  origin: 'npm',
  file: 'package.json',
  command: `npm run ${name}`,
  ...extra,
});

test('durationText counts seconds, minutes, and hours', () => {
  assert.equal(durationText(-5), '0s');
  assert.equal(durationText(12_000), '12s');
  assert.equal(durationText(59_400), '59s');
  assert.equal(durationText(4 * 60_000 + 30_000), '4m');
  assert.equal(durationText(2 * 3600_000 + 5000), '2h');
});

test('runDetail says how a run is going or how it ended', () => {
  assert.equal(runDetail(run(), NOW), 'running · 1m');
  assert.equal(runDetail(run({ state: 'stopping' }), NOW), 'stopping…');
  assert.equal(runDetail(run({ state: 'exited', exitCode: 0, endedAt: NOW - 3 * 60_000 }), NOW), 'exited 0 · 3m ago');
  assert.equal(runDetail(run({ state: 'exited', exitCode: 2, endedAt: NOW - 3600_000 }), NOW), 'exited 2 · 1h ago');
  assert.equal(runDetail(run({ state: 'failed', endedAt: NOW - 5000 }), NOW), 'failed · just now');
  assert.equal(runDetail(run({ state: 'exited', endedAt: NOW - 5000 }), NOW), 'ended · just now');
  assert.equal(runDetail(run({ state: 'exited', startedAt: NOW - 2 * 86_400_000 }), NOW), 'ended · 2d ago');
});

test('runSignature changes when the clock changes what a run says', () => {
  const section = { runs: [run(), run({ id: 'b', state: 'stopping' })], runnables: [] };
  assert.equal(runSignature(section, NOW), 'running · 1m|stopping…');
  assert.notEqual(runSignature(section, NOW), runSignature(section, NOW + 60_000));
  assert.equal(runSignature({ runs: [], runnables: [] }, NOW), '');
});

test('urlText shows the host and port', () => {
  assert.equal(urlText('http://localhost:5173/'), 'localhost:5173');
  assert.equal(urlText('https://127.0.0.1:8080/app'), '127.0.0.1:8080/app');
});

test('the Run section lists each run, and its buttons post their requests', () => {
  const { overview, posted, key, click, texts, keys } = setup();
  overview.render(
    view({
      run: {
        runs: [
          run({ url: 'http://localhost:5173/', canStop: true, canRerun: true, errors: 1 }),
          run({
            id: 'b',
            label: 'build',
            state: 'exited',
            exitCode: 1,
            endedAt: NOW - 120_000,
            errors: 12,
            canRerun: true,
          }),
        ],
        runnables: [runnable('dev')],
      },
    }),
  );
  const shown = texts();
  for (const expected of ['Run', 'npm run dev', 'build', 'localhost:5173', 'running · 1m', '1 error', '12 errors'])
    assert.ok(shown.includes(expected), expected);
  assert.ok(shown.includes('exited 1 · 2m ago'));
  click('run:a');
  click('url:a');
  click('rerun:a');
  click('stop:a');
  click('rerun:b');
  click('pick-runnable');
  assert.deepEqual(posted, [
    { type: 'showSource', id: 'a' },
    { type: 'openUrl', id: 'a' },
    { type: 'rerun', id: 'a' },
    { type: 'stopSource', id: 'a' },
    { type: 'rerun', id: 'b' },
    { type: 'command', command: 'pickRunnable' },
  ]);
  assert.equal(key('rerun:a').title, 'Restart npm run dev');
  assert.equal(key('rerun:b').title, 'Rerun build');
  assert.equal(key('stop:a').title, 'Stop npm run dev');
  assert.ok(!keys().includes('stop:b'), 'an ended run has no Stop');
  assert.ok(!keys().includes('url:b'));
});

test('a run without the abilities has no Rerun or address buttons', () => {
  const { overview, keys } = setup();
  overview.render(view({ run: { runs: [run()], runnables: [] } }));
  assert.ok(keys().includes('run:a'));
  assert.deepEqual(
    keys().filter((name) => /^(rerun|url|pick-runnable)/.test(name)),
    [],
  );
});

test('with no runs, the Run section lists runnables by file and a click runs one', () => {
  const { overview, posted, click, texts } = setup();
  overview.render(
    view({
      run: {
        runs: [],
        runnables: [
          runnable('dev', { detail: 'vite --port 5173' }),
          runnable('Api', { id: 'debug:Api', origin: 'launch', file: 'launch.json', command: undefined }),
        ],
      },
    }),
  );
  const shown = texts();
  assert.ok(shown.includes('package.json') && shown.includes('launch.json'));
  // A script shows what it runs, as package.json says, rather than the command that starts it.
  assert.ok(shown.includes('vite --port 5173'));
  click('runnable:run:npm:app:dev');
  click('runnable:debug:Api');
  assert.deepEqual(posted, [
    { type: 'runRunnable', id: 'run:npm:app:dev' },
    { type: 'runRunnable', id: 'debug:Api' },
  ]);
});

test('more runnables than are shown add Show all', () => {
  const { overview, posted, click, keys, texts } = setup();
  const names = Array.from({ length: RUNNABLES_SHOWN + 3 }, (_, index) => `s${index}`);
  overview.render(view({ run: { runs: [], runnables: names.map((name) => runnable(name)) } }));
  assert.equal(keys().filter((name) => name.startsWith('runnable:')).length, RUNNABLES_SHOWN);
  assert.ok(texts().includes(`Show all ${names.length}…`));
  click('runnables-all');
  assert.deepEqual(posted, [{ type: 'command', command: 'pickRunnable' }]);
  const exact = setup();
  exact.overview.render(
    view({ run: { runs: [], runnables: names.slice(0, RUNNABLES_SHOWN).map((name) => runnable(name)) } }),
  );
  assert.ok(!exact.keys().includes('runnables-all'));
});

test('the Run section is absent with no runs and no runnables', () => {
  const { overview, texts, keys } = setup();
  overview.render(view());
  assert.ok(!keys().includes('pick-runnable'));
  assert.ok(!texts().includes('Run'));
});

test('a new window with runnables offers to run the preferred one, or to debug a launch configuration', () => {
  const { overview, posted, click, texts } = setup();
  const empty = { logs: 0, errors: 0, errorGroups: [], errorGroupCount: 0, local: [], connections: [] };
  overview.render(
    view({
      ...empty,
      run: { runs: [], runnables: [runnable('build'), runnable('dev')], preferred: 'run:npm:app:dev' },
    }),
  );
  assert.ok(texts().includes('Run npm run dev'));
  assert.ok(!texts().includes('Nothing captured yet'));
  click('first:run');
  assert.deepEqual(posted, [{ type: 'runRunnable', id: 'run:npm:app:dev' }]);

  const debug = setup();
  const api = runnable('Api', { id: 'debug:Api', origin: 'launch', command: undefined });
  debug.overview.render(view({ ...empty, run: { runs: [], runnables: [api], preferred: 'debug:Api' } }));
  assert.ok(debug.texts().includes('Debug Api'));

  const fallback = setup();
  fallback.overview.render(view({ ...empty, run: { runs: [], runnables: [runnable('build')] } }));
  assert.ok(fallback.texts().includes('Run npm run build'));
});

test('a new window with nothing to run shows the usual first run', () => {
  const { overview, texts } = setup();
  overview.render(
    view({
      logs: 0,
      errors: 0,
      errorGroups: [],
      errorGroupCount: 0,
      local: [],
      connections: [],
      run: { runs: [], runnables: [] },
    }),
  );
  assert.ok(texts().includes('Nothing captured yet'));
});
