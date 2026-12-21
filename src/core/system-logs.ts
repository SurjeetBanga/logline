/**
 * The operating system's own log as a followed command: journald on Linux, the unified log on macOS,
 * and the Windows Event Log. Each record is rewritten as a JSON line with the time, level, and message
 * Logline reads, so the rest of capture treats it like any JSON log.
 */

import { displayText } from './display-text';

export type SystemLogKind = 'journald' | 'unified' | 'eventlog';

/** One of the logs a platform offers to follow; `ask` when it needs a name typed first. */
export interface SystemLogChoice {
  id: string;
  label: string;
  description: string;
  ask?: { prompt: string; placeHolder: string };
}

/** The process that follows a log, without a shell, and the source it is captured as. */
export interface SystemLogCommand {
  /** The source's id: one run of each at a time. */
  id: string;
  label: string;
  command: string;
  args: string[];
}

/** How many of the newest records each log starts with, before following what comes next. */
const BACKLOG = 200;

export function systemLogKind(platform: string): SystemLogKind | undefined {
  if (platform === 'linux') return 'journald';
  if (platform === 'darwin') return 'unified';
  if (platform === 'win32') return 'eventlog';
  return undefined;
}

/** The program each kind reads with, as the picker names it. */
export const SYSTEM_LOG_NAMES: Record<SystemLogKind, string> = {
  journald: 'the systemd journal',
  unified: 'the macOS unified log',
  eventlog: 'the Windows Event Log',
};

const CHOICES: Record<SystemLogKind, SystemLogChoice[]> = {
  journald: [
    { id: 'all', label: 'System journal', description: 'Every service and the kernel' },
    { id: 'warnings', label: 'Warnings and errors', description: 'Priority warning and above' },
    {
      id: 'unit',
      label: 'One service…',
      description: 'A systemd unit, such as nginx.service',
      ask: { prompt: 'Unit to follow', placeHolder: 'nginx.service' },
    },
    { id: 'user', label: 'My user services', description: 'Units of your own user session' },
    { id: 'kernel', label: 'Kernel messages', description: 'What dmesg shows' },
  ],
  unified: [
    { id: 'errors', label: 'Errors and faults', description: 'From every process' },
    {
      id: 'process',
      label: 'One process…',
      description: 'Every message of a process, by its name',
      ask: { prompt: 'Process to follow', placeHolder: 'Safari' },
    },
    {
      id: 'subsystem',
      label: 'One subsystem…',
      description: 'Every message of a subsystem, such as your app’s bundle id',
      ask: { prompt: 'Subsystem to follow', placeHolder: 'com.example.app' },
    },
    { id: 'all', label: 'Everything', description: 'Every process: many lines a second' },
  ],
  eventlog: [
    { id: 'Application', label: 'Application', description: 'Events that apps and services write' },
    { id: 'System', label: 'System', description: 'Drivers, services, and Windows itself' },
    { id: 'warnings', label: 'Warnings and errors', description: 'From Application and System' },
    {
      id: 'other',
      label: 'Another log…',
      description: 'Any event log, by its name',
      ask: { prompt: 'Event log to follow', placeHolder: 'Microsoft-Windows-PowerShell/Operational' },
    },
  ],
};

export function systemLogChoices(kind: SystemLogKind): readonly SystemLogChoice[] {
  return CHOICES[kind];
}

/**
 * The command for a choice, with `name` the text typed for a choice that asks for one. `systemRoot` is
 * Windows' own folder: PowerShell is started by its full path, never looked up in the workspace folder.
 */
