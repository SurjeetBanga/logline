import type { OverviewRun, OverviewRunnable, OverviewRunSection } from '../../protocol/overview';
import { ageText } from './ai-stats';
import { section, shortCount, type Child, type Ctx } from './dom';
import { icons } from './menu';

// The Run section: the newest run of each command, task, and debug configuration, with its address, errors,
// Restart or Rerun, and Stop; and, before anything has run, what the workspace can run, a click away.

/** The most runnables listed before **Show all**, which opens the full list in a quick pick. */
export const RUNNABLES_SHOWN = 6;

/** How long a run lasted or has run: 12s, 4m, 2h. */
export function durationText(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  return `${Math.floor(seconds / 3600)}h`;
}

const ended = (run: OverviewRun) => run.state === 'exited' || run.state === 'failed';
const failed = (run: OverviewRun) => run.state === 'failed' || (run.exitCode !== undefined && run.exitCode !== 0);

/** What a run's second line says: how it ended and when, or how long it has run. */
export function runDetail(run: OverviewRun, now: number): string {
  if (run.state === 'stopping') return 'stopping…';
  if (!ended(run)) return `running · ${durationText(now - run.startedAt)}`;
  const how = run.exitCode !== undefined ? `exited ${run.exitCode}` : failed(run) ? 'failed' : 'ended';
  const ago = ageText(run.endedAt ?? run.startedAt, now);
  return `${how} · ${ago === 'now' ? 'just now' : `${ago} ago`}`;
}

/** Everything the section says that depends on the clock, to tell whether a redraw would change it. */
export function runSignature(run: OverviewRunSection, now: number): string {
  return run.runs.map((item) => runDetail(item, now)).join('|');
}

/** The address as it is shown: its host and port, `localhost:5173`. */
export function urlText(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '');
}

export function runSection(ctx: Ctx, run: OverviewRunSection) {
  const { dom, host } = ctx;
  const { el, text, keyed, svg } = dom;

  const iconButton = (key: string, label: string, shape: keyof typeof icons, onClick: () => void) => {
    const button = keyed(el('button', 'run-action', svg('', ...icons[shape])), key);
    button.title = label;
    button.setAttribute('aria-label', label);
    button.addEventListener('click', onClick);
    return button;
  };

  const runRow = (item: OverviewRun) => {
    const state = ended(item) ? (failed(item) ? 'failed' : 'idle') : 'live';
    const open = keyed(
      el(
        'button',
        'row-main',
        state === 'failed' ? svg('run-failed', ...icons.cross) : dom.dot(state),
        text('grow label', item.label),
      ),
      `run:${item.id}`,
    );
    open.title = `${item.label}: show its logs`;
    open.addEventListener('click', () => host.post({ type: 'showSource', id: item.id }));
    const line = el('div', 'run-line', open);
    if (item.url) {
      const link = keyed(
        el('button', 'run-url', text('', urlText(item.url)), svg('', ...icons.external)),
        `url:${item.id}`,
      );
      link.title = `Open ${item.url}`;
      link.addEventListener('click', () => host.post({ type: 'openUrl', id: item.id }));
      line.append(link);
    }
    if (item.canRerun) {
      const label = ended(item) ? `Rerun ${item.label}` : `Restart ${item.label}`;
      line.append(iconButton(`rerun:${item.id}`, label, 'restart', () => host.post({ type: 'rerun', id: item.id })));
    }
    if (item.canStop && !ended(item))
      line.append(
        iconButton(`stop:${item.id}`, `Stop ${item.label}`, 'stop', () =>
          host.post({ type: 'stopSource', id: item.id }),
        ),
      );
    const meta = el('div', 'run-meta', text(failed(item) ? 'grow run-bad' : 'grow muted', runDetail(item, ctx.now())));
    if (item.errors > 0)
      meta.append(text('run-bad', `${shortCount(item.errors)} ${item.errors === 1 ? 'error' : 'errors'}`));
    return el('div', state === 'failed' ? 'run failed' : 'run', line, meta);
  };

  return section(
    ctx,
    {
      id: 'run',
      title: 'Run',
      ...(run.runs.some((item) => !ended(item))
        ? { badge: String(run.runs.filter((item) => !ended(item)).length) }
        : {}),
      ...(run.runnables.length > 0
        ? { action: { key: 'pick-runnable', label: 'Run…', run: ctx.command('pickRunnable') } }
        : {}),
    },
    ...(run.runs.length > 0 ? run.runs.map(runRow) : runnableList(ctx, run)),
  );
}

/** What the workspace can run, by the file it was found in, with Show all past the first few. */
export function runnableList(ctx: Ctx, run: OverviewRunSection): Child[] {
  const { dom, host } = ctx;
  const { el, text, keyed, svg } = dom;
  const shown = run.runnables.slice(0, RUNNABLES_SHOWN);
  const children: Child[] = [];
  let file = '';
  const row = (item: OverviewRunnable) => {
    const button = keyed(
      el(
        'button',
        'row runnable',
        svg('run-play', ...(item.origin === 'launch' ? icons.debug : icons.play)),
        text('label', item.name),
        text('grow muted', item.detail ?? ''),
      ),
      `runnable:${item.id}`,
    );
    button.title = item.origin === 'launch' ? `Debug ${item.name}` : `Run ${item.command ?? item.name}`;
    button.addEventListener('click', () => host.post({ type: 'runRunnable', id: item.id }));
    return button;
  };
  for (const item of shown) {
    if (item.file !== file) {
      file = item.file;
      children.push(el('div', 'run-file', file));
    }
    children.push(row(item));
  }
  if (run.runnables.length > shown.length)
    children.push(dom.linkButton('runnables-all', `Show all ${run.runnables.length}…`, ctx.command('pickRunnable')));
  return children;
}

/** The first thing a new window shows when the workspace has something to run: one button to run the likeliest. */
export function firstRunWithRunnables(ctx: Ctx, run: OverviewRunSection) {
  const { dom, host } = ctx;
  const { el, keyed, svg } = dom;
  const preferred = run.runnables.find((item) => item.id === run.preferred) ?? run.runnables[0];
  const label =
    preferred.origin === 'launch' ? `Debug ${preferred.name}` : `Run ${preferred.command ?? preferred.name}`;
  const primary = keyed(el('button', 'button run-primary', svg('', ...icons.play), dom.text('', label)), 'first:run');
  primary.addEventListener('click', () => host.post({ type: 'runRunnable', id: preferred.id }));
  const make = (name: string, command: 'captureTerminals' | 'openFile' | 'setUpAgent') =>
    dom.linkButton(`first:${command}`, name, ctx.command(command));
  return el(
    'div',
    'first-run',
    el('p', 'first-run-title', 'Run your app'),
    el('p', 'first-run-hint', 'Start it here and Logline captures every line, with no shell setup.'),
    primary,
    el('div', 'first-run-list', ...runnableList(ctx, run)),
    el(
      'div',
      'first-run-more',
      make('Capture my terminals', 'captureTerminals'),
      make('Open a log file…', 'openFile'),
      make('Set up for my agent', 'setUpAgent'),
    ),
  );
}
