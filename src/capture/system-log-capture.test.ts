import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { LogStore } from '../core/log-store';
import { normalizeSystemLine, systemLogCommand, systemLogKind } from '../core/system-logs';
import { Ingestion } from './ingestion';
import { ProcessRunner } from './process-runner';
import { RuntimeState } from './runtime-state';
import { SessionRegistry } from './session-registry';

function setup() {
  const store = new LogStore(1000);
  const runner = new ProcessRunner(
    { get: (_key, fallback) => fallback },
    new SessionRegistry(),
    new Ingestion(store, () => {}),
    new RuntimeState(() => {}),
  );
  return { store, runner };
}

async function until(check: () => boolean, ms: number): Promise<void> {
  for (const end = Date.now() + ms; !check() && Date.now() < end;)
    await new Promise((resolve) => setTimeout(resolve, 50));
}

test("a run's line transform rewrites each line before it is parsed", { timeout: 10000 }, async () => {
  const { store, runner } = setup();
  const record = { __REALTIME_TIMESTAMP: '1766246400000000', PRIORITY: '4', MESSAGE: 'disk low', _PID: '7' };
  let ended!: () => void;
  const done = new Promise<void>((resolve) => (ended = resolve));
  runner.run(
    process.execPath,
    undefined,
    { id: 'system:test', label: 'Journal', transformLine: (line) => normalizeSystemLine('journald', line) },
    undefined,
    undefined,
    ['-e', `console.log(${JSON.stringify(JSON.stringify(record))}); console.log('plain notice')`],
    ended,
  );
  await done;
  await runner.dispose();
  const event = store.all().find((candidate) => candidate.message === 'disk low')!;
  const notice = store.all().find((candidate) => candidate.message !== 'disk low')!;
  assert.equal(event.level, 'warn');
  assert.equal(event.message, 'disk low');
  assert.equal(event.timestampMs, 1766246400000);
  assert.deepEqual(event.fields, { kind: 'system', pid: 7 });
  assert.equal(notice.message, 'plain notice');
});

// The real log of the machine the tests run on: the Event Log through Windows PowerShell, `log stream`, or
// journalctl, where this user can read the journal.
const kind = systemLogKind(process.platform);
const journalReadable = (): boolean => {
  try {
    return execFileSync('journalctl', ['--lines=1', '--output=json', '--no-pager'], {
      encoding: 'utf8',
      timeout: 5000,
    }).startsWith('{');
  } catch {
    return false;
  }
};
const skip = !kind ? 'no system log here' : kind === 'journald' && !journalReadable() ? 'journal unreadable' : false;

test(
  'the system log of this machine arrives as events with their own level and time',
  { skip, timeout: 60000 },
  async () => {
    const { store, runner } = setup();
    // A fresh Windows machine can have an empty Application log; System always has its own startup.
    const command = systemLogCommand(kind!, kind === 'eventlog' ? 'System' : 'all', '', process.env.SystemRoot)!;
    runner.run(
      command.command,
      undefined,
      { id: command.id, label: command.label, transformLine: (line) => normalizeSystemLine(kind!, line) },
      undefined,
      undefined,
      command.args,
    );
    const records = () => store.all().filter((event) => event.fields?.kind === 'system');
    try {
      await until(() => records().length > 0, 45000);
    } finally {
      await runner.dispose();
    }
    const errors = store.all().filter((event) => event.stream === 'stderr');
    assert.ok(records().length > 0, `no records; stderr: ${errors.map((event) => event.message).join(' | ')}`);
    const [first] = records();
    assert.ok(['trace', 'debug', 'info', 'warn', 'error', 'fatal'].includes(first.level));
    assert.equal(typeof first.message, 'string');
    // The record's own time, not the time it arrived: within a day for a stream, and never in the future.
    assert.ok(first.timestampMs! <= Date.now() + 60000);
    if (kind === 'unified') assert.ok(first.timestampMs! > Date.now() - 86_400_000);
  },
);
