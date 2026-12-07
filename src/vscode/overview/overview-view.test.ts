import assert from 'node:assert/strict';
import test from 'node:test';
import type { ServerSummary } from '../../capture/session-registry';
import { OVERVIEW_SOURCES_MAX, overviewView, type OverviewAiInput, type OverviewInput } from './overview-view';

const server = (id: string, extra: Partial<ServerSummary> = {}): ServerSummary => ({
  id,
  label: id.toUpperCase(),
  status: 'idle',
  activeSessions: 0,
  ...extra,
});

const NOW = 1_000_000;
const ai = (extra: Partial<OverviewAiInput> = {}): OverviewAiInput => ({
  codex: { tokens: 0, limits: [] },
  claude: { tokens: 0, cachedShare: 0 },
  codexOn: false,
  claudeOn: false,
  sessionsEnabled: false,
  sessions: [],
  sharing: { active: false, sources: 0 },
  agents: [],
  now: NOW,
  ...extra,
});

const input = (extra: Partial<OverviewInput> = {}): OverviewInput => ({
  status: [],
  retained: 10,
  bytes: 100,
  maxBytes: 1000,
  errors: 2,
  servers: [],
  events: () => 0,
  connections: [],
  ai: ai(),
  ...extra,
});

test('the totals, sharing, and agents are carried over', () => {
  const view = overviewView(input({ ai: ai({ sharing: { active: true, sources: 2 }, agents: ['claude-code'] }) }));
  assert.equal(view.type, 'overview');
  assert.deepEqual([view.logs, view.errors, view.bytes, view.maxBytes], [10, 2, 100, 1000]);
  assert.deepEqual(view.ai.sharing, { active: true, sources: 2 });
  assert.deepEqual(view.ai.agents, ['claude-code']);
});

test('local sources list running ones first, keep the rail order otherwise, and count retained logs', () => {
  const counts: Record<string, number> = { a: 1, b: 2, c: 3, d: 4 };
  const view = overviewView(
    input({
      servers: [
        server('a'),
        server('b', { status: 'running', canStop: true, kind: 'process' }),
        server('c', { status: 'stopping' }),
        server('d', { status: 'exited' }),
      ],
      events: (id) => counts[id]!,
    }),
  );
  assert.deepEqual(
    view.local.map((source) => [source.id, source.running, source.events]),
    [
      ['b', true, 2],
      ['c', true, 3],
      ['a', false, 1],
      ['d', false, 4],
    ],
  );
  assert.equal(view.local[0]!.canStop, true);
  assert.equal(view.local[0]!.kind, 'process');
  assert.equal('canStop' in view.local[1]!, false);
  assert.equal('kind' in view.local[1]!, false);
});

test('connections are split from local sources and run while tailing or while their source runs', () => {
  const view = overviewView(
    input({
      servers: [
        server('local'),
        server('c1', { status: 'running', canStop: true }),
        server('c2', { status: 'running' }),
      ],
      connections: [
        { sourceId: 'c1', label: 'Loki', tailing: false },
        { sourceId: 'c2', label: 'Datadog', tailing: true },
        { sourceId: 'c3', label: 'Idle', tailing: false },
      ],
      events: (id) => (id === 'c1' ? 5 : 0),
    }),
  );
  assert.deepEqual(
    view.local.map((source) => source.id),
    ['local'],
  );
  assert.deepEqual(view.connections, [
    { id: 'c1', label: 'Loki', running: true, events: 5, canStop: true },
    { id: 'c2', label: 'Datadog', running: true, events: 0 },
    { id: 'c3', label: 'Idle', running: false, events: 0 },
  ]);
});

test('each list is capped', () => {
  const many = Array.from({ length: OVERVIEW_SOURCES_MAX + 10 }, (_, index) => `s${index}`);
  const view = overviewView(
    input({
      servers: many.map((id) => server(id)),
      connections: many.map((id) => ({ sourceId: `c-${id}`, label: id, tailing: false })),
    }),
  );
  assert.equal(view.local.length, OVERVIEW_SOURCES_MAX);
  assert.equal(view.connections.length, OVERVIEW_SOURCES_MAX);
});

