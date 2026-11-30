import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OPERATION_LIMIT, operationKey } from './analysis-requests';
import { analyzeEvents } from './log-analysis';
import type { LogEvent } from './types';

const start = Date.parse('2026-10-04T12:00:00Z');
let nextId = 0;
function request(
  path: string,
  extra: { ms?: number; status?: number; at?: number; level?: string; traceId?: string } = {},
) {
  const fields: Record<string, unknown> = { method: 'GET', path };
  if (extra.ms !== undefined) fields.durationMs = extra.ms;
  if (extra.status !== undefined) fields.status = extra.status;
  if (extra.traceId) fields.traceId = extra.traceId;
  return {
    id: ++nextId,
    level: extra.level ?? 'info',
    message: `GET ${path}`,
    raw: '',
    timestamp: '',
    timestampMs: start + (extra.at ?? nextId) * 1000,
    fields,
  } as LogEvent;
}

test('ids in paths collapse so one route is one operation', () => {
  assert.equal(operationKey('GET /orders/123'), 'GET /orders/*');
  assert.equal(operationKey('GET /orders/9f1c2d3e-0a1b-4c5d-8e9f-001122334455/items'), 'GET /orders/*/items');
  assert.equal(operationKey('GET /api/v2/orders'), 'GET /api/v2/orders');
  const result = analyzeEvents([request('/orders/1', { ms: 10 }), request('/orders/22', { ms: 30 })]);
  assert.equal(result.operations?.length, 1);
  assert.equal(result.operations![0].operation, 'GET /orders/*');
  assert.equal(result.operations![0].query, 'path:/orders/*');
});

test('an operation has its count, percentiles, errors, status mix, share, and slowest event', () => {
  const events = [
    ...[10, 20, 30, 40, 100].map((ms) => request('/a', { ms, status: 200 })),
    request('/a', { ms: 500, status: 503, traceId: 'trace-1' }),
    request('/a', { ms: 5, status: 404 }),
    request('/b', { ms: 100, level: 'error' }),
  ];
  const [a, b] = analyzeEvents(events).operations!;
  assert.equal(a.operation, 'GET /a');
  assert.equal(a.count, 7);
  assert.equal(a.errors, 1);
  assert.deepEqual(a.status, { ok: 5, client: 1, server: 1 });
  assert.equal(a.p50, 30);
  assert.equal(a.p95, 500);
  assert.equal(a.totalMs, 705);
  assert.equal(a.slowest?.traceId, 'trace-1');
  assert.equal(a.slowest?.ms, 500);
  assert.equal(a.count, 7);
  assert.equal(b.errors, 1);
  assert.ok(Math.abs(a.share + b.share - 1) < 1e-9);
  assert.ok(Math.abs(b.share - 100 / 805) < 1e-9);
});

test('operations without durations still count, and carry no percentiles', () => {
  const result = analyzeEvents([request('/x', { status: 200 }), request('/x', { status: 500 })]);
  const [x] = result.operations!;
  assert.equal(x.count, 2);
  assert.equal(x.errors, 1);
  assert.equal(x.p50, undefined);
  assert.equal(x.share, 0);
  assert.equal(x.slowest, undefined);
  assert.equal(analyzeEvents([{ ...request('/x'), message: 'plain', fields: {} }]).operations, undefined);
});

test('the most time comes first, the list is capped, and totals count what is not listed', () => {
  const events = Array.from({ length: 60 }, (_, index) => request(`/route-${index}x`, { ms: index + 1 }));
  assert.equal(analyzeEvents(events).operations!.length, 10);
  const result = analyzeEvents(events, { limits: { operations: 200 } });
  assert.equal(result.operations!.length, OPERATION_LIMIT);
  assert.equal(result.operations![0].operation, 'GET /route-59x');
  assert.equal(result.totals?.operations, OPERATION_LIMIT);
  assert.equal(analyzeEvents(events, { limits: { operations: 5 } }).totals?.operations, OPERATION_LIMIT);
});
