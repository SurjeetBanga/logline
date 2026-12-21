import assert from 'node:assert/strict';
import test from 'node:test';
import { SESSIONS_PER_AGENT, NO_FILTER, type AgentFilter } from '../../core/agents/agent-panel';
import type { AgentsMessage, AgentsRequest } from '../../protocol/agents';
import type { OverviewAgentSession, OverviewAi } from '../../protocol/overview';
import { Element } from '../../test/webview-harness';
import { createAgents, parseState, type AgentsState } from './render';

const NOW = 1_000_000_000;
const MIN = 60_000;

/** A fake element that takes strings as the real `replaceChildren` does, as text nodes. */
class Node extends Element {
  override replaceChildren(...children: (Element | string)[]) {
    super.replaceChildren(...children.map(asNode));
  }
}
const asNode = (child: Element | string) =>
  typeof child === 'string' ? Object.assign(new Node(), { textContent: child }) : child;

function setup(saved?: Partial<AgentsState>) {
  const document = Object.assign(new Node(), {
    activeElement: undefined as Element | undefined,
    createElement: () => {
      const element = new Node();
      element.onFocus = () => (document.activeElement = element);
      return element;
    },
    createElementNS: () => new Node(),
    createTextNode: (value: string) => Object.assign(new Node(), { textContent: value }),
  });
  const root = new Node();
  const posted: AgentsRequest[] = [];
  const saves: AgentsState[] = [];
  let tick: (() => void) | undefined;
  let time = NOW;
  const agents = createAgents(
    root as unknown as HTMLElement,
    { post: (message) => posted.push(message), save: (state) => saves.push(state) },
    saved,
    document as unknown as Document,
    () => time,
    (run) => (tick = run),
  );
  const all = (node: Element): Element[] => [node, ...node.children.flatMap(all)];
  const key = (name: string) => all(root).find((node) => node.dataset.key === name);
  const need = (name: string) => {
    const found = key(name);
    assert.ok(found, `${name} is drawn`);
    return found;
  };
  const click = (name: string) => need(name).listeners.get('click')!();
  const textOf = (node: Element): string => node.textContent + node.children.map(textOf).join('');
  const classed = (name: string) => all(root).filter((node) => node.classList.contains(name));
  const type = (value: string) => {
    const input = need('search');
    input.value = value;
    input.listeners.get('input')!();
  };
  return {
    root,
    posted,
    saves,
    agents,
    document,
    all,
    key,
    need,
    click,
    textOf,
    classed,
    type,
    tick: () => tick!(),
    setTime: (value: number) => (time = value),
  };
}

const session = (id: string, extra: Partial<OverviewAgentSession> = {}): OverviewAgentSession => ({
  id,
  serverId: `src-${id}`,
  agent: 'Claude Code',
  title: `Title ${id}`,
  model: 'claude-sonnet-4-20250101',
  tokens: { input: 1000, output: 500, cached: 200 },
  toolCalls: 1,
  failedCalls: 0,
  lastAt: NOW - 3 * MIN,
  ...extra,
});

const ai = (extra: Partial<OverviewAi> = {}): OverviewAi => ({
  sessionsEnabled: true,
  sessions: [
    session('a', { title: 'Fix the login bug', lastAt: NOW - MIN }),
    session('b', {
      agent: 'Codex',
      title: 'Refactor parser',
      model: 'gpt-5.1-codex',
      tokens: { input: 3000, output: 1000, cached: 0 },
      toolCalls: 5,
      failedCalls: 2,
      lastAt: NOW - 2 * 3_600_000,
    }),
    session('c', { agent: 'Codex', title: 'Old chore', lastAt: undefined, model: undefined }),
  ],
  sharing: { active: false, sources: 0 },
  agents: [],
  ...extra,
});

const message = (data: OverviewAi = ai(), filter: AgentFilter = NO_FILTER): AgentsMessage => ({
  type: 'agents',
  ai: data,
  filter,
});

