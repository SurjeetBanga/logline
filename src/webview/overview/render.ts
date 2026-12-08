import type { OverviewCommand, OverviewErrorGroup, OverviewView } from '../../protocol/overview';
import { aiStats, timeSignature } from './ai-stats';
import {
  findKey,
  makeDom,
  parseState,
  section,
  shortBytes,
  shortCount,
  type Ctx,
  type OverviewHost,
  type OverviewState,
  type OverviewUi,
} from './dom';
import { icons, placeMenu } from './menu';
import { fixCard } from './fixes';
import { requestsSection } from './requests';
import { firstRunWithRunnables, runSection, runSignature } from './run';
import { sourcesSection } from './sources';

// The Logline overview in the side bar: collapsible sections of what is captured, where it comes from, and
// what AI agents used and read. It is drawn again, whole, from each view the extension host sends, and the
// focused control and the scroll position are put back after.

export { shortBytes, shortCount, parseState };
export type { OverviewHost, OverviewState, SourceTab, SourceGroup, SessionSort } from './dom';

/** How often the ages are checked against the clock. */
export const TICK_MS = 30_000;

export function createOverview(
  root: HTMLElement,
  host: OverviewHost,
  saved?: Partial<OverviewState>,
  doc = document,
  now: () => number = Date.now,
  /** Calls `run` every `ms`; the page's timer unless a test brings its own. */
  every: (run: () => void, ms: number) => void = (run, ms) => void setInterval(run, ms),
) {
  const state = parseState(saved);
  const ui: OverviewUi = {
    menu: false,
    opener: 'filter',
    searchOpen: state.query !== '',
    sessionsSearchOpen: state.sessionsQuery !== '',
    sessionsShown: 5,
    sessionsFilterKey: '',
    requestsAll: false,
  };
  let view: OverviewView | undefined;
  /** What the time-dependent text said when it was last drawn. */
  let drawnAt = '';
  const signature = (v: OverviewView) => `${timeSignature(v.ai, now())}|${runSignature(v.run, now())}`;

  const ctx: Ctx = {
    root,
    dom: makeDom(doc),
    state,
    ui,
    host,
    persist: () =>
      host.save({
        collapsed: [...state.collapsed],
        tab: state.tab,
        group: state.group,
        live: state.live,
        hiddenKinds: [...state.hiddenKinds],
        query: state.query,
        collapsedGroups: [...state.collapsedGroups],
        hiddenAgents: [...state.hiddenAgents],
        sessionsActive: state.sessionsActive,
        sessionsSort: state.sessionsSort,
        sessionsQuery: state.sessionsQuery,
        requestsFilter: state.requestsFilter,
      }),
    draw: () => draw(),
    command: (name: OverviewCommand) => () => host.post({ type: 'command', command: name }),
    now,
  };
  const { el, text, keyed, dot, label, kv, linkButton, meter, svg } = ctx.dom;

  // The menus and the buttons that open them: a press on one of them is not outside.
  const MENU_KEYS = ['menu', 'filter', 'groupby', 'sessions-menu', 'sessions-filter'];
  const within = (node: Node | null | undefined, key: string): boolean => {
    for (let at = node as HTMLElement | null | undefined; at; at = at.parentElement)
      if (at.dataset?.key === key) return true;
    return false;
  };
  // A click outside the open menu closes it; the listener is on the document only while the menu is open.
  const outside = (event: Event) => {
    const target = event.target as Node | null;
    if (MENU_KEYS.some((key) => within(target, key))) return;
    ui.menu = false;
    draw();
  };
  let listening = false;
  const watchOutside = () => {
    if ((ui.menu !== false) === listening) return;
    listening = ui.menu !== false;
    if (listening) doc.addEventListener('mousedown', outside);
    else doc.removeEventListener('mousedown', outside);
  };

  /** An error group: choosing it shows its logs, and the sparkle hands it to an agent. */
  const errorRow = (group: OverviewErrorGroup) => {
    const open = keyed(
      el('button', 'row-main', dot('problem'), text('grow label', group.message)),
      `error:${group.key}`,
    );
    if (group.isNew) open.append(text('tag', 'New'));
    open.append(text('count errors', shortCount(group.count)));
    open.title = [
      group.message,
      group.location,
      `${group.count.toLocaleString()} ${group.count === 1 ? 'error' : 'errors'}${group.isNew ? ' · new' : ''}`,
    ]
      .filter(Boolean)
      .join('\n');
    open.addEventListener('click', () => host.post({ type: 'showError', key: group.key }));
    const investigate = keyed(
      el('button', 'fix-button', svg('', ...icons.sparkle), text('', 'Fix')),
      `investigate:${group.key}`,
    );
    investigate.title = 'Fix with an agent, then check the error is gone';
    investigate.setAttribute('aria-label', `Fix ${group.message}`);
    investigate.addEventListener('click', () => host.post({ type: 'investigateError', key: group.key }));
    return el('div', 'row source', open, investigate);
  };

  /** Its own section, first, so an error list is not folded away with Capture & usage. */
  const errorsSection = (v: OverviewView) =>
    section(
      ctx,
      {
        id: 'errors',
        title: 'Errors',
        ...(v.errors > 0
          ? {
              badge: shortCount(v.errors),
              action: { key: 'show-errors', label: 'Show all', run: ctx.command('showErrors') },
            }
          : {}),
      },
      ...v.fixes.map((fix) => fixCard(ctx, fix)),
      // An error being fixed is listed once, as its fix.
      ...(v.errors === 0
        ? [el('div', 'note', 'No errors')]
        : v.errorGroups.filter((group) => !v.fixes.some((fix) => fix.message === group.message)).map(errorRow)),
    );

  const capture = (v: OverviewView) => {
    const percent = v.maxBytes > 0 ? Math.min(100, Math.round((v.bytes / v.maxBytes) * 100)) : 0;
    const body = [
      kv('Memory', `${shortBytes(v.bytes)} of ${shortBytes(v.maxBytes)} · ${percent}%`),
      meter(percent, 'Memory used by retained logs', 90),
    ];
    // Only what needs attention is listed, each with its fix: what works or was turned off is left to Show status.
    const problems = v.status.filter((entry) => entry.state === 'problem');
    if (problems.length > 0) body.push(label('Needs attention'));
    for (const item of problems) {
      const parts = [dot('problem'), text('area', item.area), text('muted grow', item.summary)];
      if (!item.action) {
        const row = el('div', 'row static', ...parts);
        row.title = item.summary;
        body.push(row);
        continue;
      }
      const row = keyed(el('button', 'row', ...parts), `status:${item.area}`);
      row.title = item.action;
      row.addEventListener('click', () => host.post({ type: 'runStatus', area: item.area }));
      body.push(row);
    }
    return section(
      ctx,
      {
        id: 'capture',
        title: 'Capture & usage',
        action: { key: 'show-status', label: 'Show status', run: ctx.command('showStatus') },
      },
      ...body,
    );
  };

  const firstRun = () => {
    const make = (name: string, command: OverviewCommand, primary: boolean) =>
      linkButton(`first:${command}`, name, ctx.command(command), primary ? 'button' : 'button secondary');
    return el(
      'div',
      'first-run',
      el('p', 'first-run-title', 'Nothing captured yet'),
      el('p', 'first-run-hint', 'Logline gathers logs from terminals, files, and debug sessions in one place.'),
      make('Capture my terminals', 'captureTerminals', true),
      make('Open a log file…', 'openFile', false),
      make('Set up for my agent', 'setUpAgent', false),
    );
  };

  function draw() {
    if (!view) return;
    const active = doc.activeElement as HTMLElement | null;
    const focusKey = active && root.contains(active) ? active.dataset?.key : undefined;
    const scroller = doc.scrollingElement as HTMLElement | null;
    const scrollTop = scroller?.scrollTop ?? 0;
    const empty = view.logs === 0 && view.local.length === 0 && view.connections.length === 0;
    const sessionsListed = view.ai.sessionsEnabled && view.ai.sessions.length > 0;
    const sessionsHidden = !sessionsListed || state.collapsedGroups.includes('ai:Sessions');
    if ((empty && ui.menu === 'sources') || (ui.menu === 'sessions' && sessionsHidden)) ui.menu = false;
    root.replaceChildren(
      ...(empty
        ? [view.run.runnables.length > 0 ? firstRunWithRunnables(ctx, view.run) : firstRun(), aiStats(ctx, view.ai)]
        : [
            ...(view.run.runs.length > 0 || view.run.runnables.length > 0 ? [runSection(ctx, view.run)] : []),
            errorsSection(view),
            ...(view.requests.total > 0 ? [requestsSection(ctx, view.requests)] : []),
            capture(view),
            sourcesSection(ctx, view),
            aiStats(ctx, view.ai),
          ]),
    );
    drawnAt = signature(view);
    watchOutside();
    if (focusKey) findKey(root, focusKey)?.focus({ preventScroll: true });
    if (scroller) scroller.scrollTop = scrollTop;
    placeMenu(root, ui);
  }
  // Ages, the active count, and a reset's wording move with the clock, but the host posts only when the view
  // changes: draw again when they would read differently, never under a search being typed in or an open menu.
  every(() => {
    if (!view || ui.menu) return;
    const focused = doc.activeElement as HTMLElement | null;
    if (focused && root.contains(focused) && focused.dataset?.key?.endsWith('-input')) return;
    if (signature(view) !== drawnAt) draw();
  }, TICK_MS);
  const win = doc.defaultView;
  win?.addEventListener('scroll', () => placeMenu(root, ui), { passive: true });
  win?.addEventListener('resize', () => placeMenu(root, ui));

  return {
    state,
    render(next: OverviewView) {
      view = next;
      draw();
    },
  };
}
