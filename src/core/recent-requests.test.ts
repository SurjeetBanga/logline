import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LogStore } from './log-store';
import {
  RECENT_OPERATIONS_MAX,
  RecentRequests,
  SLOW_MS,
  accessLine,
  failed,
  slow,
  type RecentRequest,
} from './recent-requests';
import type { LogEvent } from './types';

let nextId = 0;
function request(
  path: string,
  extra: { ms?: number; status?: number; level?: string; traceId?: string; at?: number; method?: string } = {},
): LogEvent {
  const fields: Record<string, unknown> = { method: extra.method ?? 'GET', path };
  if (extra.ms !== undefined) fields.durationMs = extra.ms;
  if (extra.status !== undefined) fields.statusCode = extra.status;
  if (extra.traceId !== undefined) fields.traceId = extra.traceId;
  return {
    id: ++nextId,
    level: extra.level ?? 'info',
    message: `${extra.method ?? 'GET'} ${path}`,
    raw: '',
    timestamp: '',
    timestampMs: extra.at ?? 1_000_000 + nextId,
    fields,
  } as LogEvent;
}

const plain = (message: string): LogEvent =>
  ({ id: ++nextId, level: 'info', message, raw: '', timestamp: '', timestampMs: 5 }) as LogEvent;

test('events that name no request are skipped', () => {
  const requests = new RecentRequests();
  requests.add(plain('server started'));
  requests.add(plain('listening on port 3000'));
  assert.equal(requests.size, 0);
  assert.deepEqual(requests.list(), []);
});

test("an agent's session is not the app: the paths and requests it quotes are skipped", () => {
  const requests = new RecentRequests();
  requests.add({ ...plain('GET /orders/1 200 12ms'), serverId: 'agent:claude-code' });
  requests.add({ ...request('/new'), serverId: 'agent:codex' });
  assert.equal(requests.size, 0);
  // An app's own log that happens to carry `kind: agent`, as a user-agent service's might, is still the app's.
  requests.add({
    ...request('/checkout'),
    serverId: 'cmd:1',
    fields: { method: 'GET', path: '/checkout', kind: 'agent' },
  });
  assert.equal(requests.size, 1);
});

test('a request named only in its message is read', () => {
  const requests = new RecentRequests();
  requests.add(plain('GET /orders/1 200 12ms'));
  assert.equal(requests.list()[0].operation, 'GET /orders/*');
});

test('requests to the same route with different ids are one operation', () => {
  const requests = new RecentRequests();
  requests.add(request('/orders/1'));
  requests.add(request('/orders/2'));
  requests.add(request('/orders/2', { method: 'POST' }));
  assert.equal(requests.size, 2);
  assert.equal(requests.find('GET /orders/*')?.count, 2);
  assert.equal(requests.find('POST /orders/*')?.count, 1);
  assert.equal(requests.find('GET /orders/1'), undefined);
});

test('an operation counts its errors by level or by a status of 500 or more', () => {
  const requests = new RecentRequests();
  requests.add(request('/a', { status: 200 }));
  requests.add(request('/a', { status: 503 }));
  requests.add(request('/a', { level: 'error' }));
  requests.add(request('/a', { status: 404 }));
  const a = requests.find('GET /a')!;
  assert.equal(a.count, 4);
  assert.equal(a.errors, 2);
});

test('an operation keeps its newest status, duration, trace, and event, and its slowest duration', () => {
  const requests = new RecentRequests();
  const first = request('/a', { status: 500, ms: 900, traceId: 't1', at: 10 });
  const last = request('/a', { status: 200, ms: 40, traceId: 't2', at: 20 });
  requests.add(first);
  requests.add(last);
  const a = requests.find('GET /a')!;
  assert.equal(a.status, 200);
  assert.equal(a.ms, 40);
  assert.equal(a.slowestMs, 900);
  assert.equal(a.traceId, 't2');
  assert.equal(a.eventId, last.id);
  assert.equal(a.at, 20);
});

