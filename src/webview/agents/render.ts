import { ageText, plural, shortCount } from '../../core/counts';
import {
  agentPanel,
  costText,
  filtering,
  isActive,
  lastActive,
  modelText,
  NO_FILTER,
  SESSIONS_PER_AGENT,
  sessionTip,
  sessionTotal,
  type AgentFilter,
  type AgentPanel as AgentPanelView,
  type PanelAgent,
} from '../../core/agents/agent-panel';
import type { UseBars } from '../../core/agents/usage-bars';
import type { AgentsMessage, AgentsRequest } from '../../protocol/agents';
import type { OverviewAgentSession } from '../../protocol/overview';

// The Agents view: a full-width search, chips that hide agents or keep active sessions, the sort, the period each
// agent's use covers, whether logs are shared, and each agent's token use, with a bar for each day, and sessions with a
// bar of their tokens. The search is the page's own; the chips, sort, and period go to the editor, which keeps them for
// the workspace.

/** What the page keeps between visits, through the webview's own state. */
export interface AgentsState {
  query: string;
  /** The agents whose every session is listed, not only the first few. */
  expanded: string[];
}

export interface AgentsIo {
  post(message: AgentsRequest): void;
  save(state: AgentsState): void;
}

/** Saved state, read defensively. */
export function parseState(saved?: Partial<AgentsState>): AgentsState {
  return {
    query: typeof saved?.query === 'string' ? saved.query : '',
    expanded: Array.isArray(saved?.expanded)
      ? saved.expanded.filter((name): name is string => typeof name === 'string')
      : [],
  };
}

/** How often the ages and the active dots are read again. */
export const AGES_MS = 30_000;

