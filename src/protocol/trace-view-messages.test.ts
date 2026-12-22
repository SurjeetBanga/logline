import assert from 'node:assert/strict';
import test from 'node:test';
import { parseViewRequest } from './messages';
import { parseTraceViewRequest } from './trace-view-messages';

test('a service map request keeps only a filter it can use', () => {
  assert.deepEqual(parseViewRequest({ type: 'serviceMap' }), { type: 'serviceMap' });
  assert.deepEqual(
    parseViewRequest({
      type: 'serviceMap',
      query: 'status:500',
      serverId: 'otel:api',
      sessionId: 'run',
      levels: ['error', 5],
      requestId: 7,
      extra: true,
    }),
    {
      type: 'serviceMap',
      query: 'status:500',
      serverId: 'otel:api',
      sessionId: 'run',
      levels: ['error'],
      requestId: 7,
    },
  );
  assert.deepEqual(
    parseViewRequest({ type: 'serviceMap', query: '', serverId: 5, sessionId: '', levels: 'error', requestId: -1 }),
    { type: 'serviceMap' },
  );
  assert.deepEqual(parseViewRequest({ type: 'serviceMap', levels: [] }), { type: 'serviceMap', levels: [] });
  assert.equal(
    parseViewRequest({ type: 'serviceMap', query: 'x'.repeat(20000) }),
    undefined,
    'not a map of everything',
  );
});

test('flame graph and comparison requests need trace ids', () => {
  for (const value of [
    { type: 'flameGraph' },
    { type: 'flameGraph', traceId: '../x' },
    { type: 'flameGraph', traceId: 'x'.repeat(129) },
    { type: 'compareCandidates', traceId: 5 },
    { type: 'compareTraces', a: 'abc' },
    { type: 'compareTraces', a: 'abc', b: 'a b' },
  ])
    assert.equal(parseViewRequest(value), undefined, JSON.stringify(value));
  assert.deepEqual(parseViewRequest({ type: 'flameGraph', traceId: 'abc', extra: 1 }), {
    type: 'flameGraph',
    traceId: 'abc',
  });
  assert.deepEqual(parseViewRequest({ type: 'compareCandidates', traceId: 'abc' }), {
    type: 'compareCandidates',
    traceId: 'abc',
  });
  assert.deepEqual(parseViewRequest({ type: 'compareTraces', a: 'abc', b: 'def' }), {
    type: 'compareTraces',
    a: 'abc',
    b: 'def',
  });
  assert.equal(parseTraceViewRequest({ type: 'trace', traceId: 'abc' }), undefined);
});

test('a request for the requests behind a part of the map names the part, with a filter it can use', () => {
  const through = (value: unknown) => parseViewRequest({ type: 'traces', through: value });
  assert.deepEqual(through({ from: 'service:web', to: 'service:api', query: 'x', levels: ['error', 1], extra: 1 }), {
    type: 'traces',
    through: { from: 'service:web', to: 'service:api', query: 'x', levels: ['error'] },
  });
  assert.deepEqual(through({ to: 'service:api', from: 5, serverId: '' }), {
    type: 'traces',
    through: { to: 'service:api' },
  });
  for (const value of [
    undefined,
    'service:api',
    {},
    { from: 'a' },
    { to: 'x'.repeat(5000) },
    { to: 'a', query: 'x'.repeat(20000) },
  ])
    assert.deepEqual(through(value), { type: 'traces' }, JSON.stringify(value)?.slice(0, 40));
});
