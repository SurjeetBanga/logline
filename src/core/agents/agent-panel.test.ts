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
  ageText,
  filtering,
  isActive,
  lastActive,
  matches,
  modelText,
  readFilter,
  sessionTotal,
  shortCount,
  shownSessions,
  type AgentFilter,
} from './agent-panel';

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

test('readFilter returns defaults for garbage', () => {
  for (const value of [undefined, null, 'x', 5, true]) assert.deepEqual(readFilter(value), NO_FILTER);
});

test('readFilter keeps valid parts of a partial filter', () => {
  assert.deepEqual(readFilter({ sort: 'tokens' }), { hiddenAgents: [], activeOnly: false, sort: 'tokens' });
  assert.deepEqual(readFilter({ activeOnly: true }), { hiddenAgents: [], activeOnly: true, sort: 'recent' });
  assert.deepEqual(readFilter({ hiddenAgents: ['Codex', 3, null] }).hiddenAgents, ['Codex']);
});

test('readFilter rejects wrong types and drops unknown keys', () => {
  const read = readFilter({ hiddenAgents: 'Codex', activeOnly: 'yes', sort: 'bogus', hiddenModels: ['x'] });
  assert.deepEqual(read, NO_FILTER);
  assert.deepEqual(Object.keys(readFilter({ hiddenModels: ['x'] })).sort(), ['activeOnly', 'hiddenAgents', 'sort']);
});

test('filtering ignores the sort', () => {
  assert.equal(filtering(NO_FILTER), false);
  assert.equal(filtering(filter({ sort: 'tokens' })), false);
  assert.equal(filtering(filter({ activeOnly: true })), true);
  assert.equal(filtering(filter({ hiddenAgents: ['Codex'] })), true);
});

test('shortCount', () => {
  assert.equal(shortCount(0), '0');
  assert.equal(shortCount(128), '128');
  assert.equal(shortCount(999.6), '1000');
  assert.equal(shortCount(1200), '1.2k');
  assert.equal(shortCount(9999), '10.0k');
  assert.equal(shortCount(48_000), '48k');
  assert.equal(shortCount(3_900_000), '3.9M');
});

test('ageText', () => {
  assert.equal(ageText(NOW, NOW), 'now');
  assert.equal(ageText(NOW - 59_999, NOW), 'now');
  assert.equal(ageText(NOW - MIN, NOW), '1m');
  assert.equal(ageText(NOW - 59 * MIN, NOW), '59m');
  assert.equal(ageText(NOW - HOUR, NOW), '1h');
  assert.equal(ageText(NOW - 23 * HOUR, NOW), '23h');
  assert.equal(ageText(NOW - DAY, NOW), '1d');
  assert.equal(ageText(NOW - 3 * DAY - HOUR, NOW), '3d');
  assert.equal(ageText(NOW + HOUR, NOW), 'now');
});

test('lastActive', () => {
  assert.equal(lastActive(NOW, NOW), 'now');
  assert.equal(lastActive(NOW + HOUR, NOW), 'now');
  assert.equal(lastActive(NOW - 5 * MIN, NOW), '5m ago');
  assert.equal(lastActive(NOW - 2 * HOUR, NOW), '2h ago');
  assert.equal(lastActive(NOW - DAY, NOW), 'yesterday');
  assert.equal(lastActive(NOW - 2 * DAY, NOW), '2d ago');
  assert.equal(lastActive(NOW - 5 * DAY, NOW), '5d ago');
});

test('modelText', () => {
  assert.equal(modelText(undefined), 'Unknown model');
  assert.equal(modelText(''), 'Unknown model');
  assert.equal(modelText('claude-opus-4-5-20251101'), 'Opus 4.5');
  assert.equal(modelText('claude-sonnet-4-20250514'), 'Sonnet 4');
  assert.equal(modelText('claude-haiku-4-5'), 'Haiku 4.5');
  assert.equal(modelText('gpt-5.1-codex'), 'gpt-5.1-codex');
  assert.equal(modelText('claude-weird'), 'weird');
});

test('agentColor', () => {
  assert.equal(agentColor('Claude Code'), 'orange');
  assert.equal(agentColor('Codex'), 'blue');
  assert.equal(agentColor('Copilot'), 'purple');
  assert.equal(agentColor('Other'), 'green');
});

test('sessionTotal and isActive', () => {
  assert.equal(sessionTotal(session('a', { tokens: { input: 7, output: 5, cached: 100 } })), 12);
  assert.equal(isActive(session('a', { lastAt: NOW - ACTIVE_MS + 1 }), NOW), true);
  assert.equal(isActive(session('a', { lastAt: NOW - ACTIVE_MS }), NOW), false);
  assert.equal(isActive(session('a', { lastAt: undefined }), NOW), false);
});

test('matches', () => {
  const s = session('a', { title: 'Fix Login Bug', model: 'claude-opus-4-5-20251101', agent: 'Codex' });
  assert.equal(matches(s, ''), true);
  assert.equal(matches(s, '   '), true);
  assert.equal(matches(s, 'login'), true);
  assert.equal(matches(s, 'FIX bug'), true);
  assert.equal(matches(s, 'bug fix'), true);
  assert.equal(matches(s, 'login nothing'), false);
  assert.equal(matches(s, 'claude-opus-4-5'), true);
  assert.equal(matches(s, 'opus 4.5'), true);
  assert.equal(matches(s, 'codex'), true);
  assert.equal(matches(session('b', { model: undefined }), 'unknown'), true);
});