test('a status line keeps its action label only', () => {
  const view = overviewView(
    input({
      status: [
        {
          area: 'Receiver',
          state: 'off',
          summary: 'Off',
          detail: 'long',
          action: { label: 'Start the receiver', command: 'logline.toggleOtlp', args: [true] },
        },
        { area: 'Memory', state: 'ok', summary: 'Fine' },
      ] as any,
    }),
  );
  assert.deepEqual(view.status, [
    { area: 'Receiver', state: 'off', summary: 'Off', action: 'Start the receiver' },
    { area: 'Memory', state: 'ok', summary: 'Fine' },
  ]);
});

test('Codex shows its fullest limit that has not reset, only while it is on', () => {
  const limit = (window: string, usedPercent: number, resetsAt: number) => ({ window, usedPercent, resetsAt, asOf: 1 });
  const codex = {
    tokens: 5,
    limits: [limit('5h', 20, NOW + 10), limit('7d', 60, NOW + 20), limit('30d', 90, NOW - 1)],
  };
  assert.deepEqual(overviewView(input({ ai: ai({ codex, codexOn: true }) })).ai.codex, {
    window: '7d',
    usedPercent: 60,
    resetsAt: NOW + 20,
  });
  const off = overviewView(input({ ai: ai({ codex }) })).ai;
  assert.equal('codex' in off, false);
  assert.equal(off.codexOn, false);
  const none = overviewView(input({ ai: ai({ codexOn: true }) })).ai;
  assert.equal('codex' in none, false);
  assert.equal(none.codexOn, true);
});

test('Codex shows its tokens of today while it is on, even when there are none', () => {
  const codex = { tokens: 5, limits: [] };
  assert.equal(overviewView(input({ ai: ai({ codex, codexOn: true }) })).ai.codexTokens, 5);
  assert.equal(overviewView(input({ ai: ai({ codexOn: true }) })).ai.codexTokens, 0);
  assert.equal('codexTokens' in overviewView(input({ ai: ai({ codex }) })).ai, false);
});

test('Copilot shows the tokens of its sessions active today, while sessions are on', () => {
  const copilot = (id: string, input: number, lastAt: number | undefined) => ({
    id,
    serverId: 'agent:copilot',
    agent: 'Copilot',
    title: id,
    tokens: { input, output: 10, cached: 1_000 },
    toolCalls: 0,
    failedCalls: 0,
    ...(lastAt === undefined ? {} : { lastAt }),
  });
  const midnight = new Date(NOW);
  midnight.setHours(0, 0, 0, 0);
  const sessions = [
    copilot('today', 100, NOW - 1),
    copilot('midnight', 200, midnight.getTime()),
    copilot('yesterday', 400, midnight.getTime() - 1),
    copilot('unknown', 800, undefined),
    { ...copilot('claude', 1_600, NOW), serverId: 'agent:claude-code', agent: 'Claude Code' },
  ];
  assert.deepEqual(overviewView(input({ ai: ai({ sessionsEnabled: true, sessions }) })).ai.copilot, {
    tokens: 320,
    sessions: 2,
  });
  assert.equal('copilot' in overviewView(input({ ai: ai({ sessions }) })).ai, false);
  const old = sessions.slice(2, 4);
  assert.equal('copilot' in overviewView(input({ ai: ai({ sessionsEnabled: true, sessions: old }) })).ai, false);
});

test('Claude Code shows its tokens while it is on, even when there are none', () => {
  assert.deepEqual(overviewView(input({ ai: ai({ claudeOn: true }) })).ai.claude, { tokens: 0, cachedShare: 0 });
  const claude = { tokens: 900, cachedShare: 0.5 };
  assert.deepEqual(overviewView(input({ ai: ai({ claudeOn: true, claude }) })).ai.claude, claude);
  assert.equal('claude' in overviewView(input({ ai: ai({ claude }) })).ai, false);
});

test('agent sessions are carried over', () => {
  const sessions = [
    {
      id: 'r1',
      serverId: 'agent:codex',
      agent: 'Codex',
      title: 'Fix it',
      tokens: { input: 1, output: 2, cached: 3 },
      toolCalls: 4,
      failedCalls: 0,
    },
  ];
  const view = overviewView(input({ ai: ai({ sessionsEnabled: true, sessions }) }));
  assert.equal(view.ai.sessionsEnabled, true);
  assert.deepEqual(view.ai.sessions, sessions);
});
