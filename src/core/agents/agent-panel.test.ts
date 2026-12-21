import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OverviewAgentSession, OverviewAi } from '../../protocol/overview';
import {
  ACTIVE_MS,
  LIMIT_FULL,
  LIMIT_WARN,
  NO_FILTER,
  agentColor,
  agentNames,
  agentPanel,
  agentSummary,
  filtering,
  isActive,
  lastActive,
  matches,
  modelText,
  pricedSession,
  readFilter,
  sessionTip,
  sessionTotal,
  shownSessions,
  type AgentFilter,
} from './agent-panel';
import { pricing } from '../model-prices';

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function session(id: string, over: Partial<OverviewAgentSession> = {}): OverviewAgentSession {
  return {
    id,
    serverId: `src-${id}`,
    agent: 'Claude Code',
    title: `Session ${id}`,
    tokens: { input: 100, output: 50, cached: 0 },
    toolCalls: 0,
    failedCalls: 0,
    lastAt: NOW - MIN,
    ...over,
  };
}

function ai(sessions: OverviewAgentSession[] = [], over: Partial<OverviewAi> = {}): OverviewAi {
  return {
    sessionsEnabled: true,
    sessions,
    sharing: { active: false, sources: 0 },
    agents: [],
    ...over,
  };
}

const filter = (over: Partial<AgentFilter> = {}): AgentFilter => ({ ...NO_FILTER, ...over });

test('a saved filter is read defensively, and only hiding agents or showing active ones filters', () => {
  for (const value of [undefined, null, 'x', 5, true]) assert.deepEqual(readFilter(value), NO_FILTER);
  assert.deepEqual(readFilter({ sort: 'tokens' }), {
    hiddenAgents: [],
    activeOnly: false,
    sort: 'tokens',
    period: 'month',
  });
  assert.deepEqual(readFilter({ activeOnly: true }), { ...NO_FILTER, activeOnly: true });
  assert.deepEqual(readFilter({ hiddenAgents: ['Codex', 3, null] }).hiddenAgents, ['Codex']);
  assert.deepEqual(
    readFilter({ hiddenAgents: 'Codex', activeOnly: 'yes', sort: 'bogus', hiddenModels: ['x'] }),
    NO_FILTER,
  );
  assert.deepEqual(Object.keys(readFilter({ hiddenModels: ['x'] })).sort(), [
    'activeOnly',
    'hiddenAgents',
    'period',
    'sort',
  ]);
  assert.equal(filtering(NO_FILTER), false);
  assert.equal(filtering(filter({ sort: 'tokens' })), false, 'the sort is not a filter');
  assert.equal(filtering(filter({ activeOnly: true })), true);
  assert.equal(filtering(filter({ hiddenAgents: ['Codex'] })), true);
});

test('a session is described as people say it: when it was active, its model, colour, and tokens', () => {
  assert.deepEqual(
    [NOW, NOW + HOUR, NOW - 5 * MIN, NOW - 2 * HOUR, NOW - DAY, NOW - 2 * DAY].map((at) => lastActive(at, NOW)),
    ['now', 'now', '5m ago', '2h ago', 'yesterday', '2d ago'],
  );
  assert.deepEqual(
    [undefined, '', 'claude-opus-4-5-20251101', 'claude-sonnet-4-20250514', 'claude-haiku-4-5', 'gpt-5.1-codex'].map(
      modelText,
    ),
    ['Unknown model', 'Unknown model', 'Opus 4.5', 'Sonnet 4', 'Haiku 4.5', 'gpt-5.1-codex'],
  );
  assert.equal(modelText('claude-weird'), 'weird');
  assert.deepEqual(['Claude Code', 'Codex', 'Copilot', 'Other'].map(agentColor), ['orange', 'blue', 'purple', 'green']);
  assert.equal(sessionTotal(session('a', { tokens: { input: 7, output: 5, cached: 100 } })), 12, 'cache reads aside');
  assert.equal(isActive(session('a', { lastAt: NOW - ACTIVE_MS + 1 }), NOW), true);
  assert.equal(isActive(session('a', { lastAt: NOW - ACTIVE_MS }), NOW), false);
  assert.equal(isActive(session('a', { lastAt: undefined }), NOW), false);
});

