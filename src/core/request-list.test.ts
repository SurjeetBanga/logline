import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LogStore } from './log-store';
import { RequestIndex, REQUESTS_KEPT } from './request-list';
import type { TraceSummary } from './otel/traces';
import type { LogEvent } from './types';

let nextId = 0;
function log(message: string, fields: Record<string, string | number> = {}, extra: Partial<LogEvent> = {}): LogEvent {
  const id = ++nextId;
  return { id, level: 'info', message, timestampMs: 1_000_000 + id * 10, fields, server: 'api', ...extra };
}

function indexOf(...events: LogEvent[]): RequestIndex {
  const index = new RequestIndex();
  for (const event of events) index.add(event);
  return index;
}

test('plain access lines are requests of their operation, with the status and duration their text gives', () => {
  const index = indexOf(
    log('GET /orders/1 200 12 ms'),
    log('server listening on 3000'),
    log('GET /orders/2 500 40 ms'),
    log('POST /checkout 201 90 ms'),
  );
  const list = index.list();
  assert.deepEqual(
    list.operations.map((stat) => [stat.operation, stat.count, stat.errors, stat.p50]),
    [
      ['POST /checkout', 1, 0, 90],
      ['GET /orders/*', 2, 1, 40],
    ],
  );
  assert.equal(list.total, 3, 'the line that names no request is not one');
  assert.deepEqual(
    list.requests.map((request) => [request.name, request.status, request.durationMs, request.logs]),
    [
      ['POST /checkout', 201, 90, 1],
      ['GET /orders/*', 500, 40, 1],
      ['GET /orders/*', 200, 12, 1],
    ],
    'newest first',
  );
  assert.equal(list.requests[0].eventId, nextId);
  assert.equal(list.requests[0].requestId, undefined);
  const orders = index.list({ operation: 'GET /orders/*' });
  assert.equal(orders.total, 2);
  assert.deepEqual(
    orders.requests.map((request) => request.status),
    [500, 200],
  );
  assert.equal(orders.operations.length, 2, 'choosing an operation keeps every operation in the table');
});

test('logs that share a request id are one request, counted once under the operation one of them names', () => {
  const index = indexOf(
    log('POST /checkout started', { requestId: 'req_1' }),
    log('Authorizing card', { requestId: 'req_1' }, { server: 'payments' }),
    log('card declined', { request_id: 'req_1' }, { level: 'error' }),
    log('POST /checkout completed', { requestId: 'req_1', method: 'POST', path: '/checkout', statusCode: 402 }),
    log('POST /checkout started', { requestId: 'req_2' }),
    log('POST /checkout completed', { requestId: 'req_2', statusCode: 200, durationMs: 31 }),
  );
  const list = index.list();
  assert.deepEqual(
    list.operations.map((stat) => [stat.operation, stat.count, stat.errors]),
    [['POST /checkout', 2, 1]],
  );
  const [second, first] = list.requests;
  assert.equal(first.requestId, 'req_1');
  assert.equal(first.logs, 4);
  assert.equal(first.errors, 1);
  assert.equal(first.status, 402);
  assert.equal(first.durationMs, 30, 'without a duration, how long its logs spanned');
  assert.deepEqual(first.services, ['api', 'payments']);
  assert.equal(second.requestId, 'req_2');
  assert.equal(second.durationMs, 31, 'a duration a log gives');
  assert.equal(second.traceId, undefined);
});

test('every request listed can be opened: by an id the panel can ask for, else by its log', () => {
  const index = indexOf(
    log('GET /a', { requestId: 'req#42 a' }),
    log('GET /b', { requestId: 'x'.repeat(257), method: 'GET', path: '/b' }),
    log('GET /c', { traceId: 'Root=1-abc', method: 'GET', path: '/c' }),
  );
  const listed = index.list().requests;
  const first = listed.at(-1)!.eventId!;
  assert.deepEqual(
    listed.map(({ traceId, requestId, eventId }) => [traceId, requestId, eventId! - first]),
    [
      [undefined, undefined, 2],
      [undefined, undefined, 1],
      [undefined, 'req#42 a', 0],
    ],
  );
});

test('a trace id groups logs ahead of a request id, and spans fill in the trace', () => {
  const index = indexOf(
    log('GET /cart', { traceId: 'ABC', requestId: 'r1' }),
    log('cart loaded', { trace_id: 'abc' }),
    log('GET /cart (12 ms)', { traceId: 'abc', kind: 'span', durationMs: 12, path: '/cart', method: 'GET' }),
  );
  const spans: TraceSummary[] = [
    {
      traceId: 'abc',
      name: 'GET /cart',
      service: 'web',
      services: ['web', 'api'],
      startMs: 5,
      durationMs: 14,
      spans: 3,
      logs: 0,
      errors: 1,
    },
    {
      traceId: 'def',
      name: 'GET /orders/{id}',
      service: 'web',
      services: ['web'],
      startMs: 2_000_000,
      durationMs: 8,
      spans: 2,
      logs: 0,
      errors: 0,
    },
    {
      traceId: 'f00',
      name: 'process job',
      service: 'worker',
      services: ['worker'],
      startMs: 1,
      durationMs: 3,
      spans: 1,
      logs: 0,
      errors: 0,
    },
  ];
  const list = index.list({ spanTraces: spans });
  assert.equal(list.withSpans, 3);
  assert.deepEqual(
    list.requests.map((request) => [request.traceId, request.name, request.logs, request.spans]),
    [
      ['def', 'GET /orders/{id}', 0, 2],
      ['abc', 'GET /cart', 2, 3],
      ['f00', 'process job', 0, 1],
    ],
    'a span row is not a log, and a trace with no logs is listed by its root span',
  );
  const cart = list.requests[1];
  assert.equal(cart.durationMs, 14, 'the spans give the duration');
  assert.equal(cart.errors, 1);
  assert.deepEqual(cart.services, ['web', 'api']);
  assert.deepEqual(
    list.operations.map((stat) => stat.operation),
    ['GET /cart', 'GET /orders/{id}'],
    'a root span that names no request has no operation',
  );
});

test('the index reads only new events, forgets requests the store evicted, and starts again after a removal', () => {
  const store = new LogStore(4);
  const index = new RequestIndex();
  for (let i = 0; i < 3; i++) store.add(log(`GET /a/${i} 200 1 ms`));
  index.catchUp(store);
  assert.equal(index.list().total, 3);
  store.add(log('GET /b 200 1 ms'));
  store.add(log('GET /b 200 1 ms'));
  index.catchUp(store);
  assert.deepEqual(
    index.list().operations.map((stat) => [stat.operation, stat.count]),
    [
      ['GET /a/*', 2],
      ['GET /b', 2],
    ],
    'the first request left the store with its log',
  );
  index.catchUp(store, 1);
  assert.equal(index.list().total, 4, 'a new generation reads what the store retains again');
  store.clear();
  index.catchUp(store, 1);
  assert.equal(index.size, 0);
});

test('the index keeps a bounded number of requests, and lists a bounded number', () => {
  const index = new RequestIndex();
  for (let i = 0; i < REQUESTS_KEPT + 10; i++) index.add(log('GET /x 200 1 ms'));
  assert.equal(index.size, REQUESTS_KEPT);
  const list = index.list({ limit: 100 });
  assert.equal(list.requests.length, 100);
  assert.equal(list.total, REQUESTS_KEPT);
});

test("an agent session's quoted requests are not the app's", () => {
  const index = indexOf(log('GET /orders/1 200 3 ms', {}, { serverId: 'agent:claude' }));
  assert.equal(index.list().total, 0);
});