export function createAgents(
  root: HTMLElement,
  io: AgentsIo,
  saved: Partial<AgentsState> | undefined,
  doc: Document = document,
  now: () => number = () => Date.now(),
  every: (run: () => void) => void = (run) => void setInterval(run, AGES_MS),
) {
  const state = parseState(saved);
  let message: AgentsMessage | undefined;
  let filter: AgentFilter = NO_FILTER;

  const el = (tag: string, className?: string, ...children: (Node | string | false | undefined)[]) => {
    const node = doc.createElement(tag);
    if (tag === 'button') (node as HTMLButtonElement).type = 'button';
    if (className) node.className = className;
    for (const child of children)
      if (child !== false && child !== undefined)
        node.append(typeof child === 'string' ? doc.createTextNode(child) : child);
    return node;
  };
  const text = (className: string, value: string) => {
    const node = el('span', className);
    node.textContent = value;
    return node;
  };
  const button = (key: string, className: string, label: string | Node, onClick: () => void) => {
    const node = el('button', className, label);
    node.dataset.key = key;
    node.addEventListener('click', onClick);
    return node;
  };
  /** The text with each word of the search marked. */
  const marked = (className: string, value: string) => {
    const node = el('span', className);
    const words = state.query.toLowerCase().split(/\s+/).filter(Boolean);
    const lower = value.toLowerCase();
    let at = 0;
    while (at < value.length) {
      let start = -1;
      let length = 0;
      for (const word of words) {
        const found = lower.indexOf(word, at);
        if (found >= 0 && (start < 0 || found < start)) [start, length] = [found, word.length];
      }
      if (start < 0) break;
      if (start > at) node.append(doc.createTextNode(value.slice(at, start)));
      const mark = el('mark');
      mark.textContent = value.slice(start, start + length);
      node.append(mark);
      at = start + length;
    }
    if (at < value.length) node.append(doc.createTextNode(value.slice(at)));
    return node;
  };

  const setFilter = (next: AgentFilter) => {
    filter = next;
    io.post({ type: 'filter', filter });
    draw();
  };
  const save = () => io.save({ ...state });

  // The search is made once, so typing keeps its focus while the list is drawn again.
  const input = el('input', 'search-input') as HTMLInputElement;
  input.type = 'search';
  input.placeholder = 'Search sessions, models, agents';
  input.setAttribute('aria-label', 'Search agent sessions');
  input.value = state.query;
  input.dataset.key = 'search';
  const clearSearch = button('clear-search', 'search-clear', '✕', () => {
    input.value = state.query = '';
    save();
    draw();
    input.focus();
  });
  clearSearch.setAttribute('aria-label', 'Clear search');
  input.addEventListener('input', () => {
    state.query = input.value;
    save();
    draw();
  });
  input.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !state.query) return;
    event.preventDefault();
    input.value = state.query = '';
    save();
    draw();
  });
  const search = el('label', 'search', searchIcon(), input, clearSearch);
  const body = el('div', 'body');
  root.replaceChildren(search, body);

  function draw(): void {
    if (!message) return;
    const { ai } = message;
    const at = now();
    search.hidden = !ai.sessionsEnabled || ai.sessions.length === 0;
    clearSearch.hidden = !state.query;
    const parts: Node[] = [];
    const panel = agentPanel(ai, filter, at, state.query);
    if (ai.sessionsEnabled && ai.sessions.length > 0) parts.push(chips(panel.active, panel.chips));
    if ((panel.hidden.length > 0 || state.query.trim()) && ai.sessionsEnabled && ai.sessions.length > 0)
      parts.push(
        el(
          'div',
          'status',
          text('muted grow', [`${panel.shown} of ${plural(panel.total, 'session')}`, ...panel.hidden].join(' · ')),
          button('clear-filter', 'link', 'Clear', clearAll),
        ),
      );
    if (ai.sessionsEnabled && panel.periods.length > 0) parts.push(periodSwitch(panel.periods));
    parts.push(sharingLine(ai.sharing.active, ai.agents, ai.sharing.sources));
    // Set up shows only until an agent is set up; the Share panel connects more after that.
    if (ai.connected === false)
      parts.push(
        el(
          'div',
          'empty',
          'No agent is set up to read your logs. ',
          button('set-up', 'link', 'Set up', () => io.post({ type: 'command', command: 'setUpAgent' })),
        ),
      );
    if (!ai.sessionsEnabled) {
      parts.push(
        el(
          'div',
          'empty',
          'Agent sessions are not being read. ',
          button('sessions-on', 'link', 'Show agent sessions', () =>
            io.post({ type: 'command', command: 'showAgentSessions' }),
          ),
        ),
      );
    } else {
      for (const agent of panel.agents) parts.push(agentSection(agent, panel.largest, at));
      if (ai.sessions.length === 0) parts.push(el('div', 'empty', 'No agent sessions in this workspace yet.'));
      else if (panel.shown === 0)
        parts.push(el('div', 'empty', 'No sessions match. ', button('clear-empty', 'link', 'Clear', clearAll)));
      else
        parts.push(
          button('all-sessions', 'link footer', 'All sessions in Logs →', () =>
            io.post({ type: 'command', command: 'showAgentSessions' }),
          ),
        );
    }
    // Drawing again, as a choice, new usage, or the timer does, leaves the keyboard where it was.
    const focused = body.contains(doc.activeElement) ? (doc.activeElement as HTMLElement).dataset.key : undefined;
    body.replaceChildren(...parts);
    if (focused)
      [...body.querySelectorAll<HTMLElement>('[data-key]')].find(({ dataset }) => dataset.key === focused)?.focus();
  }

  function clearAll(): void {
    input.value = state.query = '';
    save();
    setFilter({ ...NO_FILTER, sort: filter.sort, period: filter.period });
  }

  function chips(active: number, agents: { name: string; count: number; hidden: boolean }[]): HTMLElement {
    const chip = (key: string, label: string, count: number, on: boolean, onClick: () => void) => {
      const node = button(key, on ? 'chip on' : 'chip', '', onClick);
      node.replaceChildren(label, text('count', count.toLocaleString()));
      node.setAttribute('aria-pressed', String(on));
      return node;
    };
    const sort = el('select', 'sort') as HTMLSelectElement;
    sort.dataset.key = 'sort';
    sort.setAttribute('aria-label', 'Sort sessions');
    for (const [value, label] of [
      ['recent', 'Recent'],
      ['tokens', 'Most tokens'],
    ] as const) {
      const option = el('option') as HTMLOptionElement;
      option.value = value;
      option.textContent = label;
      option.selected = filter.sort === value;
      sort.append(option);
    }
    sort.value = filter.sort;
    sort.addEventListener('change', () =>
      setFilter({ ...filter, sort: sort.value === 'tokens' ? 'tokens' : 'recent' }),
    );
    const group = el(
      'div',
      'chips',
      chip('chip:active', 'Active', active, filter.activeOnly, () =>
        setFilter({ ...filter, activeOnly: !filter.activeOnly }),
      ),
      ...agents.map((agent) =>
        chip(`chip:${agent.name}`, agent.name, agent.count, !agent.hidden, () =>
          setFilter({
            ...filter,
            hiddenAgents: agent.hidden
              ? filter.hiddenAgents.filter((name) => name !== agent.name)
              : [...filter.hiddenAgents, agent.name],
          }),
        ),
      ),
      sort,
    );
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Filter sessions');
    return group;
  }

  /** What each agent's line and bars cover. The sessions stay as the chips and the sort have them. */
  function periodSwitch(periods: AgentPanelView['periods']): HTMLElement {
    const group = el(
      'div',
      'periods',
      ...periods.map(({ period, title, on }) => {
        const node = button(`period:${period}`, on ? 'period on' : 'period', title, () =>
          setFilter({ ...filter, period }),
        );
        node.setAttribute('aria-pressed', String(on));
        return node;
      }),
    );
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Usage period');
    return group;
  }

  /** A bar for each day, under the agent's name; a day's whole height answers the pointer, however short its bar. */
  function dayBars({ label, days, from, busiest }: UseBars): HTMLElement {
    const strip = el(
      'div',
      days.length > 7 ? 'days many' : 'days',
      ...days.map(({ share, tip }) => {
        const bar = el('span', share > 0 ? 'day-bar' : 'day-bar none');
        if (share > 0) bar.style.height = `${share * 100}%`;
        const day = el('span', 'day', bar);
        day.title = tip;
        return day;
      }),
    );
    strip.setAttribute('role', 'img');
    strip.setAttribute('aria-label', label);
    return el(
      'div',
      'use',
      strip,
      el('div', 'days-foot muted', text('', from), text('grow busiest', busiest), text('', 'Today')),
    );
  }

  function sharingLine(active: boolean, agents: string[], sources: number): HTMLElement {
    const label = active ? (agents.length > 0 ? `Sharing with ${agents.join(', ')}` : 'Sharing on') : 'Not sharing';
    // The line opens the Logs panel's Share panel, where what is shared and with whom is chosen.
    const open = button('sharing-open', 'line-button grow', '', () =>
      io.post({ type: 'command', command: 'openShare' }),
    );
    open.replaceChildren(el('span', active ? 'dot active' : 'dot off'), text('grow', label));
    if (active) open.append(text('muted', plural(sources, 'source')));
    open.title = 'Choose what is shared, and with which agents, in the Logs panel';
    return el(
      'div',
      'line sharing',
      open,
      button('sharing', 'link', active ? 'Stop' : 'Share', () =>
        io.post({ type: 'command', command: active ? 'stopSharing' : 'shareWithAgent' }),
      ),
    );
  }

  function agentSection(agent: PanelAgent, largest: number, at: number): HTMLElement {
    const section = el('section', `agent ${agent.color}`);
    section.setAttribute('aria-label', agent.name);
    section.append(
      el('div', 'agent-head', text('agent-name grow', agent.name), agent.use && text('muted agent-use', agent.use)),
    );
    if (agent.bars) section.append(dayBars(agent.bars));
    for (const limit of agent.limits) {
      const reset = ageText(at, limit.resetsAt);
      section.append(
        el(
          'div',
          'limit',
          text('muted limit-name', `${limit.window} limit`),
          meter(limit.percent, `${agent.name} ${limit.window} limit used`, `limit-fill ${limit.level}`),
          text('muted', `${limit.percent}% · ${reset === 'now' ? 'resets soon' : reset}`),
        ),
      );
    }
    const all = state.expanded.includes(agent.name) || state.query.trim() !== '';
    const listed = all ? agent.sessions : agent.sessions.slice(0, SESSIONS_PER_AGENT);
    for (const session of listed) section.append(sessionRow(session, largest, at));
    const more = agent.sessions.length - listed.length;
    if (more > 0)
      section.append(
        button(`more:${agent.name}`, 'link more', `Show ${more} more`, () => {
          state.expanded = [...state.expanded, agent.name];
          save();
          draw();
        }),
      );
    return section;
  }

  function sessionRow(session: OverviewAgentSession, largest: number, at: number): HTMLElement {
    const total = sessionTotal(session);
    const meta = [modelText(session.model), session.lastAt === undefined ? '' : lastActive(session.lastAt, at)]
      .filter(Boolean)
      .join(' · ');
    const row = button(`session:${session.id}`, 'session', '', () => io.post({ type: 'showSession', id: session.id }));
    row.replaceChildren(
      el(
        'span',
        'l1',
        el('span', isActive(session, at) ? 'dot active' : 'dot'),
        marked('title grow', session.title),
        text('tokens', session.cost ? `${shortCount(total)} · ${costText(session.cost.total)}` : shortCount(total)),
      ),
      el('span', 'l2', marked('muted meta', meta), meter(largest > 0 ? (total / largest) * 100 : 0, '', 'fill')),
    );
    row.dataset.tipHeading = '';
    row.title = sessionTip(session, at, message?.ai.costNote, 'Show its run in the Logs panel.');
    return row;
  }

  function meter(percent: number, label: string, fillClass: string): HTMLElement {
    const fill = el('span', fillClass);
    fill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
    const track = el('span', 'track', fill);
    if (label) {
      track.setAttribute('role', 'progressbar');
      track.setAttribute('aria-label', label);
      track.setAttribute('aria-valuemin', '0');
      track.setAttribute('aria-valuemax', '100');
      track.setAttribute('aria-valuenow', String(Math.round(percent)));
    } else track.setAttribute('aria-hidden', 'true');
    return track;
  }

  function searchIcon(): HTMLElement {
    const icon = el('span', 'search-icon');
    icon.setAttribute('aria-hidden', 'true');
    return icon;
  }

  every(() => draw());

  return {
    render(next: AgentsMessage): void {
      message = next;
      filter = next.filter;
      draw();
    },
    /** Whether anything is hidden now, for tests. */
    get filtered(): boolean {
      return filtering(filter) || state.query.trim() !== '';
    },
  };
}