test('a search matches every word, in any order, in the title, model, or agent', () => {
  const s = session('a', { title: 'Fix Login Bug', model: 'claude-opus-4-5-20251101', agent: 'Codex' });
  for (const query of ['', '   ', 'login', 'FIX bug', 'bug fix', 'claude-opus-4-5', 'opus 4.5', 'codex'])
    assert.equal(matches(s, query), true, query);
  assert.equal(matches(s, 'login nothing'), false);
  assert.equal(matches(session('b', { model: undefined }), 'unknown'), true);
});

test('the sessions shown follow the chips and the search, newest first or by tokens', () => {
  const ids = (sessions: OverviewAgentSession[]) => sessions.map((s) => s.id);
  const all = ai([
    session('a'),
    session('b', { agent: 'Codex', lastAt: NOW - HOUR }),
    session('c', { title: 'refactor', lastAt: NOW - 2 * MIN }),
  ]);
  assert.deepEqual(ids(shownSessions(all, NO_FILTER, NOW)), ['a', 'c', 'b']);
  assert.deepEqual(ids(shownSessions(all, filter({ hiddenAgents: ['Codex'] }), NOW)), ['a', 'c']);
  assert.deepEqual(ids(shownSessions(all, filter({ activeOnly: true }), NOW)), ['a', 'c']);
  assert.deepEqual(ids(shownSessions(all, NO_FILTER, NOW, 'refactor')), ['c']);
  const sized = ai([
    session('a', { tokens: { input: 1, output: 1, cached: 0 } }),
    session('b', { tokens: { input: 500, output: 500, cached: 0 }, lastAt: undefined }),
    session('c', { tokens: { input: 50, output: 50, cached: 0 } }),
  ]);
  assert.deepEqual(ids(shownSessions(sized, filter({ sort: 'tokens' }), NOW)), ['b', 'c', 'a']);
  assert.deepEqual(ids(shownSessions(sized, NO_FILTER, NOW)), ['a', 'c', 'b'], 'never active is oldest');
});

test('the agents named include those known only by their usage', () => {
  const all = ai([session('a', { agent: 'Copilot' })], {
    usage: { codex: { tokens: 1, limits: [] }, claude: { tokens: 1, cachedShare: 0 } },
  });
  assert.deepEqual(agentNames(all), ['Copilot', 'Claude Code', 'Codex']);
  assert.deepEqual(agentNames(ai()), []);
});

test('the chips count each agent, what they hide is named, and bars are drawn against the largest shown', () => {
  const all = ai([
    session('a'),
    session('b', { agent: 'Codex', lastAt: NOW - HOUR, tokens: { input: 900, output: 100, cached: 0 } }),
    session('c', { agent: 'Codex', lastAt: NOW - 30 * MIN }),
  ]);
  const panel = agentPanel(all, filter({ hiddenAgents: ['Codex'] }), NOW);
  assert.deepEqual(panel.chips, [
    { name: 'Claude Code', count: 1, hidden: false },
    { name: 'Codex', count: 2, hidden: true },
  ]);
  assert.deepEqual([panel.total, panel.shown, panel.active], [3, 1, 1]);
  assert.deepEqual(
    panel.agents.map((a) => a.name),
    ['Claude Code'],
  );
  assert.equal(panel.largest, 150, 'of the sessions shown');
  assert.equal(agentPanel(all, NO_FILTER, NOW).largest, 1000);
  assert.equal(agentPanel(ai(), NO_FILTER, NOW).largest, 0);
  assert.deepEqual(agentPanel(all, NO_FILTER, NOW).hidden, []);
  // The search box shows what it matches, so only what the chips hide is named.
  assert.deepEqual(agentPanel(all, filter({ activeOnly: true, hiddenAgents: ['Codex'] }), NOW, '  Session ').hidden, [
    'active only',
    'Codex hidden',
  ]);
  assert.deepEqual(agentPanel(all, filter({ hiddenAgents: ['Nobody'] }), NOW).hidden, [], 'an unknown agent');
});

test('agents are listed most recently active first, then by name', () => {
  const all = ai([
    session('a', { agent: 'Zed', lastAt: NOW - HOUR }),
    session('b', { agent: 'Alpha', lastAt: NOW - HOUR }),
    session('c', { agent: 'Mid', lastAt: NOW - MIN }),
  ]);
  assert.deepEqual(
    agentPanel(all, NO_FILTER, NOW).agents.map((a) => a.name),
    ['Mid', 'Alpha', 'Zed'],
  );
});

