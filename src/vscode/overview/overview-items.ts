import type {
  OverviewErrorGroup,
  OverviewFix,
  OverviewRequest,
  OverviewRun,
  OverviewRunnable,
  OverviewView,
} from '../../protocol/overview';

// The rows of the three Logline views in the side bar, built from the overview's view without the editor's API, so
// they can be tested as data. Each row is one line: an icon, a label, a short description, and actions that show
// where the pointer or the keyboard focus is. Run lists what runs; Needs attention lists what to act on; Agents
// lists sharing, each agent's token use, and its sessions (agent-items.ts). Lists of logs, sources, and requests
// live in the Logs panel.

/** An action of a row, shown inline on it; its command is `logline.overview.<action>`. */
export const ROW_ACTIONS = [
  'openUrl',
  'restart',
  'rerun',
  'stop',
  'fix',
  'trace',
  'review',
  'sendBack',
  'dismiss',
  'share',
  'stopSharing',
] as const;
export type RowAction = (typeof ROW_ACTIONS)[number];

/** One row of a view. */
export interface OverviewRow {
  /** Stable across updates, so the selection and focus stay on it. */
  id: string;
  label: string;
  description?: string;
  /** A codicon, and the theme colour it is drawn in. */
  icon?: { id: string; color?: string };
  /** What choosing it runs. */
  request?: OverviewRequest;
  /** What each of its actions runs. */
  actions?: Partial<Record<RowAction, OverviewRequest>>;
  /** Its tooltip, as Markdown, which may depend on the clock. */
  tooltip?: (now: number) => string;
}

/** The most runnables listed before **Show all…**, which lists the rest in a quick pick. */
export const RUNNABLES_SHOWN = 6;
/** The most error groups listed before **N more in Analyze**. */
export const ERROR_GROUPS_SHOWN = 3;
/** The most failing requests listed. */
export const FAILED_REQUESTS_SHOWN = 2;
/** The share of the memory limit at which memory needs attention. */
export const MEMORY_WARNING = 0.8;

const GREEN = 'testing.iconPassed';
const RED = 'errorForeground';
const YELLOW = 'problemsWarningIcon.foreground';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 950, 1.2k, 256k, 1.3M. */
export function shortCount(value: number): string {
  const unit = (divisor: number, suffix: string) => {
    const scaled = value / divisor;
    return `${scaled < 10 ? Math.round(scaled * 10) / 10 : Math.round(scaled)}${suffix}`;
  };
  if (value < 1000) return String(value);
  if (value < 1_000_000) return unit(1000, 'k');
  return unit(1_000_000, 'M');
}

/** How long ago, coarsely: now, 4m, 2h, 3d. */
export function ageText(at: number, now: number): string {
  const elapsed = Math.max(0, now - at);
  if (elapsed < MINUTE) return 'now';
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h`;
  return `${Math.floor(elapsed / DAY)}d`;
}

/** How long a run lasted or has run: 12s, 4m, 2h. */
export function durationText(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  return `${Math.floor(seconds / 3600)}h`;
}

/** The address as it is shown: its host and port, `localhost:5173`. */
export function urlText(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '');
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** Text for Markdown, with the characters Markdown would read escaped. */
export function md(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!|<>~]/g, (char) => `\\${char}`);
}

const command = (name: Extract<OverviewRequest, { type: 'command' }>['command']): OverviewRequest => ({
  type: 'command',
  command: name,
});

const ended = (run: OverviewRun) => run.state === 'exited' || run.state === 'failed';
const failed = (run: OverviewRun) => run.state === 'failed' || (run.exitCode !== undefined && run.exitCode !== 0);

/** How a run ended, in a word or two: exited 1, failed, done. */
function endText(run: OverviewRun): string {
  if (run.exitCode !== undefined && run.exitCode !== 0) return `exited ${run.exitCode}`;
  return failed(run) ? 'failed' : 'done';
}

/** What a run's tooltip says of its state: how long it has run, or how it ended and when. */
export function runDetail(run: OverviewRun, now: number): string {
  if (run.state === 'stopping') return 'stopping…';
  if (!ended(run)) return `running · ${durationText(now - run.startedAt)}`;
  const how = run.exitCode !== undefined ? `exited ${run.exitCode}` : failed(run) ? 'failed' : 'ended';
  const ago = ageText(run.endedAt ?? run.startedAt, now);
  return `${how} · ${ago === 'now' ? 'just now' : `${ago} ago`}`;
}

/** A run, under the name of the script it ran when there is one, so the row reads the same before and after. */
function runRow(run: OverviewRun, runnable?: OverviewRunnable): OverviewRow {
  const live = !ended(run);
  const label = runnable?.name ?? run.label;
  const icon =
    run.state === 'stopping'
      ? { id: 'loading~spin' }
      : live
        ? { id: 'circle-filled', color: GREEN }
        : failed(run)
          ? { id: 'error', color: RED }
          : { id: 'check' };
  const actions: OverviewRow['actions'] = {};
  if (run.url) actions.openUrl = { type: 'openUrl', id: run.id };
  if (run.canRerun) actions[live ? 'restart' : 'rerun'] = { type: 'rerun', id: run.id };
  if (live && run.canStop) actions.stop = { type: 'stopSource', id: run.id };
  const description = run.url ? urlText(run.url) : live ? '' : endText(run);
  return {
    id: runnable ? `runnable:${runnable.id}` : `run:${run.id}`,
    label,
    ...(description ? { description } : {}),
    icon,
    request: { type: 'showSource', id: run.id },
    actions,
    tooltip: (now) =>
      [
        `**${md(label)}**`,
        runnable && label !== run.label ? `\`${run.label.replace(/`/g, "'")}\`` : '',
        md(runDetail(run, now)),
        run.errors > 0 ? md(plural(run.errors, 'error')) : '',
        run.url ? md(run.url) : '',
        'Choose it to show its logs.',
      ]
        .filter(Boolean)
        .join('\n\n'),
  };
}

