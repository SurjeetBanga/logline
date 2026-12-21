import assert from 'node:assert/strict';
import test from 'node:test';
import { parseLogLine } from './log-event';
import {
  eventLogScript,
  normalizeSystemLine,
  systemLogChoices,
  systemLogCommand,
  systemLogKind,
  type SystemLogKind,
} from './system-logs';

const parsed = (kind: SystemLogKind, record: object) =>
  parseLogLine(normalizeSystemLine(kind, JSON.stringify(record)), 'stdout', 1, new Date(0));

test('each platform reads its own system log', () => {
  assert.equal(systemLogKind('linux'), 'journald');
  assert.equal(systemLogKind('darwin'), 'unified');
  assert.equal(systemLogKind('win32'), 'eventlog');
  assert.equal(systemLogKind('freebsd'), undefined);
  for (const kind of ['journald', 'unified', 'eventlog'] as const)
    for (const choice of systemLogChoices(kind))
      assert.ok(systemLogCommand(kind, choice.id, choice.ask ? 'name' : ''), `${kind} ${choice.id}`);
});

test('journald is followed as JSON, starting with its newest records', () => {
  const all = systemLogCommand('journald', 'all')!;
  assert.equal(all.command, 'journalctl');
  assert.deepEqual(all.args, ['--follow', '--output=json', '--all', '--lines=200', '--no-pager']);
  assert.equal(all.id, 'system:journald:all');
  assert.equal(all.label, 'Journal · System journal');
  // A unit is one argument, so a name cannot pass as an option of its own.
  const unit = systemLogCommand('journald', 'unit', ' --user nginx ')!;
  assert.equal(unit.args.at(-1), '--unit=--user nginx');
  assert.equal(unit.id, 'system:journald:unit:--user nginx');
  assert.equal(unit.label, 'Journal · --user nginx');
  assert.deepEqual(systemLogCommand('journald', 'warnings')!.args.at(-1), '--priority=warning');
  assert.equal(systemLogCommand('journald', 'unit', '  '), undefined);
  assert.equal(systemLogCommand('journald', 'nope'), undefined);
});

test('the macOS log is streamed as NDJSON, filtered by a predicate', () => {
  const errors = systemLogCommand('unified', 'errors')!;
  assert.equal(errors.command, '/usr/bin/log');
  assert.deepEqual(errors.args, [
    'stream',
    '--style',
    'ndjson',
    '--predicate',
    'messageType == error OR messageType == fault',
  ]);
  // A typed name is quoted, so it cannot end the predicate's string.
  assert.deepEqual(systemLogCommand('unified', 'process', 'My "App"')!.args.slice(3), [
    '--level',
    'info',
    '--predicate',
    'process == "My \\"App\\""',
  ]);
  assert.deepEqual(systemLogCommand('unified', 'all')!.args, ['stream', '--style', 'ndjson']);
});

test('the Event Log is read by Windows PowerShell from its own folder, with the script encoded', () => {
  const app = systemLogCommand('eventlog', 'Application', '', 'D:\\Win\\')!;
  assert.equal(app.command, 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(app.args.slice(0, 4), ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand']);
  const script = Buffer.from(app.args[4], 'base64').toString('utf16le');
  assert.equal(script, eventLogScript(['Application'], false));
  assert.match(script, /\$logs = @\('Application'\)/);
  assert.match(script, /Read-Backlog 200\n/);
  // A poll reads oldest first, a thousand at a time until fewer come back, so a burst loses nothing.
  assert.match(script, /-MaxEvents \$count -Oldest:\$oldest /);
  assert.match(
    script,
    /do \{ \$batch = @\(Read-Log \$log 1000 \$true\); Write-Events \$batch \} while \(\$batch\.Count -eq 1000\)/,
  );
  assert.doesNotMatch(script, /Level=1/);
  assert.equal(app.id, 'system:eventlog:Application');
  assert.equal(app.label, 'Event Log · Application');
  // Warnings and errors read both logs at levels Critical, Error, and Warning.
  const warnings = Buffer.from(systemLogCommand('eventlog', 'warnings')!.args[4], 'base64').toString('utf16le');
  assert.match(warnings, /\$logs = @\('Application', 'System'\)/);
  assert.match(warnings, /EventRecordID>\$\(\$last\[\$log\]\) and \(Level=1 or Level=2 or Level=3\)\]\]/);
  // A typed log name stays one single-quoted string.
  const other = systemLogCommand('eventlog', 'other', "Bob's/Operational")!;
  assert.match(Buffer.from(other.args[4], 'base64').toString('utf16le'), /\$logs = @\('Bob''s\/Operational'\)/);
  assert.equal(other.label, "Event Log · Bob's/Operational");
  assert.equal(systemLogCommand('eventlog', 'Security'), undefined);
});