test("an agent with only today's usage shows without a search, and one with neither is left out", () => {
  const all = ai([], { usage: { claude: { tokens: 44_000_000, cachedShare: 0.994 } } });
  const [claude] = agentPanel(all, NO_FILTER, NOW).agents;
  assert.deepEqual(
    [claude!.name, claude!.color, claude!.use, claude!.limits, claude!.sessions.length],
    ['Claude Code', 'orange', '44.0M today · 99% cache', [], 0],
  );
  assert.equal(agentPanel(all, NO_FILTER, NOW, 'foo').agents.length, 0);
  assert.deepEqual(
    agentPanel(ai([session('a', { agent: 'Codex' })]), filter({ activeOnly: true }), NOW + DAY).agents,
    [],
  );
});

test("Codex's limits are clamped to 0–100 and coloured from 75% and 90%", () => {
  const resetsAt = NOW + HOUR;
  const limit = (usedPercent: number) => ({ window: 'w', usedPercent, resetsAt });
  const all = ai([], {
    usage: {
      codex: {
        tokens: 2500,
        limits: [
          limit(-5),
          limit(10.9),
          limit(LIMIT_WARN - 0.1),
          limit(LIMIT_WARN),
          limit(LIMIT_FULL - 0.1),
          limit(LIMIT_FULL),
          limit(150),
        ],
      },
    },
  });
  const codex = agentPanel(all, NO_FILTER, NOW).agents[0]!;
  assert.equal(codex.name, 'Codex');
  assert.equal(codex.color, 'blue');
  assert.equal(codex.use, '2.5k today');
  assert.deepEqual(
    codex.limits.map((l) => [l.percent, l.level]),
    [
      [0, 'ok'],
      [10, 'ok'],
      [74, 'ok'],
      [75, 'warn'],
      [89, 'warn'],
      [90, 'full'],
      [100, 'full'],
    ],
  );
  assert.equal(codex.limits[0]!.resetsAt, resetsAt);
  assert.equal(codex.limits[0]!.window, 'w');
});

test('the period chosen changes each line and adds its bars, and leaves the sessions alone', () => {
  const calendar = {
    today: '2026-12-20',
    spans: [
      { period: 'today' as const, from: '2026-12-20' },
      { period: 'week' as const, from: '2026-12-14' },
      { period: 'month' as const, from: '2026-12-01' },
    ],
  };
  const claude = {
    tokens: 0,
    cachedShare: 0,
    periods: { week: { tokens: 0 }, month: { tokens: 3000, cost: 5 } },
    days: [{ day: '2026-12-02', tokens: 3000, cost: 5 }],
  };
  const all = ai([session('a'), session('b', { agent: 'Copilot' })], { usage: { calendar, claude } });
  const shown = (period?: AgentFilter['period']) => agentPanel(all, filter(period && { period }), NOW);
  const lines = (panel: ReturnType<typeof shown>) => panel.agents.map((agent) => [agent.name, agent.use]);
  const month = shown();
  assert.deepEqual(month.periods, [
    { period: 'today', title: 'Today', on: false },
    { period: 'week', title: '7 days', on: false },
    { period: 'month', title: 'This month', on: true },
  ]);
  assert.deepEqual(lines(month), [
    ['Claude Code', '3.0k · this month · ≈ $5.00'],
    ['Copilot', undefined],
  ]);
  assert.equal(month.agents[0]!.bars!.days.length, 20);
  assert.equal(month.agents[1]!.bars, undefined);
  assert.deepEqual(lines(shown('week'))[0], ['Claude Code', '0 · 7 days']);
  assert.equal(shown('week').agents[0]!.bars, undefined, 'nothing used, so nothing to draw');
  assert.deepEqual(lines(shown('today'))[0], ['Claude Code', '0 today']);
  assert.equal(shown('today').agents[0]!.bars, undefined);
  assert.equal(shown('today').shown, 2);
  assert.equal(shown('30days').periods[2]!.on, true, 'a period no longer read shows the month');
  // The switch goes with the lines it changes.
  assert.deepEqual(agentPanel(all, filter({ hiddenAgents: ['Claude Code'] }), NOW).periods, []);
  assert.deepEqual(agentPanel(ai([], { usage: { claude } }), NO_FILTER, NOW).periods, []);
  assert.equal(readFilter({ period: 'week' }).period, 'week');
  assert.equal(readFilter({ period: 'year' }).period, 'month');
});