test('parseState reads saved state defensively', () => {
  assert.deepEqual(parseState(), { query: '', expanded: [] });
  assert.deepEqual(parseState({ query: 5 as never, expanded: 'x' as never }), { query: '', expanded: [] });
  assert.deepEqual(parseState({ query: 'q', expanded: ['Codex', 3 as never] }), { query: 'q', expanded: ['Codex'] });
});

test('it draws only the search and an empty body before the first message', () => {
  const page = setup({ query: 'abc' });
  assert.equal(page.root.children.length, 2);
  assert.equal(page.need('search').value, 'abc');
  assert.equal(page.root.children[1].children.length, 0);
  assert.equal(page.agents.filtered, true);
  page.tick();
  assert.equal(page.root.children[1].children.length, 0);
});

test('chips count sessions for Active and each agent, and show the sort', () => {
  const page = setup();
  page.agents.render(message());
  assert.equal(page.textOf(page.need('chip:active')), 'Active1');
  assert.equal(page.need('chip:active').getAttribute('aria-pressed'), 'false');
  assert.equal(page.textOf(page.need('chip:Claude Code')), 'Claude Code1');
  assert.equal(page.textOf(page.need('chip:Codex')), 'Codex2');
  assert.equal(page.need('chip:Codex').getAttribute('aria-pressed'), 'true');
  assert.equal(page.need('sort').value, 'recent');
  const options = page.need('sort').children;
  assert.deepEqual(
    options.map((option) => [option.value, option.textContent, (option as unknown as { selected: boolean }).selected]),
    [
      ['recent', 'Recent', true],
      ['tokens', 'Most tokens', false],
    ],
  );
  assert.equal(page.key('clear-filter'), undefined);
  assert.equal(page.agents.filtered, false);
});

test('the sort select shows the filter and a change posts the new sort', () => {
  const page = setup();
  page.agents.render(message(ai(), { ...NO_FILTER, sort: 'tokens' }));
  assert.equal(page.need('sort').value, 'tokens');
  const sort = page.need('sort');
  sort.value = 'recent';
  sort.listeners.get('change')!();
  assert.deepEqual(page.posted.at(-1), { type: 'filter', filter: { ...NO_FILTER, sort: 'recent' } });
  page.need('sort').value = 'bogus';
  page.need('sort').listeners.get('change')!();
  assert.deepEqual(page.posted.at(-1), { type: 'filter', filter: { ...NO_FILTER, sort: 'recent' } });
  page.need('sort').value = 'tokens';
  page.need('sort').listeners.get('change')!();
  assert.deepEqual(page.posted.at(-1), { type: 'filter', filter: { ...NO_FILTER, sort: 'tokens' } });
  assert.equal(page.need('sort').value, 'tokens');
});

test('the sharing line offers Share, or Stop with the agents reading', () => {
  const page = setup();
  page.agents.render(message());
  assert.match(page.textOf(page.need('sharing').parent!), /Not sharing/);
  assert.equal(page.textOf(page.need('sharing')), 'Share');
  page.click('sharing');
  assert.deepEqual(page.posted.at(-1), { type: 'command', command: 'shareWithAgent' });

  page.agents.render(message(ai({ sharing: { active: true, sources: 1 }, agents: ['Claude Code', 'Cursor'] })));
  const line = page.need('sharing').parent!;
  assert.match(page.textOf(line), /Sharing with Claude Code, Cursor/);
  assert.match(page.textOf(line), /1 source/);
  assert.equal(page.textOf(page.need('sharing')), 'Stop');
  page.click('sharing');
  assert.deepEqual(page.posted.at(-1), { type: 'command', command: 'stopSharing' });

  page.agents.render(message(ai({ sharing: { active: true, sources: 3 }, agents: [] })));
  assert.match(page.textOf(page.need('sharing').parent!), /Sharing on.*3 sources/);
});

test('with agent sessions off it offers to show them and hides the search and chips', () => {
  const page = setup();
  page.agents.render(message(ai({ sessionsEnabled: false })));
  assert.equal(page.root.children[0].hidden, true);
  assert.equal(page.key('chip:active'), undefined);
  assert.match(page.textOf(page.root.children[1]), /Agent sessions are not being read/);
  page.click('sessions-on');
  assert.deepEqual(page.posted, [{ type: 'command', command: 'showAgentSessions' }]);
});

