import type { OverviewAgentSession, OverviewAi } from '../../protocol/overview';
import { findKey, groupHeader, section, shortCount, type Child, type Ctx, type OverviewState } from './dom';
import { filterButton, icons, menu as popupMenu, search, tool, toggleMenu, type MenuEntry } from './menu';

// The AI usage section: what Claude Code, Codex, and Copilot used today, the agent sessions and what each spent, and sharing.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago, in one unit: now, 3m, 2h, 4d. */
export function ageText(lastAt: number, now: number): string {
  const elapsed = Math.max(0, now - lastAt);
  if (elapsed < MINUTE) return 'now';
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h`;
  return `${Math.floor(elapsed / DAY)}d`;
}

/** When a limit resets: the time on the same day, else tomorrow, a weekday within a week, or the date, with the time. */
export function resetText(resetsAt: number, now: number): string {
  const at = new Date(resetsAt);
  const time = at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const midnight = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((midnight(at) - midnight(new Date(now))) / DAY);
  if (days === 0) return `Resets at ${time}`;
  if (days === 1) return `Resets tomorrow at ${time}`;
  if (days > 1 && days < 7) return `Resets ${at.toLocaleDateString(undefined, { weekday: 'short' })} at ${time}`;
  return `Resets ${at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} at ${time}`;
}

/**
 * A session is active when it did something in the last 10 minutes. This matches the time after which an agent
 * session counts as idle in src/capture/agent-sessions.ts (AGENT_IDLE_MS); the webview cannot import capture.
 */
export const ACTIVE_MS = 10 * 60_000;

export const sessionTotal = (session: OverviewAgentSession) => session.tokens.input + session.tokens.output;

/** A bar's width, as a percent of the largest total; a small total still shows. */
export function barPercent(total: number, max: number): number {
  if (total <= 0 || max <= 0) return 0;
  return Math.max(2, Math.round((total / max) * 1000) / 10);
}

type SessionFilter = Pick<OverviewState, 'hiddenAgents' | 'sessionsActive' | 'sessionsSort' | 'sessionsQuery'>;

export const isActive = (session: OverviewAgentSession, now: number) =>
  session.lastAt !== undefined && now - session.lastAt < ACTIVE_MS;

/** The sessions the filters leave, in the chosen order: not of a hidden agent, active when asked, matching the search. */
export function filterSessions(
  list: OverviewAgentSession[],
  filter: SessionFilter,
  now: number,
): OverviewAgentSession[] {
  const query = filter.sessionsQuery.trim().toLowerCase();
  const shown = list.filter(
    (session) =>
      !filter.hiddenAgents.includes(session.agent) &&
      (!filter.sessionsActive || isActive(session, now)) &&
      (query === '' ||
        [session.title, session.agent, session.model ?? ''].some((part) => part.toLowerCase().includes(query))),
  );
  // Most tokens first, the more recent first among equals; the host already sends the rest newest first.
  if (filter.sessionsSort === 'tokens')
    shown.sort((a, b) => sessionTotal(b) - sessionTotal(a) || (b.lastAt ?? 0) - (a.lastAt ?? 0));
  return shown;
}

/** Everything the section says that depends on the clock, to tell whether a redraw would change it. */
export function timeSignature(ai: OverviewAi, now: number): string {
  return JSON.stringify([
    ai.codexOn && ai.codex ? resetText(ai.codex.resetsAt, now) : '',
    ai.sessionsEnabled
      ? ai.sessions.map((session) => [
          session.lastAt === undefined ? '' : ageText(session.lastAt, now),
          isActive(session, now),
        ])
      : [],
  ]);
}

export function aiStats(ctx: Ctx, ai: OverviewAi) {
  const { dom } = ctx;
  const { el, text, kv, linkButton, meter, dot } = dom;
  const now = ctx.now();
  const note = (value: string) => el('div', 'note', value);

  const today: HTMLElement[] = [];
  if (ai.claudeOn) {
    today.push(kv('Claude Code', `${shortCount(ai.claude?.tokens ?? 0)} tok`));
    if (ai.claude && ai.claude.tokens > 0)
      today.push(note(`${Math.round(ai.claude.cachedShare * 100)}% read from cache`));
  } else
    today.push(
      linkButton(
        'enable-claude',
        'Turn on Claude Code usage',
        ctx.command('enableClaudeUsage'),
        'link-button muted-link',
      ),
    );
  if (ai.codexOn) {
    today.push(kv('Codex', `${shortCount(ai.codexTokens ?? 0)} tok`));
    if (ai.codex) {
      const percent = Math.max(0, Math.round(ai.codex.usedPercent));
      today.push(
        kv(`Codex · ${ai.codex.window}`, `${percent}%`),
        meter(Math.min(100, percent), `Codex ${ai.codex.window} limit used`, 80),
        note(resetText(ai.codex.resetsAt, now)),
      );
    }
  } else
    today.push(
      linkButton('enable-codex', 'Turn on Codex usage', ctx.command('enableCodexUsage'), 'link-button muted-link'),
    );
  if (ai.copilot) {
    const { tokens, sessions: count } = ai.copilot;
    today.push(
      kv('Copilot', `${shortCount(tokens)} tok`),
      note(`${count} ${count === 1 ? 'session' : 'sessions'} today`),
    );
  }

  const sessions: HTMLElement[] = [];
  const listed = ai.sessionsEnabled && ai.sessions.length > 0;
  const matching = listed ? filterSessions(ai.sessions, ctx.state, now).length : 0;
  const sessionsGroup = groupHeader(ctx, 'ai:Sessions', 'Sessions', ai.sessionsEnabled ? String(matching) : undefined);
  if (!ai.sessionsEnabled)
    sessions.push(
      linkButton('show-sessions', 'Show agent sessions', ctx.command('showAgentSessions'), 'link-button muted-link'),
    );
  else if (!listed) sessions.push(el('div', 'note', 'No agent sessions in this workspace yet'));
  else if (sessionsGroup.open)
    sessions.push(
      ...sessionsPart(ctx, ai.sessions, now, (count) => {
        const badge = sessionsGroup.header.querySelector('.section-badge');
        if (badge) badge.textContent = String(count);
      }),
    );

  const { active, sources } = ai.sharing;
  const share = linkButton(
    'share',
    active ? 'Stop sharing' : 'Share with agent',
    ctx.command(active ? 'stopSharing' : 'shareWithAgent'),
    'button small secondary',
  );
  const sharing: HTMLElement[] = [
    el(
      'div',
      'kv',
      dot(active ? 'ok' : 'off'),
      text('grow', active ? `On · ${sources} ${sources === 1 ? 'source' : 'sources'}` : 'Not sharing'),
      share,
    ),
    ...ai.agents.map((name) => {
      const row = el('div', 'note', `Read by ${name}`);
      row.title = name;
      return row;
    }),
  ];

  return section(
    ctx,
    {
      id: 'ai',
      title: 'AI usage',
      action: { key: 'agent-sessions', label: 'Agent sessions', run: ctx.command('showAgentSessions') },
    },
    ...fold(ctx, groupHeader(ctx, 'ai:Today', 'Today'), today),
    ...fold(ctx, sessionsGroup, sessions),
    ...fold(ctx, groupHeader(ctx, 'ai:Sharing', 'Sharing'), sharing),
  );
}

/** A group header and, when it is open, what is under it, indented like the rows under a Sources group. */
function fold(ctx: Ctx, group: { header: HTMLElement; open: boolean }, body: Child[]): HTMLElement[] {
  return group.open ? [group.header, ctx.dom.el('div', 'group-body', ...body)] : [group.header];
}

/** How many sessions the list shows at first, and how many each Show more adds. */
const FIRST = 5;
const STEP = 10;

/** The sessions toolbar, its menu, and the list under it. */
function sessionsPart(
  ctx: Ctx,
  all: OverviewAgentSession[],
  now: number,
  onCount: (count: number) => void,
): HTMLElement[] {
  const { state, ui } = ctx;
  const { el, svg, linkButton } = ctx.dom;
  const menuOpen = ui.menu === 'sessions';
  const activeCount = all.filter((session) => isActive(session, now)).length;

  const filter = filterButton(ctx, 'sessions-filter', 'Filter sessions', menuOpen);
  filter.addEventListener('click', toggleMenu(ctx, 'sessions', 'sessions-menu', 'sessions-filter'));

  const active = tool(
    ctx,
    { key: 'sessions-live', className: 'live', title: 'Show only active sessions', pressed: state.sessionsActive },
    svg('icon', ...icons.live),
    `Active · ${activeCount}`,
  );
  active.addEventListener('click', () => {
    state.sessionsActive = !state.sessionsActive;
    ctx.persist();
    ctx.draw();
  });

  const { button: searchButton, input } = search(ctx, {
    key: 'sessions-search',
    label: 'Search sessions',
    flag: 'sessionsSearchOpen',
    value: state.sessionsQuery,
    onInput: (value) => {
      state.sessionsQuery = value;
      ctx.persist();
      const next = rows();
      current.replaceWith(next);
      current = next;
    },
    onClear: () => (state.sessionsQuery = ''),
  });

  const clearFilters = () => {
    state.hiddenAgents = [];
    state.sessionsActive = false;
    state.sessionsQuery = '';
    ui.sessionsSearchOpen = false;
    ctx.persist();
    ctx.draw();
  };

  // Another filter, sort, or search starts the list at its first few again.
  // Focus stays on the control that was pressed, or on its other half when that one is gone.
  const showMore = (count: number) => () => {
    ui.sessionsShown = count;
    ctx.draw();
    const next = findKey(ctx.root, 'sessions-more') ?? findKey(ctx.root, 'sessions-fewer');
    next?.focus({ preventScroll: true });
  };

  const rows = (): HTMLElement => {
    const matches = filterSessions(all, state, now);
    onCount(matches.length);
    const filterKey = JSON.stringify([
      state.hiddenAgents,
      state.sessionsActive,
      state.sessionsSort,
      state.sessionsQuery,
    ]);
    if (filterKey !== ui.sessionsFilterKey) {
      ui.sessionsFilterKey = filterKey;
      ui.sessionsShown = FIRST;
    }
    if (matches.length === 0)
      return el(
        'div',
        'empty',
        el('div', '', 'No sessions match'),
        linkButton('sessions-clear-filters', 'Clear filters', clearFilters, 'link-button'),
      );
    // Bars compare with the largest of all the matches, so they hold still as more are shown.
    const max = Math.max(...matches.map(sessionTotal));
    const remaining = matches.length - ui.sessionsShown;
    const more =
      remaining > 0
        ? linkButton('sessions-more', `Show ${Math.min(STEP, remaining)} more`, showMore(ui.sessionsShown + STEP))
        : matches.length > FIRST && linkButton('sessions-fewer', 'Show fewer', showMore(FIRST));
    return el(
      'div',
      'sessions',
      el(
        'div',
        'session-list',
        ...matches.slice(0, ui.sessionsShown).map((session) => sessionRow(ctx, session, max, now)),
      ),
      more,
    );
  };
  let current = rows();

  const menu = (): HTMLElement => {
    const agents = [...new Set(all.map((session) => session.agent))].sort();
    const entries: MenuEntry[] = [{ type: 'heading', name: 'Agent' }];
    for (const name of agents)
      entries.push({
        type: 'checkbox',
        key: `sessions-menu:agent:${name}`,
        checked: !state.hiddenAgents.includes(name),
        name,
        count: all.filter((session) => session.agent === name).length,
        run: () => {
          state.hiddenAgents = state.hiddenAgents.includes(name)
            ? state.hiddenAgents.filter((hidden) => hidden !== name)
            : [...state.hiddenAgents, name];
        },
      });
    entries.push(
      { type: 'separator' },
      { type: 'heading', name: 'Sort by' },
      {
        type: 'radio',
        key: 'sessions-menu:sort:recent',
        checked: state.sessionsSort === 'recent',
        name: 'Recent',
        run: () => (state.sessionsSort = 'recent'),
      },
      {
        type: 'radio',
        key: 'sessions-menu:sort:tokens',
        checked: state.sessionsSort === 'tokens',
        name: 'Most tokens',
        run: () => (state.sessionsSort = 'tokens'),
      },
    );
    return popupMenu(ctx, 'sessions-menu', 'Filter and sort sessions', entries);
  };

  return [el('div', 'toolbar', filter, active, searchButton), input ?? false, menuOpen && menu(), current].filter(
    (node): node is HTMLElement => node !== false && node !== undefined,
  );
}

function sessionRow(ctx: Ctx, session: OverviewAgentSession, maxTotal: number, at: number) {
  const { el, text, keyed } = ctx.dom;
  const total = sessionTotal(session);
  const { input, output, cached } = session.tokens;
  const fill = el('span', 'session-fill');
  fill.style.width = `${barPercent(total, maxTotal)}%`;
  const meta = el('span', 'grow', session.agent);
  const add = (part: Node | string) => meta.append(typeof part === 'string' ? ctx.dom.doc.createTextNode(part) : part);
  if (session.model) add(` · ${session.model}`);
  if (session.toolCalls > 0) add(` · ${session.toolCalls} tools`);
  if (session.failedCalls > 0) {
    add(' · ');
    add(text('warn', `${session.failedCalls} failed`));
  }
  const row = keyed(
    el(
      'button',
      'session',
      el('span', 'session-line', text('grow', session.title), text('r', shortCount(total))),
      el('span', 'session-bar', fill),
      el(
        'span',
        'session-line muted small',
        meta,
        session.lastAt !== undefined && text('r', ageText(session.lastAt, at)),
      ),
    ),
    `session:${session.id}`,
  );
  row.title =
    `${session.title}\nIn ${shortCount(input)} · Out ${shortCount(output)} · Cached ${shortCount(cached)}` +
    (session.model ? `\n${session.model}` : '');
  row.addEventListener('click', () => ctx.host.post({ type: 'showSession', id: session.id }));
  return row;
}