test('an event without a status, duration, or trace leaves those out', () => {
  const requests = new RecentRequests();
  requests.add(request('/a'));
  const a = requests.find('GET /a')!;
  assert.equal('status' in a, false);
  assert.equal('ms' in a, false);
  assert.equal('slowestMs' in a, false);
  assert.equal('traceId' in a, false);
  requests.add(request('/a', { ms: 70 }));
  assert.equal(requests.find('GET /a')?.slowestMs, 70);
  requests.add(request('/a'));
  assert.equal(requests.find('GET /a')?.slowestMs, 70, 'the slowest survives an event with no duration');
});

test('an event without a timestamp is dated now', () => {
  const requests = new RecentRequests();
  const event = request('/a');
  delete event.timestampMs;
  const before = Date.now();
  requests.add(event);
  assert.ok(requests.find('GET /a')!.at >= before);
});

test('the list is most recently served first, and serving an older operation again moves it up', () => {
  const requests = new RecentRequests();
  requests.add(request('/a'));
  requests.add(request('/b'));
  requests.add(request('/c'));
  assert.deepEqual(
    requests.list().map((item) => item.operation),
    ['GET /c', 'GET /b', 'GET /a'],
  );
  requests.add(request('/a'));
  assert.deepEqual(
    requests.list().map((item) => item.operation),
    ['GET /a', 'GET /c', 'GET /b'],
  );
  assert.equal(requests.size, 3);
});

// A different word for each number, so no two paths are the same route.
const word = (n: number) =>
  String.fromCharCode(103 + (n % 20), 103 + (Math.floor(n / 20) % 20), 103 + Math.floor(n / 400));

test('the least recently served operation is dropped past the cap', () => {
  const requests = new RecentRequests();
  requests.add(request('/oldest'));
  for (let i = 0; i < RECENT_OPERATIONS_MAX - 1; i++) requests.add(request(`/${word(i)}`));
  assert.equal(requests.size, RECENT_OPERATIONS_MAX);
  assert.ok(requests.find('GET /oldest'));
  requests.add(request('/one-more'));
  assert.equal(requests.size, RECENT_OPERATIONS_MAX);
  assert.equal(requests.find('GET /oldest'), undefined);
  assert.ok(requests.find('GET /one-more'));
});

test('clear forgets every operation', () => {
  const requests = new RecentRequests();
  requests.add(request('/a'));
  requests.clear();
  assert.equal(requests.size, 0);
  assert.deepEqual(requests.list(), []);
});

test('catchUp reads only the events the store took since the last call, oldest first', () => {
  const store = new LogStore();
  const requests = new RecentRequests();
  store.add(request('/a', { status: 200 }));
  store.add(request('/b', { status: 200 }));
  requests.catchUp(store);
  assert.deepEqual(
    requests.list().map((item) => item.operation),
    ['GET /b', 'GET /a'],
  );
  requests.catchUp(store);
  assert.equal(requests.find('GET /a')?.count, 1, 'nothing new is read again');
  store.add(request('/a', { status: 500 }));
  store.add(plain('no request here'));
  requests.catchUp(store);
  assert.equal(requests.find('GET /a')?.count, 2);
  assert.equal(requests.find('GET /a')?.status, 500);
  assert.equal(requests.list()[0].operation, 'GET /a');
  assert.equal(requests.size, 2);
});

test('catchUp starts again after the store is cleared', () => {
  const store = new LogStore();
  const requests = new RecentRequests();
  store.add(request('/a'));
  store.add(request('/a'));
  requests.catchUp(store);
  store.clear();
  requests.catchUp(store);
  assert.equal(requests.size, 0);
  store.add(request('/b'));
  requests.catchUp(store);
  assert.deepEqual(
    requests.list().map((item) => [item.operation, item.count]),
    [['GET /b', 1]],
  );
});