export function systemLogCommand(
  kind: SystemLogKind,
  choice: string,
  name = '',
  systemRoot = 'C:\\Windows',
): SystemLogCommand | undefined {
  const named = name.trim();
  const picked = CHOICES[kind].find((candidate) => candidate.id === choice);
  if (!picked || (picked.ask && !named)) return undefined;
  const label = picked.ask ? named : picked.label;
  if (kind === 'journald') {
    const filter: Record<string, string[]> = {
      all: [],
      warnings: ['--priority=warning'],
      unit: [`--unit=${named}`],
      user: ['--user'],
      kernel: ['--dmesg'],
    };
    return {
      id: `system:journald:${choice}${picked.ask ? `:${named}` : ''}`,
      label: `Journal · ${label}`,
      command: 'journalctl',
      // Without --all, JSON output has null for any field over 4 KB, such as a message with a stack trace.
      args: ['--follow', '--output=json', '--all', `--lines=${BACKLOG}`, '--no-pager', ...filter[choice]],
    };
  }
  if (kind === 'unified') {
    const quoted = JSON.stringify(named);
    const filter: Record<string, string[]> = {
      errors: ['--predicate', 'messageType == error OR messageType == fault'],
      process: ['--level', 'info', '--predicate', `process == ${quoted}`],
      subsystem: ['--level', 'info', '--predicate', `subsystem == ${quoted}`],
      all: [],
    };
    return {
      id: `system:unified:${choice}${picked.ask ? `:${named}` : ''}`,
      label: `macOS log · ${label}`,
      command: '/usr/bin/log',
      args: ['stream', '--style', 'ndjson', ...filter[choice]],
    };
  }
  const logs = choice === 'warnings' ? ['Application', 'System'] : [picked.ask ? named : choice];
  return {
    id: `system:eventlog:${choice}${picked.ask ? `:${named}` : ''}`,
    label: `Event Log · ${label}`,
    command: `${systemRoot.replace(/\\+$/, '')}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
    args: [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      encodeCommand(eventLogScript(logs, choice === 'warnings')),
    ],
  };
}

/**
 * A Windows PowerShell 5.1 script that prints the newest records of each log, oldest first, then polls
 * for records past the last one it printed. A poll reads oldest first, a thousand at a time until none
 * are left, so a burst of records is read whole. A log that was cleared numbers its records from 1
 * again, so one whose newest is below the last printed is read from its start. Each record is one JSON line; a log that cannot be
 * read says so on stderr and stops the script.
 */
export function eventLogScript(logs: readonly string[], warningsOnly: boolean): string {
  const list = logs.map((log) => `'${log.replace(/'/g, "''")}'`).join(', ');
  const levels = warningsOnly ? ' and (Level=1 or Level=2 or Level=3)' : '';
  return `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$logs = @(${list})
$last = @{}
foreach ($log in $logs) {
  try { $null = Get-WinEvent -ListLog $log } catch { [Console]::Error.WriteLine("Cannot read the event log '$log': $($_.Exception.Message)"); exit 1 }
  $last[$log] = 0
}
function Read-Log($log, $count, $oldest) {
  $filter = "*[System[EventRecordID>$($last[$log])${levels}]]"
  $events = @(Get-WinEvent -LogName $log -FilterXPath $filter -MaxEvents $count -Oldest:$oldest -ErrorAction SilentlyContinue)
  foreach ($e in $events) { if ($e.RecordId -gt $last[$log]) { $last[$log] = $e.RecordId } }
  $events
}
function Write-Events($found) {
  foreach ($e in ($found | Sort-Object TimeCreated, RecordId)) {
    $message = $e.Message
    if ($null -eq $message) { $message = (@($e.Properties | ForEach-Object { $_.Value }) -join ' ') }
    $time = if ($e.TimeCreated) { $e.TimeCreated.ToUniversalTime().ToString('o') } else { $null }
    [Console]::Out.WriteLine(([pscustomobject]@{ time = $time; level = [int]$e.Level; log = $e.LogName; provider = $e.ProviderName; id = $e.Id; record = $e.RecordId; pid = $e.ProcessId; machine = $e.MachineName; message = $message } | ConvertTo-Json -Compress))
  }
  [Console]::Out.Flush()
}
function Read-Backlog($count) {
  $found = @()
  foreach ($log in $logs) { $found += @(Read-Log $log $count $false) }
  Write-Events $found
}
function Read-New {
  foreach ($log in $logs) {
    $newest = @(Get-WinEvent -LogName $log -MaxEvents 1 -ErrorAction SilentlyContinue)
    if ($newest.Count -and $newest[0].RecordId -lt $last[$log]) { $last[$log] = 0 }
    do { $batch = @(Read-Log $log 1000 $true); Write-Events $batch } while ($batch.Count -eq 1000)
  }
}
Read-Backlog ${BACKLOG}
while ($true) { Start-Sleep -Seconds 2; Read-New }
`;
}

/** PowerShell's -EncodedCommand: the script as UTF-16LE in base64, so no quoting reaches the command line. */
function encodeCommand(script: string): string {
  let binary = '';
  for (let index = 0; index < script.length; index++) {
    const code = script.charCodeAt(index);
    binary += String.fromCharCode(code & 0xff, code >> 8);
  }
  return btoa(binary);
}