test('an empty workspace says so and hides the search', () => {
  const page = setup();
  page.agents.render(message(ai({ sessions: [] })));
  assert.equal(page.root.children[0].hidden, true);
  assert.match(page.textOf(page.root.children[1]), /No agent sessions in this workspace yet\./);
  assert.equal(page.key('chip:active'), undefined);
  assert.equal(page.key('clear-filter'), undefined);
});

test('a search with no match offers Clear, which empties the search and keeps the sort', () => {
  const page = setup();
  page.agents.render(message(ai(), { ...NO_FILTER, sort: 'tokens' }));
  page.type('zzz');
  assert.match(page.textOf(page.root.children[1]), /No sessions match\./);
  assert.match(page.textOf(page.need('clear-filter').parent!), /0 of 3 sessions/);
  page.click('clear-empty');
  assert.equal(page.need('search').value, '');
  assert.deepEqual(page.posted.at(-1), { type: 'filter', filter: { ...NO_FILTER, sort: 'tokens' } });
  assert.equal(page.saves.at(-1)!.query, '');
  assert.equal(page.key('clear-filter'), undefined);
  assert.equal(page.key('clear-empty'), undefined);
});

test('clicking a chip hides an agent, and clicking it again shows it', () => {
  const page = setup();
  page.agents.render(message());
  page.click('chip:Codex');
  assert.deepEqual(page.posted.at(-1), { type: 'filter', filter: { ...NO_FILTER, hiddenAgents: ['Codex'] } });
  assert.equal(page.need('chip:Codex').getAttribute('aria-pressed'), 'false');
  assert.match(page.textOf(page.need('clear-filter').parent!), /1 of 3 sessions · Codex hidden/);
  assert.equal(page.agents.filtered, true);
  page.click('chip:Codex');
  assert.deepEqual(page.posted.at(-1), { type: 'filter', filter: NO_FILTER });
  assert.equal(page.agents.filtered, false);
});

test('the Active chip toggles active-only, and Clear resets the filter', () => {
  const page = setup();
  page.agents.render(message());
  page.click('chip:active');
  assert.deepEqual(page.posted.at(-1), { type: 'filter', filter: { ...NO_FILTER, activeOnly: true } });
  assert.equal(page.need('chip:active').getAttribute('aria-pressed'), 'true');
  assert.equal(page.classed('session').length, 1);
  page.click('clear-filter');
  assert.deepEqual(page.posted.at(-1), { type: 'filter', filter: NO_FILTER });
  assert.equal(page.classed('session').length, 3);
  page.click('chip:active');
  page.click('chip:active');
  assert.deepEqual(page.posted.at(-1), { type: 'filter', filter: NO_FILTER });
});

test('typing narrows the sessions, saves, marks matches in the title and meta line, and says what is shown', () => {
  const page = setup();
  page.agents.render(message());
  assert.equal(page.need('clear-search').hidden, true);
  page.type('LOGIN bug');
  assert.deepEqual(page.saves.at(-1), { query: 'LOGIN bug', expanded: [] });
  assert.equal(page.classed('session').length, 1);
  assert.equal(page.need('clear-search').hidden, false);
  assert.match(page.textOf(page.need('clear-filter').parent!), /^1 of 3 sessions/);
  const mark = page.all(page.root).filter((node) => node.textContent === 'login');
  assert.equal(mark.length, 1);
  assert.equal(page.textOf(page.need('session:a')).includes('Fix the login bug'), true);
  assert.equal(page.agents.filtered, true);
  page.type('sonnet');
  assert.equal(page.classed('session').length, 1);
  assert.equal(page.textOf(page.need('session:a')).includes('Sonnet 4'), true);
});

