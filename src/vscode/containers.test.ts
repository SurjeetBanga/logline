import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Ingestion } from '../capture/ingestion';
import { ProcessRunner } from '../capture/process-runner';
import { RuntimeState } from '../capture/runtime-state';
import { SessionRegistry } from '../capture/session-registry';
import { LogStore } from '../core/log-store';
import { fakeVscode } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

type Item = { label: string; description?: string; detail?: string };
type Step = (picker: FakePicker) => void;
interface FakePicker {
  title: string;
  placeholder: string;
  items: Item[];
  selectedItems: Item[];
  accept(): void;
  button(): void;
  hide(): void;
}

const warnings: string[] = [];
const executed: string[] = [];
const pickers: FakePicker[] = [];
let steps: Step[] = [];
let warningAnswers: (string | undefined)[] = [];
const fake = fakeVscode({
  window: {
    showWarningMessage: async (message: string) => {
      warnings.push(message);
      return warningAnswers.shift() as any;
    },
    createQuickPick: () => {
      const on: Record<string, () => void> = {};
      const picker: any = {
        items: [],
        selectedItems: [],
        onDidAccept: (run: () => void) => (on.accept = run),
        onDidTriggerButton: (run: () => void) => (on.button = run),
        onDidHide: (run: () => void) => (on.hide = run),
        accept: () => on.accept(),
        button: () => on.button(),
        hide: () => on.hide(),
        // As VS Code does, disposing hides an open picker once.
        dispose: () => {
          if (picker.disposed) return;
          picker.disposed = true;
          on.hide();
        },
        show: () => {
          pickers.push(picker);
          const step = steps.shift() ?? ((shown: FakePicker) => shown.hide());
          queueMicrotask(() => step(picker));
        },
      };
      return picker;
    },
  },
  commands: { executeCommand: async (name: string) => void executed.push(name) },
});
const { followDockerContainers, followKubernetesPods } = withVscode(
  fake.vscode,
  () => require('./containers') as typeof import('./containers'),
);

function reset(): void {
  warnings.length = executed.length = pickers.length = 0;
  steps = [];
  warningAnswers = [];
  fake.prompts.clear();
  fake.workspace.trusted = true;
}

// A stand-in for docker and kubectl: it prints what `answers.json` gives the first key its arguments contain.
const FAKE = `
const { appendFileSync, readFileSync } = require('node:fs');
const dir = __dirname;
const [tool, ...args] = process.argv.slice(2);
appendFileSync(dir + '/calls.jsonl', JSON.stringify([tool, ...args]) + '\\n');
const answers = JSON.parse(readFileSync(dir + '/answers.json', 'utf8'));
const line = [tool, ...args].join(' ');
const key = Object.keys(answers).find((candidate) => line.includes(candidate));
const answer = answers[key] ?? { code: 9, stderr: 'no answer for ' + line };
if (answer.hang) setTimeout(() => {}, 60000);
else {
  process.stdout.write(answer.stdout ?? '');
  process.stderr.write(answer.stderr ?? '');
  process.exitCode = answer.code ?? 0;
}
`;

const skip = process.platform === 'win32' ? 'the stand-in program is a shell script' : false;