type Record_ = Record<string, unknown>;

// journald's syslog priorities: emerg, alert, and crit are fatal; notice is info.
const JOURNAL_LEVELS = ['fatal', 'fatal', 'fatal', 'error', 'warn', 'info', 'info', 'debug'];
const UNIFIED_LEVELS: Record<string, string> = {
  Fault: 'fatal',
  Error: 'error',
  Default: 'info',
  Info: 'info',
  Debug: 'debug',
};
// The Event Log's levels: LogAlways (0) and Information are info; Critical is fatal.
const EVENT_LEVELS = ['info', 'fatal', 'error', 'warn', 'info', 'debug'];

/**
 * A line a system log printed, as a JSON line with `timestamp`, `level`, `message`, and its fields, all
 * under `kind:system`. A line that is not one of its records, such as a notice on stderr, is unchanged.
 */
export function normalizeSystemLine(kind: SystemLogKind, line: string): string {
  if (!line.startsWith('{')) return line;
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return line;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return line;
  const record = value as Record_;
  const event =
    kind === 'journald' ? fromJournal(record) : kind === 'unified' ? fromUnified(record) : fromEventLog(record);
  if (!event) return line;
  // Drop what a record did not have, so a field is only searched where it means something.
  for (const key of Object.keys(event)) if (event[key] === undefined || event[key] === '') delete event[key];
  return JSON.stringify(event);
}

function fromJournal(record: Record_): Record_ | undefined {
  if (record.MESSAGE === undefined && record.__REALTIME_TIMESTAMP === undefined) return undefined;
  const micros = Number(record.__REALTIME_TIMESTAMP);
  const priority = Number(record.PRIORITY);
  return {
    timestamp: Number.isFinite(micros) ? new Date(Math.floor(micros / 1000)).toISOString() : undefined,
    level: Number.isInteger(priority) && priority >= 0 && priority <= 7 ? JOURNAL_LEVELS[priority] : 'info',
    message: journalText(record.MESSAGE),
    kind: 'system',
    // A user's service has both, and its system unit is the user's manager, such as `user@1000.service`.
    unit: text(record._SYSTEMD_USER_UNIT) ?? text(record._SYSTEMD_UNIT),
    process: text(record.SYSLOG_IDENTIFIER) ?? text(record._COMM),
    pid: integer(record._PID),
    host: text(record._HOSTNAME),
  };
}

// journald writes a message that is not valid UTF-8 as an array of its bytes.
function journalText(value: unknown): string {
  if (Array.isArray(value) && value.every((byte) => typeof byte === 'number'))
    return new TextDecoder().decode(new Uint8Array(value as number[]));
  return displayText(value);
}

function fromUnified(record: Record_): Record_ | undefined {
  if (typeof record.eventMessage !== 'string' && typeof record.timestamp !== 'string') return undefined;
  const image = text(record.processImagePath);
  return {
    timestamp: unifiedTime(text(record.timestamp)),
    level: UNIFIED_LEVELS[String(record.messageType)] ?? 'info',
    message: text(record.eventMessage) ?? '',
    kind: 'system',
    process: image?.slice(image.lastIndexOf('/') + 1),
    pid: integer(record.processID),
    subsystem: text(record.subsystem),
    category: text(record.category),
  };
}

// `log` prints `2026-12-20 10:00:00.123456-0600`: microseconds, and an offset without a colon.
function unifiedTime(value: string | undefined): string | undefined {
  const match = value && /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)(\.\d+)?([+-]\d\d):?(\d\d)$/.exec(value);
  if (!match) return value;
  const parsed = new Date(`${match[1]}T${match[2]}${(match[3] ?? '').slice(0, 4)}${match[4]}:${match[5]}`);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

function fromEventLog(record: Record_): Record_ | undefined {
  if (record.record === undefined && record.provider === undefined) return undefined;
  const level = Number(record.level);
  return {
    timestamp: text(record.time),
    level: Number.isInteger(level) && level >= 0 && level <= 5 ? EVENT_LEVELS[level] : 'info',
    message: text(record.message)?.trim() ?? '',
    kind: 'system',
    log: text(record.log),
    provider: text(record.provider),
    eventId: integer(record.id),
    pid: integer(record.pid),
    host: text(record.machine),
  };
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function integer(value: unknown): number | undefined {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return typeof number === 'number' && Number.isInteger(number) ? number : undefined;
}