test('Escape or the clear button empties a search and saves it, and Escape does nothing without one', () => {
  const page = setup();
  page.agents.render(message());
  let prevented = 0;
  const keydown = page.need('search').listeners.get('keydown')!;
  keydown({ key: 'Escape', preventDefault: () => prevented++ });
  assert.equal(prevented, 0);
  page.type('login');
  keydown({ key: 'a', preventDefault: () => prevented++ });
  assert.equal(page.need('search').value, 'login');
  keydown({ key: 'Escape', preventDefault: () => prevented++ });
  assert.equal(prevented, 1);
  assert.equal(page.need('search').value, '');
  assert.equal(page.saves.at(-1)!.query, '');
  assert.equal(page.classed('session').length, 3);
  page.type('login');
  page.click('clear-search');
  assert.equal(page.need('search').value, '');
  assert.equal(page.saves.at(-1)!.query, '');
  assert.equal(page.document.activeElement, page.need('search'), 'the button leaves the search focused');
  assert.equal(page.classed('session').length, 3);
});

test('a session click shows its run, and its tooltip describes it', () => {
  const page = setup();
  page.agents.render(message());
  page.click('session:b');
  assert.deepEqual(page.posted, [{ type: 'showSession', id: 'b' }]);
  assert.equal(
    page.need('session:b').title,
    [
      'Refactor parser',
      'Agent\tCodex',
      'Model\tgpt-5.1-codex',
      'Tokens\t3.0k in · 1.0k out',
      'Tool calls\t5 · 2 failed',
      'Active\t2h ago',
      'Show its run in the Logs panel.',
    ].join('\n'),
  );
  assert.match(page.need('session:a').title, /\nTool calls\t1\n/);
  assert.doesNotMatch(page.need('session:c').title, /Model/, 'a session with no model has no Model row');
});

test('a session with a cost shows it beside its tokens, and its tooltip breaks it down', () => {
  const page = setup();
  const cost = { total: 22.1, input: 1.65, output: 0.76, cacheRead: 6.14, cacheWrite: 13.55 };
  const data = ai();
  data.sessions[0] = { ...data.sessions[0], cost };
  page.agents.render(message({ ...data, costNote: 'At API prices of 2026-12-19' }));
  assert.match(page.textOf(page.need('session:a')), /1\.5k · ≈ \$22/);
  assert.match(
    page.need('session:a').title,
    /\nCost\t≈ \$22\n\t\$1\.65 in · \$0\.76 out\n\t\$6\.14 cache reads · \$14 cache writes\n.*\nAt API prices of 2026-12-19\.\n/s,
  );
  assert.doesNotMatch(page.textOf(page.need('session:b')), /≈/);
});

test('sessions show their model, age, tokens, and the active dot', () => {
  const page = setup();
  page.agents.render(message());
  const a = page.textOf(page.need('session:a'));
  assert.match(a, /Fix the login bug/);
  assert.match(a, /1\.5k/);
  assert.match(a, /Sonnet 4 · 1m ago/);
  assert.match(page.textOf(page.need('session:c')), /Unknown model/);
  assert.equal(page.need('session:a').children[0].children[0].className, 'dot active');
  assert.equal(page.need('session:b').children[0].children[0].className, 'dot');
});

test('bars are drawn against the largest session', () => {
  const page = setup();
  page.agents.render(message());
  assert.deepEqual(
    page.classed('fill').map((fill) => fill.style.width),
    ['37.5%', '100%', '37.5%'],
  );
  assert.equal(page.need('session:b').children[1].children[1].getAttribute('aria-hidden'), 'true');
});

test('more than a few sessions show a Show N more button that expands and saves', () => {
  const sessions = Array.from({ length: SESSIONS_PER_AGENT + 3 }, (_, index) =>
    session(String(index), { lastAt: NOW - index * 1000 }),
  );
  const page = setup();
  page.agents.render(message(ai({ sessions })));
  assert.equal(page.classed('session').length, SESSIONS_PER_AGENT);
  assert.equal(page.textOf(page.need('more:Claude Code')), 'Show 3 more');
  page.click('more:Claude Code');
  assert.deepEqual(page.saves.at(-1), { query: '', expanded: ['Claude Code'] });
  assert.equal(page.classed('session').length, SESSIONS_PER_AGENT + 3);
  assert.equal(page.key('more:Claude Code'), undefined);
});

