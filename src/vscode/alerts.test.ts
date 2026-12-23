import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Ingestion } from '../capture/ingestion';
import { SessionRegistry } from '../capture/session-registry';
import { LogStore } from '../core/log-store';
import type { ParserProblem } from '../core/text-parsers';
import type { SourceKind } from '../core/types';
import { fakeVscode } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

const said: string[] = [];
const fake = fakeVscode({
  window: { setStatusBarMessage: (text: string) => (said.push(text), { dispose() {} }) },
});
const { Alerts } = withVscode(fake.vscode, () => require('./alerts') as typeof import('./alerts'));
const { Configuration } = withVscode(fake.vscode, () => require('./configuration') as typeof import('./configuration'));

const API = { name: 'api errors', kind: 'errorRate', threshold: 5, windowSeconds: 60, source: 'api' };

function setup(t: { after(fn: () => void): void }, alerts?: unknown) {
  fake.settings.clear();
  fake.messages.clear();
  fake.prompts.clear();
  said.length = 0;
  fake.workspace.folders = ['/work'];
  if (alerts) fake.settings.set('logline.alerts', alerts, 'workspace');
  const store = new LogStore();
  const ingestion = new Ingestion(store, () => {});
  const registry = new SessionRegistry();
  const config = new Configuration();
  const shown: unknown[][] = [];
  const reported: ParserProblem[][] = [];
  let now = Date.parse('2026-12-21T10:00:00Z');
  let notified = 0;
  const run = (name: string, sourceKind: SourceKind = 'process') =>
    registry.records.set(`run-${name}`, {
      id: `run-${name}`,
      serverId: `id-${name}`,
      server: name,
      status: 'running',
      startedAt: now,
      events: 0,
      sourceKind,
    });
  run('api');
  const window = new Alerts(
    {
      store,
      registry,
      config,
      ingestion,
      notifications: { notify: () => notified++ },
      showSource: async (...args) => void shown.push(['source', ...args]),
      showQuery: async (...args) => void shown.push(['query', ...args]),
    },
    () => now,
    (problems) => reported.push([...problems]),
  );
  t.after(() => window.dispose());
  // As the controller does when the setting changes.
  const changes = fake.settings.changed.event(() => {
    config.refresh();
    window.apply();
  });
  t.after(() => changes.dispose());
  const log = (status: number, server = 'api', stream = 'stdout') =>
    ingestion.accept(JSON.stringify({ level: 'info', message: 'served', status, time: now }), stream, {
      serverId: `id-${server}`,
      server,
      sessionId: `run-${server}`,
    });
  const pass = (seconds: number) => {
    for (let index = 0; index < seconds; index += 2) {
      now += 2000;
      window.refresh();
    }
  };
  return { window, registry, run, log, pass, shown, reported, notified: () => notified };
}
const times = (count: number, act: () => void) => Array.from({ length: count }, act);

test('an alert fires from the logs that arrive, opens them, and goes away when things recover', async (t) => {
  const h = setup(t, [API]);
  times(30, () => h.log(500, 'web'));
  h.window.refresh();
  assert.deepEqual(h.window.views(), []);
  times(20, () => h.log(500));
  h.window.refresh();
  assert.deepEqual(h.window.views(), [
    {
      name: 'api errors',
      text: '100% failing',
      detail: '20 of 20 requests in the last 1m failed: 100%, over 5%.',
    },
  ]);
  assert.equal(h.notified(), 1);
  h.window.refresh();
  assert.equal(h.notified(), 1, 'the views hear once that it fires');
  await h.window.show('api errors');
  assert.deepEqual(h.shown, [
    [
      'source',
      'id-api',
      undefined,
      'timestamp:[2026-12-21T10:00:00.000Z TO 2026-12-21T10:00:00.000Z]',
      'Alert: api errors',
    ],
  ]);
  h.pass(70);
  assert.deepEqual(h.window.views(), []);
  assert.equal(h.notified(), 2);
  await h.window.show('api errors');
  assert.equal(h.shown.length, 1, 'an alert that ended opens nothing');
  assert.deepEqual(fake.messages.said, [], 'and nothing is announced');
});

test('an alert over several sources opens a search', async (t) => {
  const h = setup(t, [{ ...API, source: undefined }]);
  times(10, () => (h.log(500), h.log(500, 'web')));
  h.window.refresh();
  await h.window.show('api errors');
  assert.equal(h.shown[0][0], 'query');
  assert.equal(h.shown[0][3], 'Alert: api errors');
});

test('logs from before an alert, and imported or fetched ones, are not counted', (t) => {
  const h = setup(t);
  times(40, () => h.log(500));
  h.window.refresh();
  fake.settings.set('logline.alerts', [API], 'workspace');
  fake.settings.fire('logline.alerts');
  h.window.refresh();
  assert.deepEqual(h.window.views(), []);
  times(40, () => h.log(500, 'api', 'import'));
  times(40, () => h.log(500, 'api', 'remote'));
  h.window.refresh();
  assert.deepEqual(h.window.views(), []);
});