/** Something the workspace can run that has not run in this window. */
function runnableRow(item: OverviewRunnable, showFile: boolean): OverviewRow {
  return {
    id: `runnable:${item.id}`,
    label: item.name,
    ...(showFile ? { description: item.file } : {}),
    icon: { id: 'play' },
    request: { type: 'runRunnable', id: item.id },
    tooltip: () =>
      [`Run **${md(item.name)}** with its logs captured`, item.detail ?? item.command ?? '']
        .filter(Boolean)
        .map((line, index) => (index === 0 ? line : `\`${line.replace(/`/g, "'")}\``))
        .join('\n\n'),
  };
}

/** The newest run of a runnable: a script runs under its runnable's id, a launch configuration under its name. */
function runOf(item: OverviewRunnable, runs: readonly OverviewRun[]): OverviewRun | undefined {
  return (
    runs.find((run) => run.id === item.id) ??
    (item.origin === 'launch' ? runs.find((run) => run.kind === 'debug' && run.label === item.name) : undefined)
  );
}

/**
 * Run: what the workspace can run, as one list that stays put, each row showing its newest run in place: ▷ before it
 * ran, a green dot while it runs, ✕ or ✓ once it ended. Runs started some other way follow.
 */
export function runRows(view: OverviewView): OverviewRow[] {
  const { runs, runnables, preferred } = view.run;
  const ordered = [
    ...runnables.filter((item) => item.id === preferred),
    ...runnables.filter((item) => item.id !== preferred),
  ];
  const showFile = new Set(runnables.map((item) => item.file)).size > 1;
  const rows: OverviewRow[] = [];
  const matched = new Set<OverviewRun>();
  let idle = 0;
  for (const item of ordered) {
    const run = runOf(item, runs);
    if (run) {
      matched.add(run);
      rows.push(runRow(run, item));
    } else if (idle < RUNNABLES_SHOWN) {
      idle += 1;
      rows.push(runnableRow(item, showFile));
    }
  }
  rows.push(...runs.filter((run) => !matched.has(run)).map((run) => runRow(run)));
  if (ordered.length - matched.size > RUNNABLES_SHOWN)
    rows.push({
      id: 'runnables:all',
      label: 'Show all…',
      icon: { id: 'ellipsis' },
      request: command('pickRunnable'),
    });
  if (view.logs === 0 && runs.length === 0 && ordered.length > 0) {
    rows.push({
      id: 'first:captureTerminals',
      label: 'Capture my terminals',
      icon: { id: 'terminal' },
      request: command('captureTerminals'),
    });
    rows.push({
      id: 'first:openFile',
      label: 'Open a log file…',
      icon: { id: 'file' },
      request: command('openFile'),
    });
  }
  return rows;
}

/** What a fix is doing now, or what the run after the change showed, in one line. */
export function fixLine(fix: OverviewFix): string {
  switch (fix.phase) {
    case 'handed':
      return 'waiting for changes';
    case 'changed':
      return `${plural(fix.files, 'file')} changed · ${fix.rerun ? `rerunning ${fix.source} soon` : `waiting for ${fix.source} to run`}`;
    case 'checking':
      return `${plural(fix.files, 'file')} changed · checking ${fix.source}…`;
    case 'fixed':
      return `not seen in ${plural(fix.events ?? 0, 'event')}${fix.errors ? `, ${plural(fix.errors, 'other error')}` : ', no other errors'}`;
    case 'failing':
      return fix.occurrences === 1 || fix.occurrences === undefined
        ? `happened again in ${fix.source}`
        : `happened ${shortCount(fix.occurrences)} more times in ${fix.source}`;
  }
}