test('an expanded agent from saved state lists every session, and a search lists all matches', () => {
  const sessions = Array.from({ length: SESSIONS_PER_AGENT + 2 }, (_, index) => session(String(index)));
  const saved = setup({ expanded: ['Claude Code'] });
  saved.agents.render(message(ai({ sessions })));
  assert.equal(saved.classed('session').length, SESSIONS_PER_AGENT + 2);
  const page = setup();
  page.agents.render(message(ai({ sessions })));
  page.type('title');
  assert.equal(page.classed('session').length, SESSIONS_PER_AGENT + 2);
  assert.equal(page.key('more:Claude Code'), undefined);
});

test('Codex limits draw progress bars with a level for each', () => {
  const page = setup();
  const usage = {
    codex: {
      tokens: 44_000_000,
      limits: [
        { window: '5h', usedPercent: 40.7, resetsAt: NOW + 90 * MIN },
        { window: 'weekly', usedPercent: 80, resetsAt: NOW + 3 * 86_400_000 },
        { window: 'monthly', usedPercent: 95, resetsAt: NOW + 10_000 },
      ],
    },
  };
  page.agents.render(message(ai({ sessions: [], usage })));
  assert.equal(page.key('chip:active'), undefined);
  assert.equal(page.classed('limit').length, 3);
  assert.match(page.textOf(page.root.children[1]), /No agent sessions in this workspace yet\./);
  page.agents.render(message(ai({ usage })));
  assert.equal(page.classed('limit').length, 3);
  const bars = page.all(page.root).filter((node) => node.getAttribute('role') === 'progressbar');
  assert.equal(bars.length, 3);
  assert.equal(bars[0].getAttribute('aria-label'), 'Codex 5h limit used');
  assert.equal(bars[0].getAttribute('aria-valuenow'), '40');
  assert.equal(bars[0].getAttribute('aria-valuemin'), '0');
  assert.equal(bars[0].getAttribute('aria-valuemax'), '100');
  assert.deepEqual(
    page.classed('limit-fill').map((fill) => [fill.className, fill.style.width]),
    [
      ['limit-fill ok', '40%'],
      ['limit-fill warn', '80%'],
      ['limit-fill full', '95%'],
    ],
  );
  const texts = page.classed('limit').map(page.textOf);
  assert.match(texts[0], /5h limit.*40% · 1h/);
  assert.match(texts[1], /80% · 3d/);
  assert.match(texts[2], /95% · resets soon/);
  assert.match(page.textOf(page.classed('agent-head').at(-1)!), /Codex.*44\.0M today/);
});

test('Claude usage shows today beside the name even with no sessions listed', () => {
  const page = setup();
  page.agents.render(message(ai({ usage: { claude: { tokens: 5000, cachedShare: 0.5 } } })));
  assert.match(page.textOf(page.classed('agent-head')[0]), /Claude Code.*5\.0k today · 50% cache/);
  assert.equal(page.classed('agent').length, 2);
  assert.equal(page.classed('orange').length, 1);
});

