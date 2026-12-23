import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { fakeVscode } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

type Ended = { execution: unknown; exitCode?: number };
const processEnded = new Set<(event: Ended) => void>();
const taskEnded = new Set<(event: Ended) => void>();
const listen = (listeners: Set<(event: Ended) => void>) => (listener: (event: Ended) => void) => {
  listeners.add(listener);
  return { dispose: () => void listeners.delete(listener) };
};
const started: { name: string; execution: { command: string; args: string[] } }[] = [];
let run: () => Promise<object> = async () => ({});
const errors: string[] = [];
const fake = fakeVscode({
  window: { showErrorMessage: async (message: string) => void errors.push(message) },
  tasks: {
    onDidEndTaskProcess: listen(processEnded),
    onDidEndTask: listen(taskEnded),
    executeTask: (task: (typeof started)[number]) => (started.push(task), run()),
  },
} as never);
Object.assign(fake.vscode, {
  TaskScope: { Workspace: 2 },
  Task: class {
    constructor(
      readonly definition: unknown,
      readonly scope: unknown,
      readonly name: string,
      readonly source: string,
      readonly execution: unknown,
    ) {}
  },
  ProcessExecution: class {
    constructor(
      readonly command: string,
      readonly args: string[],
    ) {}
  },
});
const { runSignIn } = withVscode(fake.vscode, () => require('./sign-in-task') as typeof import('./sign-in-task'));
const settled = () => new Promise((resolve) => setImmediate(resolve));

test('a sign-in command runs in a terminal of its own, its arguments kept apart, and says how it ended', async () => {
  const execution = {};
  run = async () => execution;
  const good = runSignIn('aws', ['sso', 'login', '--profile', 'my work; rm']);
  await settled();
  assert.deepEqual(
    { ...started.at(-1)!.execution },
    { command: 'aws', args: ['sso', 'login', '--profile', 'my work; rm'] },
  );
  for (const listener of processEnded) listener({ execution: {}, exitCode: 1 });
  for (const listener of processEnded) listener({ execution, exitCode: 0 });
  assert.equal(await good, true, 'another task ending is not this one');
  assert.equal(processEnded.size + taskEnded.size, 0, 'nothing listens afterwards');
  const bad = runSignIn('gcloud', []);
  await settled();
  for (const listener of processEnded) listener({ execution, exitCode: 1 });
  assert.equal(await bad, false);
});

test('a command that cannot be started is a sign-in that did not happen', async () => {
  run = async () => {
    throw new Error('ENOENT');
  };
  assert.equal(await runSignIn('gcloud', []), false);
  assert.deepEqual(errors, ['Could not run gcloud. Is it installed?']);
  // VS Code can also end the task without ever having had a process.
  mock.timers.enable({ apis: ['setTimeout'] });
  const execution = {};
  run = async () => execution;
  const result = runSignIn('aws', []);
  await settled();
  for (const listener of taskEnded) listener({ execution });
  mock.timers.tick(1000);
  assert.equal(await result, false);
  mock.timers.reset();
});
