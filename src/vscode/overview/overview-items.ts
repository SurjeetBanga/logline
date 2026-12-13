import type {
  OverviewErrorGroup,
  OverviewFix,
  OverviewRequest,
  OverviewRun,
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

function runRow(run: OverviewRun): OverviewRow {
  const live = !ended(run);
  const icon =
    run.state === 'stopping'
      ? { id: 'loading~spin' }
      : live
        ? { id: 'circle-filled', color: GREEN }
        : failed(run)
          ? { id: 'error', color: RED }
          : { id: 'check' };
  const parts = [run.url ? urlText(run.url) : live ? '' : endText(run)];
  if (run.errors > 0) parts.push(plural(run.errors, 'error'));
  const actions: OverviewRow['actions'] = {};
  if (run.url) actions.openUrl = { type: 'openUrl', id: run.id };
  if (run.canRerun) actions[live ? 'restart' : 'rerun'] = { type: 'rerun', id: run.id };
  if (live && run.canStop) actions.stop = { type: 'stopSource', id: run.id };
  return {
    id: `run:${run.id}`,
    label: run.label,
    description: parts.filter(Boolean).join(' · '),
    icon,
    request: { type: 'showSource', id: run.id },
    actions,
    tooltip: (now) =>
      [
        `**${md(run.label)}**`,
        md(runDetail(run, now)),
        run.errors > 0 ? md(plural(run.errors, 'error')) : '',
        run.url ? md(run.url) : '',
        'Choose it to show its logs.',
      ]
        .filter(Boolean)
        .join('\n\n'),
  };
}

/** The sources the window captured, as one row that opens the Logs panel, where they are listed. */
function sourcesRow(view: OverviewView): OverviewRow | undefined {
  const sources = [...view.local, ...view.connections];
  if (sources.length === 0) return undefined;
  const running = sources.filter((source) => source.running).length;
  return {
    id: 'sources',
    label: `${plural(sources.length, 'source')} in Logs`,
    ...(running > 0 ? { description: `${running} running` } : {}),
    icon: { id: 'list-flat' },
    request: command('showLogs'),
    tooltip: () => 'Show the Logs panel, which lists every source in its Sources rail.',
  };
}

/** Run: the newest runs, with what they printed and their errors; before anything ran, what the workspace can run. */
export function runRows(view: OverviewView): OverviewRow[] {
  const rows: OverviewRow[] = view.run.runs.map(runRow);
  if (rows.length === 0) {
    const { runnables, preferred } = view.run;
    const ordered = [
      ...runnables.filter((item) => item.id === preferred),
      ...runnables.filter((item) => item.id !== preferred),
    ];
    for (const item of ordered.slice(0, RUNNABLES_SHOWN))
      rows.push({
        id: `runnable:${item.id}`,
        label: item.name,
        description: item.file,
        icon: { id: 'play' },
        request: { type: 'runRunnable', id: item.id },
        tooltip: () =>
          [`Run **${md(item.name)}** with its logs captured`, item.detail ?? item.command ?? '']
            .filter(Boolean)
            .map((line, index) => (index === 0 ? line : `\`${line.replace(/`/g, "'")}\``))
            .join('\n\n'),
      });
    if (ordered.length > RUNNABLES_SHOWN)
      rows.push({
        id: 'runnables:all',
        label: 'Show all…',
        icon: { id: 'ellipsis' },
        request: command('pickRunnable'),
      });
    if (view.logs === 0 && ordered.length > 0) {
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
  }
  const sources = sourcesRow(view);
  if (sources) rows.push(sources);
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

function errorRow(group: OverviewErrorGroup): OverviewRow {
  return {
    id: `error:${group.key}`,
    label: group.message,
    description: `${shortCount(group.count)}${group.isNew ? ' · new' : ''}`,
    icon: { id: 'error', color: RED },
    request: { type: 'showError', key: group.key },
    actions: { fix: { type: 'investigateError', key: group.key } },
    tooltip: () =>
      [
        md(group.message),
        group.location ? md(group.location) : '',
        `${plural(group.count, 'error')}${group.isNew ? ' · new' : ''}`,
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