test('the period switch changes the lines and bars, is kept, and stays through Clear', () => {
  const page = setup();
  const calendar = {
    today: '2026-12-20',
    spans: [
      { period: 'today' as const, from: '2026-12-20' },
      { period: 'week' as const, from: '2026-12-14' },
      { period: 'month' as const, from: '2026-12-01' },
    ],
  };
  const claude = {
    tokens: 1000,
    cachedShare: 0.5,
    periods: { week: { tokens: 3000 }, month: { tokens: 3000 } },
    days: [
      { day: '2026-12-20', tokens: 1000 },
      { day: '2026-12-15', tokens: 2000 },
    ],
  };
  page.agents.render(message(ai({ usage: { calendar, claude } })));
  assert.equal(page.need('period:month').getAttribute('aria-pressed'), 'true');
  assert.equal(page.classed('periods')[0].getAttribute('aria-label'), 'Usage period');
  assert.match(page.textOf(page.classed('agent-head')[0]), /3\.0k · this month/);
  assert.equal(page.classed('day').length, 20);
  assert.equal(page.classed('many').length, 1);
  page.click('period:week');
  assert.deepEqual(page.posted.at(-1), { type: 'filter', filter: { ...NO_FILTER, period: 'week' } });
  assert.equal(page.agents.filtered, false, 'a period hides nothing');
  assert.equal(page.classed('session').length, 3);
  assert.deepEqual(
    page.classed('day-bar').map((bar) => bar.style.height),
    [undefined, '100%', undefined, undefined, undefined, undefined, '50%'],
  );
  assert.match(page.classed('day')[1].title, / · 2\.0k tok$/);
  assert.equal(page.classed('days')[0].getAttribute('role'), 'img');
  assert.match(page.classed('days')[0].getAttribute('aria-label')!, /^Claude Code, tokens per day, 7 days, 3\.0k tok/);
  page.click('chip:active');
  page.click('clear-filter');
  assert.deepEqual(page.posted.at(-1), { type: 'filter', filter: { ...NO_FILTER, period: 'week' } });
  page.click('period:today');
  assert.equal(page.classed('days').length, 0);
  assert.match(page.textOf(page.classed('agent-head')[0]), /1\.0k today · 50% cache/);
  page.agents.render(message(ai({ usage: { claude } })));
  assert.equal(page.classed('periods').length, 0, 'only today is read');
});

test('the active dot and ages are read again when the timer fires', () => {
  const page = setup();
  page.agents.render(message());
  assert.equal(page.need('chip:active').children.length > 0, true);
  assert.equal(page.textOf(page.need('chip:active')), 'Active1');
  page.setTime(NOW + 30 * MIN);
  page.tick();
  assert.equal(page.textOf(page.need('chip:active')), 'Active0');
  assert.match(page.textOf(page.need('session:a')), /31m ago/);
  assert.equal(page.need('session:a').children[0].children[0].className, 'dot');
});

test('by default the page redraws every 30 seconds by the current time', () => {
  const originals = { setInterval: globalThis.setInterval };
  let run: (() => void) | undefined;
  let delay: number | undefined;
  (globalThis as any).setInterval = (callback: () => void, ms: number) => {
    run = callback;
    delay = ms;
    return 0;
  };
  try {
    const document = Object.assign(new Node(), {
      createElement: () => new Node(),
      createElementNS: () => new Node(),
      createTextNode: (value: string) => Object.assign(new Node(), { textContent: value }),
    });
    const root = new Node();
    const view = createAgents(
      root as unknown as HTMLElement,
      { post() {}, save() {} },
      undefined,
      document as unknown as Document,
    );
    assert.equal(delay, 30_000);
    view.render(message(ai({ sessions: [session('t', { lastAt: Date.now() })] })));
    assert.equal(root.children[1].children.length > 0, true);
    run!();
  } finally {
    globalThis.setInterval = originals.setInterval;
  }
});

test('the sharing line opens the Share panel in the Logs panel', () => {
  const page = setup();
  page.agents.render(message(ai({ sharing: { active: true, sources: 1 }, agents: ['Claude Code'] })));
  assert.match(page.need('sharing-open').title, /Logs panel/);
  page.click('sharing-open');
  assert.deepEqual(page.posted.at(-1), { type: 'command', command: 'openShare' });
});

test('Set up shows only while no agent is set up', () => {
  const page = setup();
  page.agents.render(message(ai({ connected: false })));
  assert.match(page.textOf(page.need('set-up').parent!), /No agent is set up/);
  page.click('set-up');
  assert.deepEqual(page.posted.at(-1), { type: 'command', command: 'setUpAgent' });
  page.agents.render(message(ai({ connected: true })));
  assert.equal(page.key('set-up'), undefined);
  page.agents.render(message(ai()));
  assert.equal(page.key('set-up'), undefined, 'not offered while unknown');
});

test('with sessions listed, All sessions in Logs shows them in the Logs panel', () => {
  const page = setup();
  page.agents.render(message());
  page.click('all-sessions');
  assert.deepEqual(page.posted.at(-1), { type: 'command', command: 'showAgentSessions' });
  page.agents.render(message(ai({ sessions: [] })));
  assert.equal(page.key('all-sessions'), undefined);
});