test('events too large to keep are not counted, and the ones after them are read once', () => {
  const store = new LogStore(100, 2000);
  const requests = new RecentRequests();
  store.add(request('/a'));
  requests.catchUp(store);
  const huge = request('/big');
  huge.message = 'x'.repeat(5000);
  store.add(huge);
  assert.equal(store.stats().discarded, 1);
  store.add(request('/b'));
  requests.catchUp(store);
  assert.deepEqual(
    requests.list().map((item) => [item.operation, item.count]),
    [
      ['GET /b', 1],
      ['GET /a', 1],
    ],
  );
  requests.catchUp(store);
  assert.equal(requests.find('GET /b')?.count, 1);
});

test('when more events arrived than the store kept, the retained ones are read', () => {
  const store = new LogStore(3);
  const requests = new RecentRequests();
  for (const path of ['/a', '/b', '/c', '/d', '/e']) store.add(request(path));
  requests.catchUp(store);
  assert.deepEqual(
    requests.list().map((item) => item.operation),
    ['GET /e', 'GET /d', 'GET /c'],
  );
  store.add(request('/fox'));
  requests.catchUp(store);
  assert.equal(requests.list()[0].operation, 'GET /fox');
  assert.equal(requests.find('GET /c')?.count, 1, 'events that left the store are not read twice');
});

test('failed is a 500 status or any logged error, and slow is a duration of a second or more', () => {
  const base: RecentRequest = { operation: 'GET /a', count: 1, errors: 0, at: 0, eventId: 1 };
  assert.equal(failed(base), false);
  assert.equal(failed({ ...base, status: 404 }), false);
  assert.equal(failed({ ...base, status: 500 }), true);
  assert.equal(failed({ ...base, status: 200, errors: 1 }), true);
  assert.equal(slow(base), false);
  assert.equal(slow({ ...base, slowestMs: SLOW_MS - 1 }), false);
  assert.equal(slow({ ...base, slowestMs: SLOW_MS }), true);
});

test('an access line gives its status and duration', () => {
  assert.deepEqual(accessLine('GET /orders/123 200 12.345 ms - 13'), { status: 200, ms: 12.345 });
  assert.deepEqual(accessLine(' GET /api/x 200 in 34ms'), { status: 200, ms: 34 });
  assert.deepEqual(accessLine('"GET /orders/1 HTTP/1.1" 500 12'), { status: 500 });
  assert.deepEqual(accessLine('POST /api/checkout 502 1.2s'), { status: 502, ms: 1200 });
  for (const none of ['GET /health', 'took 200 ms', '', undefined]) assert.deepEqual(accessLine(none), {});
});

test('a request named only by its message takes its status and duration from the line', () => {
  const requests = new RecentRequests();
  requests.add(plain('GET /orders/1 500 3ms'));
  const orders = requests.find('GET /orders/*')!;
  assert.equal(orders.status, 500);
  assert.equal(orders.ms, 3);
  assert.equal(orders.errors, 1);
  assert.equal(failed(orders), true);
});

test('fields win over the message, and each is read from the line only when its field is missing', () => {
  const requests = new RecentRequests();
  const event = request('/a', { status: 200, ms: 5 });
  event.message = 'GET /a 503 900ms';
  requests.add(event);
  assert.equal(requests.find('GET /a')?.status, 200);
  assert.equal(requests.find('GET /a')?.ms, 5);
  const partial = request('/b', { status: 404 });
  partial.message = 'GET /b 200 40ms';
  requests.add(partial);
  assert.equal(requests.find('GET /b')?.status, 404);
  assert.equal(requests.find('GET /b')?.ms, 40);
});

test('catchUp keeps reading after the store is full and is evicting its oldest events', () => {
  const store = new LogStore(3);
  const requests = new RecentRequests();
  for (const path of ['/a', '/b', '/c']) store.add(request(path));
  requests.catchUp(store);
  for (const path of ['/d', '/e']) store.add(request(path));
  requests.catchUp(store);
  store.add(request('/fox'));
  requests.catchUp(store);
  assert.deepEqual(
    requests.list().map((item) => [item.operation, item.count]),
    [
      ['GET /fox', 1],
      ['GET /e', 1],
      ['GET /d', 1],
      ['GET /c', 1],
      ['GET /b', 1],
      ['GET /a', 1],
    ],
  );
});