test('a journald record keeps its time, priority, message, and where it came from', () => {
  const event = parsed('journald', {
    __REALTIME_TIMESTAMP: '1766246400123456',
    PRIORITY: '3',
    MESSAGE: 'Failed to start nginx.service',
    _SYSTEMD_UNIT: 'init.scope',
    SYSLOG_IDENTIFIER: 'systemd',
    _PID: '1',
    _HOSTNAME: 'box',
    _BOOT_ID: 'ignored',
  });
  assert.equal(event.level, 'error');
  assert.equal(event.message, 'Failed to start nginx.service');
  assert.equal(event.timestampMs, 1766246400123);
  assert.deepEqual(event.fields, { kind: 'system', unit: 'init.scope', process: 'systemd', pid: 1, host: 'box' });
  const levels = ['0', '2', '4', '5', '6', '7', 'x'].map(
    (PRIORITY) => parsed('journald', { MESSAGE: 'm', PRIORITY }).level,
  );
  assert.deepEqual(levels, ['fatal', 'fatal', 'warn', 'info', 'info', 'debug', 'info']);
  // A message that is not UTF-8 text arrives as its bytes; a user unit names the unit.
  const bytes = parsed('journald', { MESSAGE: [104, 105, 255], _SYSTEMD_USER_UNIT: 'app.service', _COMM: 'node' });
  assert.equal(bytes.message, 'hi\uFFFD');
  assert.deepEqual(bytes.fields, { kind: 'system', unit: 'app.service', process: 'node' });
});

test('a unified log record keeps its time, type, message, process, and subsystem', () => {
  const event = parsed('unified', {
    timestamp: '2026-12-20 10:00:00.123456-0600',
    messageType: 'Fault',
    eventMessage: 'Crashed',
    processImagePath: '/Applications/App.app/Contents/MacOS/App',
    processID: 42,
    subsystem: 'com.example.app',
    category: 'network',
    traceID: 1,
  });
  assert.equal(event.level, 'fatal');
  assert.equal(event.message, 'Crashed');
  assert.equal(event.timestampMs, Date.parse('2026-12-20T16:00:00.123Z'));
  assert.deepEqual(event.fields, {
    kind: 'system',
    process: 'App',
    pid: 42,
    subsystem: 'com.example.app',
    category: 'network',
  });
  const levels = ['Error', 'Default', 'Info', 'Debug', 'Other'].map(
    (messageType) => parsed('unified', { eventMessage: 'm', messageType }).level,
  );
  assert.deepEqual(levels, ['error', 'info', 'info', 'debug', 'info']);
  // A time in a shape it does not know is left for the parser to try.
  assert.equal(JSON.parse(normalizeSystemLine('unified', '{"timestamp":"soon"}')).timestamp, 'soon');
});

test('an Event Log record keeps its time, level, message, log, provider, and event id', () => {
  const event = parsed('eventlog', {
    time: '2026-12-20T16:00:00.1234567Z',
    level: 2,
    log: 'Application',
    provider: 'Application Error',
    id: 1000,
    record: 9,
    pid: null,
    machine: 'PC',
    message: 'Faulting application name: app.exe\r\n',
  });
  assert.equal(event.level, 'error');
  assert.equal(event.message, 'Faulting application name: app.exe');
  assert.equal(event.timestampMs, Date.parse('2026-12-20T16:00:00.123Z'));
  assert.deepEqual(event.fields, {
    kind: 'system',
    log: 'Application',
    provider: 'Application Error',
    eventId: 1000,
    host: 'PC',
  });
  const levels = [0, 1, 3, 4, 5, 9].map((level) => parsed('eventlog', { record: 1, level, message: 'm' }).level);
  assert.deepEqual(levels, ['info', 'fatal', 'warn', 'info', 'debug', 'info']);
});

test('a line that is not one of the log’s records is left as it is', () => {
  for (const kind of ['journald', 'unified', 'eventlog'] as const)
    for (const line of [
      'Filtering the log data using "messageType == error"',
      '{not json',
      '[1,2]',
      'null',
      '{"other":"json"}',
    ])
      assert.equal(normalizeSystemLine(kind, line), line);
});

test("a user's service is named by its own unit, not by its user's manager", () => {
  const event = parsed('journald', {
    MESSAGE: 'ready',
    _SYSTEMD_UNIT: 'user@1000.service',
    _SYSTEMD_USER_UNIT: 'myapp.service',
  });
  assert.equal(event.fields?.unit, 'myapp.service');
});

test('an event log that was cleared is read from its first record again', () => {
  const script = eventLogScript(['Application'], false);
  assert.match(script, /\$newest\[0\]\.RecordId -lt \$last\[\$log\]\) \{ \$last\[\$log\] = 0 \}/);
});
