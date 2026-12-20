import assert from 'node:assert/strict';
import test from 'node:test';
import { fakeVscode } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

const warnings: string[] = [];
const executed: string[] = [];
const fake = fakeVscode({
  window: { showWarningMessage: async (message: string) => void warnings.push(message) },
  commands: { executeCommand: async (name: string) => void executed.push(name) },
});
const { followSystemLog } = withVscode(fake.vscode, () => require('./system-log') as typeof import('./system-log'));

type Run = { args: unknown[]; onExit: (code: number) => void };
function controller(record?: Record<string, unknown>) {
  const runs: Run[] = [];
  return {
    runs,
    object: {
      runner: {
        run: (...args: unknown[]) => {
          runs.push({ args, onExit: args[6] as (code: number) => void });
          return 'run1';
        },
      },
      registry: { records: new Map(record ? [['run1', record]] : []) },
    } as any,
  };
}

function reset(): void {
  warnings.length = 0;
  executed.length = 0;
  fake.prompts.clear();
}

test('a picked log runs without a shell or a workspace folder, and its lines are rewritten', async () => {
  reset();
  const { object, runs } = controller();
  fake.prompts.pick = (items: { id: string }[]) => items.find((item) => item.id === 'warnings');
  await followSystemLog(object, 'linux');
  assert.equal(fake.prompts.picks.at(-1)?.options?.title, 'Follow the systemd journal');
  const [command, cwd, server, , , args] = runs[0].args as [string, unknown, any, unknown, unknown, string[]];
  assert.equal(command, 'journalctl');
  assert.equal(cwd, undefined);
  assert.equal(server.id, 'system:journald:warnings');
  assert.equal(server.label, 'Journal · Warnings and errors');
  assert.equal(args.at(-1), '--priority=warning');
  assert.equal(
    server.transformLine('{"MESSAGE":"x","PRIORITY":"3"}'),
    JSON.stringify({ level: 'error', message: 'x', kind: 'system' }),
  );
  assert.deepEqual(executed, ['logline.showLogs']);
});

test('a log that needs a name asks for it, and closing either prompt starts nothing', async () => {
  reset();
  const { object, runs } = controller();
  fake.prompts.pick = (items: { id: string }[]) => items.find((item) => item.id === 'process');
  fake.prompts.input = () => ' Safari ';
  await followSystemLog(object, 'darwin');
  assert.equal(runs[0].args[0], '/usr/bin/log');
  assert.equal((runs[0].args[2] as { label: string }).label, 'macOS log · Safari');
  fake.prompts.input = () => '';
  await followSystemLog(object, 'darwin');
  fake.prompts.pick = () => undefined;
  await followSystemLog(object, 'darwin');
  assert.equal(runs.length, 1);
});

test('Windows PowerShell is started from the Windows folder', async () => {
  reset();
  const { object, runs } = controller();
  fake.prompts.pick = (items: { id: string }[]) => items.find((item) => item.id === 'System');
  await followSystemLog(object, 'win32', 'C:\\WINDOWS');
  assert.equal(runs[0].args[0], 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
});

test('a log that failed before printing anything says why; one stopped or with output does not', async () => {
  reset();
  const record: Record<string, unknown> = { status: 'failed', events: 0, error: 'spawn journalctl ENOENT' };
  const { object, runs } = controller(record);
  fake.prompts.pick = (items: { id: string }[]) => items[0];
  await followSystemLog(object, 'linux');
  runs[0].onExit(-2);
  assert.deepEqual(warnings, ['Logline could not follow the systemd journal: spawn journalctl ENOENT.']);
  delete record.error;
  runs[0].onExit(1);
  assert.equal(warnings.at(-1), 'Logline could not follow the systemd journal: journalctl exited with code 1.');
  warnings.length = 0;
  record.events = 3;
  runs[0].onExit(1);
  record.events = 0;
  record.status = 'exited';
  runs[0].onExit(1);
  assert.deepEqual(warnings, []);
});

test('another platform is told system logs are not read there', async () => {
  reset();
  const { object, runs } = controller();
  await followSystemLog(object, 'aix');
  assert.equal(runs.length, 0);
  assert.deepEqual(warnings, ['Logline can follow system logs on Windows, macOS, and Linux only.']);
});