function fixRow(fix: OverviewFix): OverviewRow {
  const fixedIt = fix.phase === 'fixed';
  const failing = fix.phase === 'failing';
  const actions: OverviewRow['actions'] = {};
  if (fixedIt) actions.review = { type: 'fix', id: fix.id, action: 'changes' };
  if (failing) actions.sendBack = { type: 'fix', id: fix.id, action: 'again' };
  actions.dismiss = { type: 'fix', id: fix.id, action: 'dismiss' };
  return {
    id: `fix:${fix.id}`,
    label: `${fixedIt ? 'Fixed' : failing ? 'Not fixed' : 'Fixing'}: ${fix.message}`,
    description: fixedIt || failing ? fixLine(fix) : fix.agent,
    icon: fixedIt ? { id: 'pass', color: GREEN } : failing ? { id: 'error', color: RED } : { id: 'loading~spin' },
    request: { type: 'fix', id: fix.id, action: 'show' },
    actions,
    tooltip: () =>
      [
        `**${fixedIt ? 'Fixed and verified' : failing ? 'Not fixed yet' : `Fixing with ${md(fix.agent)}`}**`,
        md(fix.message),
        md(fixLine(fix)),
        fix.location ? md(fix.location) : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
  };
}

/**
 * An error's message cut to what tells it apart, for a row: its first line, without a bare `Error:`, a system call's
 * code first (`ECONNREFUSED 127.0.0.1:5432`), and a read of undefined said briefly. The tooltip keeps the message.
 */
export function errorTitle(message: string): string {
  let text = (message.split('\n')[0] ?? '').trim();
  text = text.replace(/^(?:Uncaught\s+)?Error:\s+/, '');
  text = text.replace(/^(?:[a-z]+\s+)?(E[A-Z]{3,})\b:?\s*/, '$1 ');
  text = text.replace(
    /Cannot read propert(?:y|ies) of (undefined|null) \(reading '([^']*)'\)/,
    "Cannot read '$2' of $1",
  );
  return text.trim() || message;
}

function errorRow(group: OverviewErrorGroup): OverviewRow {
  const parts = [`×${shortCount(group.count)}`, group.source ?? '', group.isNew ? 'new' : ''];
  return {
    id: `error:${group.key}`,
    label: errorTitle(group.message),
    description: parts.filter(Boolean).join(' · '),
    icon: { id: 'error', color: RED },
    request: { type: 'showError', key: group.key },
    actions: { fix: { type: 'investigateError', key: group.key } },
    tooltip: () =>
      [
        md(group.message),
        group.location ? md(group.location) : '',
        `${plural(group.count, 'error')}${group.source ? ` in ${md(group.source)}` : ''}${group.isNew ? ' · new' : ''}`,
        'Choose it to show its logs, or **Fix** to hand it to an agent.',
      ]
        .filter(Boolean)
        .join('\n\n'),
  };
}

/** Needs attention: fixes under way, the largest error groups, failing requests, and parts of Logline that are off. */
export function attentionRows(view: OverviewView): OverviewRow[] {
  const rows: OverviewRow[] = view.fixes.map(fixRow);
  // An error being fixed is listed once, as its fix.
  const groups = view.errorGroups.filter((group) => !view.fixes.some((fix) => fix.message === group.message));
  rows.push(...groups.slice(0, ERROR_GROUPS_SHOWN).map(errorRow));
  const failing = view.requests.list.filter((request) => request.failed);
  for (const request of failing.slice(0, FAILED_REQUESTS_SHOWN))
    rows.push({
      id: `request:${request.operation}`,
      label: `${request.operation} fails`,
      description: request.status !== undefined ? String(request.status) : 'errors',
      icon: { id: 'error', color: RED },
      request: { type: 'showRequest', operation: request.operation },
      ...(request.trace
        ? { actions: { trace: { type: 'showRequest', operation: request.operation, trace: true } } }
        : {}),
      tooltip: () =>
        [
          `**${md(request.operation)}**`,
          request.status !== undefined ? `Newest status ${request.status}` : 'It logged errors',
          `Served ${plural(request.count, 'time')}`,
        ].join('\n\n'),
    });
  for (const item of view.status.filter((entry) => entry.state === 'problem'))
    rows.push({
      id: `status:${item.area}`,
      label: item.area,
      description: item.summary,
      icon: { id: 'warning', color: YELLOW },
      ...(item.action ? { request: { type: 'runStatus', area: item.area } } : {}),
      tooltip: () => [md(item.summary), item.action ? md(item.action) : ''].filter(Boolean).join('\n\n'),
    });
  if (view.maxBytes > 0 && view.bytes / view.maxBytes >= MEMORY_WARNING)
    rows.push({
      id: 'memory',
      label: 'Memory',
      description: `${Math.min(100, Math.round((view.bytes / view.maxBytes) * 100))}% of the limit used`,
      icon: { id: 'warning', color: YELLOW },
      request: command('showStatus'),
      tooltip: () => 'The oldest logs are dropped at the limit. Choose it to see the counts and the limit.',
    });
  // The groups not listed, less those listed as their fix.
  const asFixes = view.errorGroups.length - groups.length;
  const more = Math.max(0, view.errorGroupCount - Math.min(groups.length, ERROR_GROUPS_SHOWN) - asFixes);
  const moreRequests = Math.max(0, failing.length - FAILED_REQUESTS_SHOWN);
  if (more > 0 || moreRequests > 0)
    rows.push({
      id: 'more',
      label: `${more + moreRequests} more in Analyze`,
      request: command('showErrors'),
    });
  if (rows.length === 0 && view.logs > 0) rows.push({ id: 'clear', label: 'Nothing needs you', icon: { id: 'check' } });
  return rows;
}