test('the folded header sums up the sessions shown and whether logs are shared', () => {
  assert.equal(agentSummary(ai(), NO_FILTER, NOW), 'not sharing');
  const sharing = { active: true, sources: 1 };
  assert.equal(agentSummary(ai([], { sharing }), NO_FILTER, NOW), 'sharing on');
  assert.equal(agentSummary(ai([session('a')], { sessionsEnabled: false }), NO_FILTER, NOW), 'not sharing');
  assert.equal(agentSummary(ai([session('a')]), NO_FILTER, NOW), '1 session · 150 · not sharing');
  const two = ai([session('a'), session('b', { agent: 'Codex', tokens: { input: 5000, output: 0, cached: 0 } })], {
    sharing,
  });
  assert.equal(agentSummary(two, NO_FILTER, NOW), '2 sessions · 5.2k · sharing on');
  assert.equal(agentSummary(two, filter({ hiddenAgents: ['Codex'] }), NOW), '1 of 2 sessions · 150 · sharing on');
  assert.equal(agentSummary(two, filter({ activeOnly: true }), NOW + DAY), 'sharing on');
});

test("a session's tokens are priced by model, Copilot's never, and the cost is summed and broken down", () => {
  const models = {
    'claude-opus-5-5': { input: 1e6, output: 1e6, cacheRead: 1e6, cacheWrite: 1e6, cacheWrite1h: 0 },
    mystery: { input: 10, output: 0 },
  };
  const costs = pricing();
  const priced = pricedSession({ ...session('a'), models }, costs);
  assert.equal('models' in priced, false, 'the tokens by model stay with the host');
  assert.deepEqual(priced.cost, { total: 29.2, input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, partial: true });
  assert.equal(pricedSession({ ...session('b', { agent: 'Copilot' }), models }, costs).cost, undefined);
  assert.equal(pricedSession({ ...session('c'), models }, pricing({ showCost: false })).cost, undefined);
  assert.equal(pricedSession({ ...session('d'), models: { mystery: { input: 9, output: 9 } } }, costs).cost, undefined);
  assert.equal(pricedSession({ ...session('e'), models }, pricing({ discount: 50 })).cost?.total, 14.6);
  assert.match(
    sessionTip(priced, NOW, 'At API prices of 2026-12-19'),
    /\nAt API prices of 2026-12-19; some of its models have no price\.$/,
  );
  const other = pricedSession({ ...session('f'), models: { 'claude-opus-5-5': { input: 1e6, output: 0 } } }, costs);
  assert.equal(agentSummary(ai([priced, other]), NO_FILTER, NOW), '2 sessions · 300 · ≈ $33 · not sharing');
  const usage = {
    claude: { tokens: 44_000_000, cachedShare: 0.5, cost: 31.4 },
    codex: { tokens: 9, limits: [], cost: 0.5 },
  };
  const agents = agentPanel(ai([], { usage }), NO_FILTER, NOW).agents;
  assert.deepEqual(
    agents.map((agent) => agent.use),
    ['44.0M today · 50% cache · ≈ $31', '9 today · ≈ $0.50'],
  );
});

test("a session's hover is its title, then a table of its usage, then where prices came from and what it does", () => {
  const cost = { total: 22.1, input: 1.65, output: 0.76, cacheRead: 6.14, cacheWrite: 13.55 };
  const busy = session('a', {
    title: 'Fix login',
    model: 'claude-opus-5-5',
    tokens: { input: 1200, output: 300, cached: 90_000 },
    cost,
    toolCalls: 1234,
    failedCalls: 2,
  });
  assert.equal(
    sessionTip(busy, NOW, 'At API prices of 2026-12-19', 'Show its run in Logs.'),
    [
      'Fix login',
      'Agent\tClaude Code',
      'Model\tOpus 5.5',
      'Tokens\t1.2k in · 300 out',
      'Cached\t90k read from cache',
      'Cost\t≈ $22',
      '\t$1.65 in · $0.76 out',
      '\t$6.14 cache reads · $14 cache writes',
      'Tool calls\t1,234 · 2 failed',
      'Active\t1m ago',
      'At API prices of 2026-12-19.',
      'Show its run in Logs.',
    ].join('\n'),
  );
  // No model, cache, cost, failures, or activity: their rows are left out, not shown empty.
  assert.equal(
    sessionTip(session('b', { lastAt: undefined }), NOW),
    ['Session b', 'Agent\tClaude Code', 'Tokens\t100 in · 50 out', 'Tool calls\t0'].join('\n'),
  );
});