test('shownSessions hides agents, filters active, and searches', () => {
  const all = ai([
    session('a'),
    session('b', { agent: 'Codex', lastAt: NOW - HOUR }),
    session('c', { title: 'refactor', lastAt: NOW - 2 * MIN }),
  ]);
  assert.deepEqual(
    shownSessions(all, NO_FILTER, NOW).map((s) => s.id),
    ['a', 'c', 'b'],
  );
  assert.deepEqual(
    shownSessions(all, filter({ hiddenAgents: ['Codex'] }), NOW).map((s) => s.id),
    ['a', 'c'],
  );
  assert.deepEqual(
    shownSessions(all, filter({ activeOnly: true }), NOW).map((s) => s.id),
    ['a', 'c'],
  );
  assert.deepEqual(
    shownSessions(all, NO_FILTER, NOW, 'refactor').map((s) => s.id),
    ['c'],
  );
});

test('shownSessions sorts by tokens and treats a missing lastAt as oldest', () => {
  const all = ai([
    session('a', { tokens: { input: 1, output: 1, cached: 0 } }),
    session('b', { tokens: { input: 500, output: 500, cached: 0 }, lastAt: undefined }),
    session('c', { tokens: { input: 50, output: 50, cached: 0 } }),
  ]);
  assert.deepEqual(
    shownSessions(all, filter({ sort: 'tokens' }), NOW).map((s) => s.id),
    ['b', 'c', 'a'],
  );
  assert.deepEqual(
    shownSessions(all, NO_FILTER, NOW).map((s) => s.id),
    ['a', 'c', 'b'],
  );
});

test('agentNames includes agents known only by usage', () => {
  const all = ai([session('a', { agent: 'Copilot' })], {
    usage: { codex: { tokens: 1, limits: [] }, claude: { tokens: 1, cachedShare: 0 } },
  });
  assert.deepEqual(agentNames(all), ['Copilot', 'Claude Code', 'Codex']);
  assert.deepEqual(agentNames(ai()), []);
});

test('agentPanel builds chips, counts, and active total', () => {
  const all = ai([
    session('a'),
    session('b', { agent: 'Codex', lastAt: NOW - HOUR }),
    session('c', { agent: 'Codex', lastAt: NOW - 30 * MIN }),
  ]);
  const panel = agentPanel(all, filter({ hiddenAgents: ['Codex'] }), NOW);
  assert.deepEqual(panel.chips, [
    { name: 'Claude Code', count: 1, hidden: false },
    { name: 'Codex', count: 2, hidden: true },
  ]);
  assert.equal(panel.total, 3);
  assert.equal(panel.shown, 1);
  assert.equal(panel.active, 1);
  assert.deepEqual(
    panel.agents.map((a) => a.name),
    ['Claude Code'],
  );
});

test('agentPanel hidden parts', () => {
  const all = ai([session('a'), session('b', { agent: 'Codex' })]);
  assert.deepEqual(agentPanel(all, NO_FILTER, NOW).hidden, []);
  // The search box shows what it matches, so only what the chips hide is named.
  assert.deepEqual(agentPanel(all, filter({ activeOnly: true, hiddenAgents: ['Codex'] }), NOW, '  Session ').hidden, [
    'active only',
    'Codex hidden',
  ]);
  // an agent the view does not know is not reported
  assert.deepEqual(agentPanel(all, filter({ hiddenAgents: ['Nobody'] }), NOW).hidden, []);
});

test('agentPanel orders agents most recent first, then by name', () => {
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

test('agentPanel shows a usage-only agent without a query but not with one', () => {
  const all = ai([], { usage: { claude: { tokens: 44_000_000, cachedShare: 0.994 } } });
  const panel = agentPanel(all, NO_FILTER, NOW);
  assert.equal(panel.agents.length, 1);
  assert.equal(panel.agents[0]!.name, 'Claude Code');
  assert.equal(panel.agents[0]!.color, 'orange');
  assert.equal(panel.agents[0]!.today, '44.0M today · 99% cache');
  assert.deepEqual(panel.agents[0]!.limits, []);
  assert.equal(panel.agents[0]!.sessions.length, 0);
  assert.equal(agentPanel(all, NO_FILTER, NOW, 'foo').agents.length, 0);
});

test('agentPanel skips an agent with neither sessions nor today usage', () => {
  const all = ai([session('a', { agent: 'Codex' })]);
  const panel = agentPanel(all, filter({ activeOnly: true }), NOW + DAY);
  assert.deepEqual(panel.agents, []);
});

test('agentPanel codex limits clamp and level', () => {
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
  assert.equal(codex.today, '2.5k today');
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

test('agentPanel largest is over the shown sessions', () => {
  const big = session('big', { agent: 'Codex', tokens: { input: 900, output: 100, cached: 0 } });
  const all = ai([session('a'), big]);
  assert.equal(agentPanel(all, NO_FILTER, NOW).largest, 1000);
  assert.equal(agentPanel(all, filter({ hiddenAgents: ['Codex'] }), NOW).largest, 150);
  assert.equal(agentPanel(ai(), NO_FILTER, NOW).largest, 0);
});

test('agentSummary', () => {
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
