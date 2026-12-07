import assert from 'node:assert/strict';
import test from 'node:test';
import type { ServerSummary } from '../../capture/session-registry';
import { OVERVIEW_SOURCES_MAX, overviewView, type OverviewInput } from './overview-view';

const server = (id: string, extra: Partial<ServerSummary> = {}): ServerSummary => ({
  id,
  label: id.toUpperCase(),
  status: 'idle',
  activeSessions: 0,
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
  searches: [],
  sharing: { active: false, sources: 0 },
  agents: [],
  ...extra,
});

test('the totals, sharing, and agents are carried over', () => {
  const view = overviewView(input({ sharing: { active: true, sources: 2 }, agents: ['claude-code'] }));
  assert.equal(view.type, 'overview');
  assert.deepEqual([view.logs, view.errors, view.bytes, view.maxBytes], [10, 2, 100, 1000]);
  assert.deepEqual(view.sharing, { active: true, sources: 2 });
  assert.deepEqual(view.agents, ['claude-code']);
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

test('saved searches keep only their id, name, and query', () => {
  const view = overviewView(
    input({
      searches: [{ id: 's', name: 'Slow', query: 'slow', levels: ['warn'], serverId: 'x', createdAt: 1 } as any],
    }),
  );
  assert.deepEqual(view.searches, [{ id: 's', name: 'Slow', query: 'slow' }]);
});

test('a watched search carries its new matches, and an unwatched one never does', () => {
  const view = overviewView(
    input({
      searches: [
        { id: 'w', name: 'Watched', query: 'a', watch: true },
        { id: 'q', name: 'Quiet', query: 'b', watch: true },
        { id: 'u', name: 'Unwatched', query: 'c' },
      ],
      matched: (id) => (id === 'q' ? 0 : 4),
    }),
  );
  assert.deepEqual(view.searches, [
    { id: 'w', name: 'Watched', query: 'a', watch: true, matched: 4 },
    { id: 'q', name: 'Quiet', query: 'b', watch: true },
    { id: 'u', name: 'Unwatched', query: 'c' },
  ]);
  const without = overviewView(input({ searches: [{ id: 'w', name: 'W', query: 'a', watch: true }] }));
  assert.deepEqual(without.searches, [{ id: 'w', name: 'W', query: 'a', watch: true }]);
});
