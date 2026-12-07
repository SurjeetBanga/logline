import type { OverviewCommand, OverviewView } from '../../protocol/overview';
import { aiStats } from './ai-stats';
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
import { placeMenu } from './menu';
import { sourcesSection } from './sources';

// The Logline overview in the side bar: collapsible sections of what is captured, where it comes from, and
// what AI agents used and read. It is drawn again, whole, from each view the extension host sends, and the
// focused control and the scroll position are put back after.

export { shortBytes, shortCount, parseState };
export type { OverviewHost, OverviewState, SourceTab, SourceGroup, SessionSort } from './dom';

export function createOverview(
  root: HTMLElement,
  host: OverviewHost,
  saved?: Partial<OverviewState>,
  doc = document,
  now: () => number = Date.now,
) {
  const state = parseState(saved);
  const ui: OverviewUi = {
    menu: false,
    opener: 'filter',
    searchOpen: state.query !== '',
    sessionsSearchOpen: state.sessionsQuery !== '',
    sessionsShown: 5,
    sessionsFilterKey: '',
  };
  let view: OverviewView | undefined;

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
      }),
    draw: () => draw(),
    command: (name: OverviewCommand) => () => host.post({ type: 'command', command: name }),
    now,
  };
  const { el, text, keyed, dot, label, kv, linkButton, meter } = ctx.dom;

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

  const capture = (v: OverviewView) => {
    const percent = v.maxBytes > 0 ? Math.min(100, Math.round((v.bytes / v.maxBytes) * 100)) : 0;
    const body = [
      label('Capture'),
      kv('Logs', shortCount(v.logs)),
      kv('Errors', shortCount(v.errors), v.errors > 0 ? 'r errors' : 'r'),
      label('Memory'),
      kv('Retained', `${percent}%`),
      meter(percent, 'Memory used by retained logs', 90),
      el('div', 'note', `${shortBytes(v.bytes)} of ${shortBytes(v.maxBytes)}`),
    ];
    if (v.status.length > 0) {
      body.push(label('Status'));
      // Only what needs attention is listed: a part that is off was turned off, and Show status lists it.
      const fine = v.status.filter((item) => item.state === 'ok').length;
      const off = v.status.filter((item) => item.state === 'off').length;
      for (const item of v.status.filter((entry) => entry.state === 'problem')) {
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
      const rest = [fine > 0 && `${fine} fine`, off > 0 && `${off} off`].filter(Boolean).join(' · ');
      if (rest) body.push(el('div', 'note', rest));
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
    if (empty || (ui.menu === 'sessions' && sessionsHidden)) ui.menu = false;
    root.replaceChildren(...(empty ? [firstRun()] : [capture(view), sourcesSection(ctx, view), aiStats(ctx, view.ai)]));
    watchOutside();
    if (focusKey) findKey(root, focusKey)?.focus({ preventScroll: true });
    if (scroller) scroller.scrollTop = scrollTop;
    placeMenu(root, ui);
  }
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