test('a silent run fires, and one that stopped, or logs that were cleared, end it', (t) => {
  const h = setup(t, [{ name: 'quiet', kind: 'silence', windowSeconds: 60, source: 'api' }]);
  h.log(200);
  h.pass(62);
  assert.equal(h.window.views()[0].text, 'silent for 1m');
  h.window.clear();
  assert.deepEqual(h.window.views(), []);
  h.pass(120);
  assert.deepEqual(h.window.views(), [], 'cleared, it waits for a first log again');
  h.log(200);
  h.pass(62);
  assert.equal(h.window.views().length, 1);
  h.registry.records.get('run-api')!.status = 'stopping';
  h.pass(2);
  assert.deepEqual(h.window.views(), []);
});

test('an alert that cannot be used is reported once, until what is wrong changes', (t) => {
  const broken = { name: 'broken', kind: 'p95', threshold: -1 };
  const h = setup(t, [API, broken]);
  assert.deepEqual(
    h.reported.map((problems) => problems.map(({ name }) => name)),
    [['broken']],
  );
  const set = (value: unknown) => {
    fake.settings.set('logline.alerts', value, 'workspace');
    fake.settings.fire('logline.alerts');
  };
  set([{ ...API, threshold: 10 }, broken]);
  assert.equal(h.reported.length, 1);
  set([API]);
  set([API, broken]);
  assert.equal(h.reported.length, 2, 'fixed and broken again, it is news');
});

test('by default a problem is a warning that opens the setting', async () => {
  fake.settings.clear();
  fake.settings.set('logline.alerts', [{ name: 'a', kind: 'x' }], 'workspace');
  fake.messages.clear();
  fake.commands.clear();
  fake.messages.answer = 'Open Settings';
  const store = new LogStore();
  const window = new Alerts({
    store,
    registry: new SessionRegistry(),
    config: new Configuration(),
    ingestion: { sequence: 0 },
    notifications: { notify() {} },
    showSource: async () => {},
    showQuery: async () => {},
  });
  window.dispose();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(fake.messages.warnings, [
    'Logline cannot use the alert "a". The kind must be errorRate, p95, or silence.',
  ]);
  assert.deepEqual(fake.commands.calls, [['workbench.action.openSettings', 'logline.alerts']]);
  fake.messages.clear();
});

/** Answer each input box in turn, by what it asks; what is not named keeps the value it offers. */
function answer(picks: string[], inputs: Record<string, string> = {}) {
  const left = [...picks];
  fake.prompts.pick = (items: { label: string }[]) => {
    const wanted = left.shift();
    return items.find((item) => item.label.includes(wanted!));
  };
  fake.prompts.input = (options) => {
    const typed = Object.entries(inputs).find(([prompt]) => options!.prompt!.includes(prompt))?.[1] ?? options!.value!;
    assert.equal(options!.validateInput!(typed) ?? undefined, undefined, `${options!.prompt}: ${typed}`);
    return typed;
  };
}

test('Add Alert asks one box at a time, offers the running sources first, and saves to the workspace', async (t) => {
  const h = setup(t);
  h.registry.records.get('run-api')!.status = 'exited';
  h.run('worker');
  h.run('prod', 'remote');
  h.run('old.log', 'import');
  h.run('Codex', 'agent');
  fake.settings.set('logline.alerts', [{ name: 'mine', kind: 'silence' }], 'global');
  answer(['Error rate', 'api'], { percentage: '10 %', 'over the last': '5m', search: 'path:/orders' });
  await h.window.add();
  assert.deepEqual(fake.prompts.labels, ['worker', 'api', 'Every source', 'Another source…']);
  const added = {
    name: 'api errors over 10%',
    kind: 'errorRate',
    threshold: 10,
    windowSeconds: 300,
    source: 'api',
    search: 'path:/orders',
  };
  assert.deepEqual(fake.settings.updates, [
    {
      section: 'logline',
      key: 'alerts',
      value: [{ name: 'mine', kind: 'silence' }, added],
      scope: 'workspace',
    },
  ]);
  assert.deepEqual(said, [
    '$(check) Added the alert "api errors over 10%" in your workspace settings, with a copy of the alerts in your user settings',
  ]);
  assert.deepEqual(fake.messages.said, []);
  // The same again gets a name of its own.
  answer(['Error rate', 'api'], { percentage: '10' });
  await h.window.add();
  assert.equal((fake.settings.get('logline.alerts') as { name: string }[]).at(-1)!.name, 'api errors over 10% (2)');
});

