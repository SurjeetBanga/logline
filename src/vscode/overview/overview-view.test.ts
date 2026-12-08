import assert from 'node:assert/strict';
import test from 'node:test';
import type { ServerSummary } from '../../capture/session-registry';
import type { OverviewAi } from '../../protocol/overview';
import { SLOW_MS, type RecentRequest } from '../../core/recent-requests';
import {
  OVERVIEW_ERROR_GROUPS,
  OVERVIEW_REQUESTS_RECENT,
  OVERVIEW_SOURCES_MAX,
  overviewRequests,
  overviewView,
  type OverviewInput,
} from './overview-view';

const server = (id: string, extra: Partial<ServerSummary> = {}): ServerSummary => ({
  id,
  label: id.toUpperCase(),
  status: 'idle',
  activeSessions: 0,
  ...extra,
});

const ai = (extra: Partial<OverviewAi> = {}): OverviewAi => ({
  sessionsEnabled: false,
  sessions: [],
  sharing: { active: false, sources: 0 },
  agents: [],
  ...extra,
});

const input = (extra: Partial<OverviewInput> = {}): OverviewInput => ({
  status: [],
  retained: 10,
  bytes: 100,
  maxBytes: 1000,
  errors: 2,
  errorGroups: [],
  servers: [],
  events: () => 0,
  connections: [],
  run: { runs: [], runnables: [] },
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

test('the largest error groups are listed, with how many there are in all', () => {
  const group = (n: number) => ({
    key: `k${n}`,
    message: `Error ${n}`,
    count: 10 - n,
    sampleIds: [n],
    trend: [1, 2],
    query: `"Error ${n}"`,
    ...(n === 0 ? { location: 'src/a.ts:3', isNew: true } : {}),
  });
  const view = overviewView(input({ errorGroups: [0, 1, 2, 3, 4].map(group) }));
  assert.equal(view.errorGroups.length, OVERVIEW_ERROR_GROUPS);
  assert.equal(view.errorGroupCount, 5);
  assert.deepEqual(view.errorGroups[0], {
    key: 'k0',
    message: 'Error 0',
    count: 10,
    location: 'src/a.ts:3',
    isNew: true,
  });
  assert.deepEqual(view.errorGroups[1], { key: 'k1', message: 'Error 1', count: 9 });
});

test('agent sessions are left out of the sources: AI usage lists them', () => {
  const view = overviewView(
    input({ servers: [server('agent:claude-code', { kind: 'agent' }), server('npm', { kind: 'process' })] }),
  );
  assert.deepEqual(
    view.local.map((source) => source.id),
    ['npm'],
  );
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

const served = (operation: string, extra: Partial<RecentRequest> = {}): RecentRequest => ({
  operation,
  count: 1,
  errors: 0,
  at: 0,
  eventId: 1,
  ...extra,
});

test('the requests are counted, newest first, with only what the logs had', () => {
  const view = overviewRequests([
    served('GET /a', { count: 3, status: 200, ms: 40, slowestMs: 40, traceId: 't' }),
    served('GET /b'),
  ]);
  assert.deepEqual(view, {
    list: [
      { operation: 'GET /a', count: 3, status: 200, ms: 40, failed: false, slow: false, trace: true },
      { operation: 'GET /b', count: 1, failed: false, slow: false, trace: false },
    ],
    total: 2,
    failed: 0,
    slow: 0,
  });
  assert.equal('status' in view.list[1], false);
  assert.equal('ms' in view.list[1], false);
});

test('a request is failed or slow by its status, errors, or slowest duration', () => {
  const view = overviewRequests([
    served('GET /a', { status: 500 }),
    served('GET /b', { errors: 1 }),
    served('GET /c', { ms: 5, slowestMs: SLOW_MS }),
  ]);
  assert.deepEqual(
    view.list.map((item) => [item.failed, item.slow]),
    [
      [true, false],
      [true, false],
      [false, true],
    ],
  );
  assert.equal(view.failed, 2);
  assert.equal(view.slow, 1);
});

test('the newest requests are listed, and every failed or slow one beyond them', () => {
  const list = Array.from({ length: OVERVIEW_REQUESTS_RECENT + 10 }, (_, i) => served(`GET /r${i}`));
  list[OVERVIEW_REQUESTS_RECENT + 2] = served('GET /late-failed', { status: 502 });
  list[OVERVIEW_REQUESTS_RECENT + 5] = served('GET /late-slow', { slowestMs: 5000 });
  const view = overviewRequests(list);
  assert.equal(view.total, OVERVIEW_REQUESTS_RECENT + 10);
  assert.equal(view.list.length, OVERVIEW_REQUESTS_RECENT + 2);
  assert.deepEqual(
    view.list.slice(OVERVIEW_REQUESTS_RECENT).map((item) => item.operation),
    ['GET /late-failed', 'GET /late-slow'],
  );
  assert.equal(view.failed, 1);
  assert.equal(view.slow, 1);
  assert.deepEqual(overviewRequests([]), { list: [], total: 0, failed: 0, slow: 0 });
});

test('the view has no requests unless it is given them', () => {
  assert.deepEqual(overviewView(input()).requests, { list: [], total: 0, failed: 0, slow: 0 });
  const requests = overviewRequests([served('GET /a')]);
  assert.equal(overviewView(input({ requests })).requests, requests);
});