function setup(answers: Record<string, unknown>) {
  reset();
  const dir = mkdtempSync(join(tmpdir(), 'logline-tools-'));
  writeFileSync(join(dir, 'fake.js'), FAKE);
  writeFileSync(join(dir, 'answers.json'), JSON.stringify(answers));
  for (const tool of ['docker', 'kubectl']) {
    writeFileSync(join(dir, tool), `#!/bin/sh\nexec '${process.execPath}' "\${0%/*}/fake.js" ${tool} "$@"\n`);
    chmodSync(join(dir, tool), 0o755);
  }
  const store = new LogStore(1000);
  const registry = new SessionRegistry();
  const runner = new ProcessRunner(
    { get: (_key, fallback) => fallback },
    registry,
    new Ingestion(store, () => {}),
    new RuntimeState(() => {}),
  );
  const host = { platform: process.platform, env: { PATH: dir }, timeoutMs: 5000 };
  return {
    controller: { runner, registry },
    store,
    host,
    calls: () =>
      readFileSync(join(dir, 'calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as string[]),
    /** Wait for every followed run to end, then clean up. */
    async finish() {
      while (runner.sessions.size) await new Promise((resolve) => setTimeout(resolve, 20));
      await runner.dispose();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function until(check: () => boolean): Promise<void> {
  for (const end = Date.now() + 5000; !check() && Date.now() < end;)
    await new Promise((resolve) => setTimeout(resolve, 20));
}

const ID = 'c'.repeat(64);
const PS = JSON.stringify({ ID, Image: 'shop/api:1', Names: 'api', Status: 'Up 1 hour' }) + '\n';

test('picked containers are followed, with both streams, their own times, and joined traces', { skip }, async () => {
  const tools = setup({
    'docker ps': { stdout: PS },
    'docker logs': {
      stdout: '2026-12-21T10:00:00.000000001Z {"level":"info","msg":"ready"}\n',
      stderr: '2026-12-21T10:00:01.000000000Z Error: boom\n2026-12-21T10:00:01.000000001Z     at run (/app/a.js:1:2)\n',
    },
  });
  fake.prompts.pick = (items: Item[]) => items;
  await followDockerContainers(tools.controller, tools.host);
  await until(() => tools.store.all().length === 2);
  assert.deepEqual(tools.calls()[0], ['docker', 'ps', '--no-trunc', '--format', '{{json .}}']);
  assert.deepEqual(tools.calls()[1], ['docker', 'logs', '--follow', '--timestamps', '--tail', '200', ID]);
  assert.deepEqual(fake.prompts.picks[0].options, {
    title: 'Follow Docker containers',
    placeHolder: 'Each one picked is a source of its own',
    canPickMany: true,
    matchOnDescription: true,
  });
  const events = tools.store.all().sort((a, b) => a.timestampMs! - b.timestampMs!);
  assert.deepEqual(
    events.map((event) => [event.serverId, event.server, event.stream, event.timestampMs]),
    [
      ['docker:api', 'api', 'stdout', Date.parse('2026-12-21T10:00:00.000Z')],
      ['docker:api', 'api', 'stderr', Date.parse('2026-12-21T10:00:01.000Z')],
    ],
  );
  assert.equal(events[0].message, 'ready');
  assert.match(events[1].raw ?? events[1].message!, /boom\n\s+at run/);
  assert.deepEqual(executed, ['logline.showLogs']);
  assert.deepEqual(warnings, []);
  await tools.finish();
});

test('Docker says what is wrong before anything is picked', { skip }, async () => {
  for (const [answer, expected] of [
    [
      { code: 1, stderr: 'Cannot connect to the Docker daemon at unix:///x. Is the docker daemon running?' },
      /Start Docker/,
    ],
    [{ stdout: '' }, /No Docker containers are running/],
    [{ hang: true }, /did not answer in time/],
  ] as const) {
    const tools = setup({ 'docker ps': answer });
    await followDockerContainers(tools.controller, { ...tools.host, timeoutMs: 'hang' in answer ? 200 : 5000 });
    await tools.finish();
    assert.match(warnings.at(-1)!, expected);
    assert.equal(fake.prompts.picks.length, 0);
    assert.deepEqual(executed, []);
  }
});

test('a missing tool, an untrusted workspace, and too many picks start nothing', { skip }, async () => {
  const tools = setup({ 'docker ps': { stdout: PS } });
  const empty = { ...tools.host, env: { PATH: '/nowhere' } };
  await followDockerContainers(tools.controller, empty);
  await followKubernetesPods(tools.controller, empty);
  assert.match(warnings[0], /no docker on your PATH/);
  assert.match(warnings[1], /no kubectl on your PATH/);
  fake.workspace.trusted = false;
  await followDockerContainers(tools.controller, tools.host);
  await followKubernetesPods(tools.controller, tools.host);
  assert.equal(warnings.at(-2), 'Trust this workspace before following a Docker container.');
  assert.equal(warnings.at(-1), 'Trust this workspace before following Kubernetes pods.');
  fake.workspace.trusted = true;
  fake.prompts.pick = () => undefined;
  await followDockerContainers(tools.controller, tools.host);
  fake.prompts.pick = (items: Item[]) => Array.from({ length: 21 }, () => items[0]);
  await followDockerContainers(tools.controller, tools.host);
  assert.match(warnings.at(-1)!, /at most 20/);
  assert.equal(tools.controller.registry.records.size, 0);
  await tools.finish();
});

test('a run that fails without printing anything says why', { skip }, async () => {
  const tools = setup({ 'docker ps': { stdout: PS }, 'docker logs': { code: 1 } });
  fake.prompts.pick = (items: Item[]) => items;
  await followDockerContainers(tools.controller, tools.host);
  await tools.finish();
  assert.match(warnings.at(-1)!, /could not follow api: docker exited with code 1/);
});

const pod = (name: string) => ({
  metadata: { name, labels: { app: 'api' } },
  spec: { containers: [{ name: 'api' }] },
  status: { phase: 'Running', containerStatuses: [{ ready: true, restartCount: 2 }] },
});
const PODS = JSON.stringify({ items: [pod('api-1'), pod('api-2')] });
const KUBE = {
  'config current-context': { stdout: 'kind-dev\n' },
  'config view': { stdout: '' },
  'get namespaces': { stdout: JSON.stringify({ items: [{ metadata: { name: 'shop' } }] }) },
  'get pods --namespace=default': { stdout: JSON.stringify({ items: [] }) },
  'get pods --namespace=shop': { stdout: PODS },
  'logs --context': {
    stdout:
      '[pod/api-1/api] 2026-12-21T10:00:00Z {"level":"error","msg":"one"}\n[pod/api-2/api] 2026-12-21T10:00:01Z two\n',
  },
};

test('an empty namespace can be changed, and a shared label follows its pods as one source', { skip }, async () => {
  const tools = setup(KUBE);
  steps = [
    (picker) => picker.button(),
    (picker) => {
      picker.selectedItems = picker.items.filter((item) => item.label === 'app=api');
      picker.accept();
    },
  ];
  fake.prompts.pick = (items: string[]) => items[0];
  await followKubernetesPods(tools.controller, tools.host);
  await until(() => tools.store.all().length === 2);
  assert.equal(pickers[0].title, 'Follow pods · kind-dev · default');
  assert.match(pickers[0].placeholder, /No pods in default/);
  assert.equal(pickers[1].title, 'Follow pods · kind-dev · shop');
  assert.deepEqual(
    pickers[1].items.map((item) => [item.label, item.description]),
    [
      ['Labels shared by several pods', undefined],
      ['app=api', '2 pods'],
      ['Pods', undefined],
      ['api-1', 'Running · 1/1 ready · 2 restarts'],
      ['api-2', 'Running · 1/1 ready · 2 restarts'],
    ],
  );
  assert.ok(tools.calls().at(-1)!.includes('--selector=app=api'));
  const events = tools.store.all();
  assert.deepEqual(
    events.map((event) => [event.server, event.fields?.pod, event.level, event.timestampMs]),
    [
      ['app=api (shop)', 'api-1', 'error', Date.parse('2026-12-21T10:00:00Z')],
      ['app=api (shop)', 'api-2', 'info', Date.parse('2026-12-21T10:00:01Z')],
    ],
  );
  assert.deepEqual(executed, ['logline.showLogs']);
  await tools.finish();
});

test('closing the picker or the namespace list follows nothing', { skip }, async () => {
  const tools = setup({ ...KUBE, 'config view': { stdout: 'shop' } });
  steps = [(picker) => picker.button(), (picker) => picker.hide()];
  await followKubernetesPods(tools.controller, tools.host);
  assert.equal(pickers.length, 2);
  steps = [(picker) => picker.accept()];
  await followKubernetesPods(tools.controller, tools.host);
  assert.equal(tools.controller.registry.records.size, 0);
  await tools.finish();
});

test('a cluster problem says what to do, and a forbidden namespace can be typed over', { skip }, async () => {
  let tools = setup({ 'config current-context': { code: 1, stderr: 'error: current-context is not set' } });
  await followKubernetesPods(tools.controller, tools.host);
  assert.match(warnings.at(-1)!, /use-context/);
  await tools.finish();

  tools = setup({ 'config current-context': { stdout: '' } });
  await followKubernetesPods(tools.controller, tools.host);
  assert.match(warnings.at(-1)!, /use-context/);
  await tools.finish();

  tools = setup({
    ...KUBE,
    'get namespaces': { code: 1, stderr: 'Error from server (Forbidden)' },
    'get pods --namespace=default': { code: 1, stderr: 'Error from server (Forbidden): pods is forbidden' },
  });
  warningAnswers = ['Change Namespace'];
  fake.prompts.input = (options) => {
    assert.ok(options?.validateInput?.('--all'));
    assert.equal(options?.validateInput?.('shop'), undefined);
    return ' shop ';
  };
  await followKubernetesPods(tools.controller, tools.host);
  assert.match(warnings.at(-1)!, /pods\/log/);
  assert.equal(pickers.at(-1)!.title, 'Follow pods · kind-dev · shop');
  // Without another namespace, it ends.
  warningAnswers = ['Change Namespace'];
  fake.prompts.input = () => undefined;
  await followKubernetesPods(tools.controller, tools.host);
  await followKubernetesPods(tools.controller, tools.host);
  assert.equal(tools.controller.registry.records.size, 0);
  await tools.finish();
});