test('a silence asks for no threshold, a source can be typed, and without a folder it goes to the user’s settings', async (t) => {
  const h = setup(t);
  h.run('OTel · shop', 'otel');
  fake.workspace.folders = undefined;
  answer(['Silence', 'Another source'], { 'name, with': 'work*', 'without a log': '90s' });
  await h.window.add();
  assert.deepEqual(fake.prompts.labels, ['api', 'Every source', 'Another source…'], 'none whose end is never known');
  const typed = fake.prompts.inputs.find((options) => options!.prompt!.includes('name, with'));
  assert.equal(typed!.validateInput!(' '), 'Enter a name.', 'an empty one would be every source');
  assert.deepEqual(fake.settings.updates.at(-1), {
    section: 'logline',
    key: 'alerts',
    value: [{ name: 'work* silent for 1m 30s', kind: 'silence', windowSeconds: 90, source: 'work*' }],
    scope: 'global',
  });
  answer(['Slow', 'Every source']);
  await h.window.add();
  assert.deepEqual((fake.settings.get('logline.alerts') as unknown[]).at(-1), {
    name: 'p95 over 1000 ms',
    kind: 'p95',
    threshold: 1000,
    windowSeconds: 120,
  });
});

test('closing any box saves nothing, and what cannot be used is refused as it is typed', async (t) => {
  const h = setup(t, [API]);
  const steps = 5;
  for (let closed = 0; closed <= steps; closed++) {
    let step = 0;
    fake.prompts.pick = (items) => (step++ === closed ? undefined : items[0]);
    fake.prompts.input = (options) => (step++ === closed ? undefined : options!.value);
    await h.window.add();
  }
  assert.deepEqual(fake.settings.updates, []);
  const refused: Record<string, string> = {};
  fake.prompts.pick = (items) => items[0];
  fake.prompts.input = (options) => {
    const typed = { percentage: 'lots', last: '5', search: 'last:5m', Name: ' API errors'.toLowerCase().trim() };
    for (const [prompt, value] of Object.entries(typed))
      if (options!.prompt!.includes(prompt)) refused[prompt] = options!.validateInput!(value) as string;
    if (options!.prompt === 'Name') {
      assert.equal(options!.validateInput!('  '), 'Enter a name.');
      assert.match(options!.validateInput!('x'.repeat(81)) as string, /at most 80/);
    }
    return options!.prompt === 'Name' ? undefined : options!.value;
  };
  await h.window.add();
  assert.match(refused.percentage, /percentage from 0 to 99/);
  assert.match(refused.last, /10 to 3600/);
  assert.match(refused.search, /time range of its own/);
  fake.prompts.input = (options) => {
    if (options!.prompt === 'Name') assert.equal(options!.validateInput!('api errors'), 'Another alert has this name.');
    return options!.prompt === 'Name' ? undefined : options!.value;
  };
  await h.window.add();
  assert.deepEqual(fake.settings.updates, []);
});

test('an alert on every source keeps to that when only its limit is changed', async (t) => {
  const everywhere = { name: 'slow', kind: 'p95', threshold: 1000, windowSeconds: 60 };
  const h = setup(t, [everywhere]);
  fake.prompts.pick = (items) => items[0];
  fake.prompts.input = (options) => (options!.prompt!.includes('p95') ? '800' : options!.value);
  await h.window.edit('slow');
  assert.deepEqual(fake.prompts.labels, ['Every source', 'api', 'Another source…']);
  assert.deepEqual(fake.settings.get('logline.alerts'), [{ ...everywhere, threshold: 800 }]);
});

test('an alert is changed where it is, starting from what it was, and removed once confirmed', async (t) => {
  const h = setup(t);
  const others = [{ name: 'wip' }, 'kept'];
  fake.settings.set('logline.alerts', [others[0], { ...API, search: 'x' }, others[1]], 'global');
  fake.settings.fire('logline.alerts');
  answer([''], { percentage: '20', Name: 'renamed' });
  const offered: string[][] = [];
  const pick = fake.prompts.pick;
  fake.prompts.pick = (items, options) => {
    offered.push(items.map((item) => item.label));
    return pick(items, options) ?? items[0];
  };
  await h.window.edit('api errors');
  assert.deepEqual(offered, [
    ['$(error) Error rate', '$(watch) Slow requests', '$(mute) Silence'],
    ['api', 'Every source', 'Another source…'],
  ]);
  const changed = { ...API, threshold: 20, name: 'renamed', search: 'x' };
  assert.deepEqual(fake.settings.updates.at(-1), {
    section: 'logline',
    key: 'alerts',
    value: [others[0], changed, others[1]],
    scope: 'global',
  });
  await h.window.edit('missing');
  await h.window.remove('missing');
  await h.window.remove('renamed');
  assert.equal(fake.settings.updates.length, 1, 'not without a yes');
  assert.equal(fake.messages.shown.at(-1)?.modal, true);
  fake.messages.answer = 'Remove';
  fake.settings.writeError = new Error('read-only');
  await h.window.remove('renamed');
  assert.deepEqual(fake.messages.errors, ['Logline could not save the alert: read-only']);
  fake.settings.writeError = undefined;
  await h.window.remove('renamed');
  assert.deepEqual(fake.settings.get('logline.alerts'), others);
  assert.match(said.at(-1)!, /^\$\(check\) Removed the alert "renamed"/);
});
