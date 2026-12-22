import assert from 'node:assert/strict';
import test from 'node:test';
import { testSpan as span } from '../../test/spans';
import type { Span } from './otlp';
import { compareCandidates, compareTraces, type TraceComparison } from './trace-compare';
import type { TraceSummary } from './traces';

const compare = (a: Span[], b: Span[], options = {}) =>
  compareTraces({ traceId: 'a', spans: a }, { traceId: 'b', spans: b }, options);
const causes = (comparison: TraceComparison) =>
  comparison.causes.map((cause) => [cause.kind, cause.name, cause.countA, cause.countB, cause.deltaMs]);

/** A request that runs `queries` queries of 10 ms, one after another. */
function request(queries: number, more: Span[] = [], tail = 5): Span[] {
  const end = 5 + queries * 10 + tail;
  return [
    span('root', 'api', 'GET /orders/12', [0, end], { kind: 'server' }),
    ...Array.from({ length: queries }, (_, i) =>
      span(`q${i}`, 'api', 'SELECT items', [5 + i * 10, 15 + i * 10], { parent: 'root', kind: 'client' }),
    ),
    ...more,
  ];
}

test('repeated siblings are one row, matched in order, and more of them explains the time', () => {
  const comparison = compare(request(3), request(12));
  assert.equal(comparison.durationDeltaMs, 90);
  assert.deepEqual(
    comparison.rows.map((row) => [row.depth, row.name, row.in, row.a?.count, row.b?.count, row.selfDeltaMs]),
    [
      [0, 'GET /orders/12', 'both', 1, 1, 0],
      [1, 'SELECT items', 'both', 3, 12, 90],
    ],
  );
  const { pairs } = comparison.rows[1];
  assert.equal(pairs!.length, 12);
  assert.deepEqual(pairs![2], {
    a: { spanId: 'q2', durationMs: 10, error: false },
    b: { spanId: 'q2', durationMs: 10, error: false },
  });
  assert.deepEqual(pairs![3], { b: { spanId: 'q3', durationMs: 10, error: false } });
  assert.deepEqual(causes(comparison), [['moreCalls', 'SELECT items', 3, 12, 90]]);
  assert.equal(comparison.causes[0].row, 1);
  assert.equal(comparison.otherMs, 0);
  assert.deepEqual(comparison.common, { share: 1, sameOperation: true, alike: true });
  // The other way round.
  assert.deepEqual(causes(compare(request(12), request(3))), [['fewerCalls', 'SELECT items', 12, 3, -90]]);
  const cut = compare(request(3), request(12), { pairs: 5 });
  assert.deepEqual([cut.rows[1].pairs!.length, cut.rows[1].pairsOmitted], [5, 7]);
});

test('spans only one trace has are on its side, with all beneath them, and slower ones say so', () => {
  const a = request(1, [span('cache', 'api', 'cache get', [1, 4], { parent: 'root' })]);
  const b = [
    span('root', 'api', 'GET /orders/99', [0, 200], { kind: 'server' }),
    span('q', 'api', 'SELECT items', [5, 65], { parent: 'root', kind: 'client', error: true }),
    span('pay', 'api', 'POST', [65, 190], { parent: 'root', kind: 'client' }),
    span('charge', 'pay', 'POST /charge', [70, 180], { parent: 'pay', kind: 'server' }),
  ];
  const comparison = compare(a, b);
  assert.deepEqual(
    comparison.rows.map((row) => [row.depth, row.service, row.name, row.in]),
    [
      [0, 'api', 'GET /orders/*', 'both'],
      [1, 'api', 'cache get', 'a'],
      [1, 'api', 'SELECT items', 'both'],
      [1, 'api', 'POST', 'b'],
      [2, 'pay', 'POST /charge', 'b'],
    ],
    'an id in a span name does not keep two spans apart',
  );
  assert.equal(comparison.rows[2].b!.errors, 1);
  assert.equal(comparison.rows[1].durationDeltaMs, -3);
  assert.deepEqual(causes(comparison), [
    ['added', 'POST /charge', 0, 1, 110],
    ['slower', 'SELECT items', 1, 1, 50],
    ['added', 'POST', 0, 1, 15],
    ['slower', 'GET /orders/*', 1, 1, 8],
    ['removed', 'cache get', 1, 0, -3],
  ]);
  assert.equal(
    comparison.causes.reduce((sum, cause) => sum + cause.deltaMs, 0),
    comparison.durationDeltaMs,
  );
});

test('the time of calls that ran at once is shared, so causes add up to the difference in total time', () => {
  const fan = (calls: number, ms: number): Span[] => [
    span('root', 'api', 'GET /', [0, ms]),
    ...Array.from({ length: calls }, (_, i) =>
      span(`c${i}`, 'api', `call ${'abcdefgh'[i]}`, [0, ms], { parent: 'root' }),
    ),
  ];
  const comparison = compare(fan(2, 100), fan(4, 160));
  assert.deepEqual(causes(comparison), [
    ['added', 'call c', 0, 1, 40],
    ['added', 'call d', 0, 1, 40],
    ['faster', 'call a', 1, 1, -10],
    ['faster', 'call b', 1, 1, -10],
  ]);
  assert.equal(comparison.durationDeltaMs, 60);
  const few = compare(fan(2, 100), fan(4, 160), { causes: 1 });
  assert.equal(few.otherMs, 20, 'what the listed causes leave is said');
});

test('time with no span running is a gap', () => {
  const two = (gap: number) => [span('a', 'api', 'one', [0, 10]), span('b', 'api', 'two', [10 + gap, 20 + gap])];
  assert.deepEqual(causes(compare(two(0), two(70))), [['gap', undefined, 0, 0, 70]]);
});

test('traces with little in common say so, as does one that is gone', () => {
  const other = [
    span('r', 'web', 'GET /home', [0, 10]),
    ...[1, 2, 3, 4].map((i) => span(`x${i}`, 'web', `part ${i}`, [i, i + 1], { parent: 'r' })),
  ];
  const comparison = compare(request(3), other);
  assert.deepEqual(comparison.common, {
    share: 0,
    sameOperation: false,
    alike: false,
    note: 'These traces have little in common: 0 of their 9 spans are on the same path in both. One is GET /orders/12 in api, the other GET /home in web.',
  });
  const gone = compare(request(3), []);
  assert.deepEqual([gone.b.spans, gone.b.name, gone.common.alike], [0, undefined, false]);
  assert.match(gone.common.note!, /^No spans are retained for b,/);
  assert.match(compare([], []).common.note!, /for a or b,/);
});

test('rows past the limit are left out from the deepest, and causes still count them', () => {
  const wide = request(1, [
    ...Array.from({ length: 30 }, (_, i) => span(`w${i}`, 'api', `w${'x'.repeat(i)}`, [5, 6], { parent: 'root' })),
    span('deep', 'api', 'deep', [6, 14], { parent: 'q0' }),
  ]);
  const comparison = compare(request(1), wide, { rows: 10 });
  assert.equal(comparison.rows.length, 10);
  assert.equal(comparison.omitted.rows, 23);
  const deep = comparison.causes.find((cause) => cause.name === 'deep')!;
  assert.equal(deep.kind, 'added');
  assert.equal(deep.row, undefined, 'its row was left out');
  assert.equal(compare(wide, wide, { spans: 3 }).omitted.spans, 60);
});

test('comparing a trace with itself, or one whose spans came in another order, finds no difference', () => {
  const trace = request(6);
  const comparison = compare(trace, [...trace].reverse());
  assert.deepEqual([comparison.causes, comparison.durationDeltaMs, comparison.otherMs], [[], 0, 0]);
  assert.ok(comparison.rows.every((row) => row.durationDeltaMs === 0));
});

const summary = (
  traceId: string,
  durationMs: number,
  startMs: number,
  more: Partial<TraceSummary> = {},
): TraceSummary => ({
  traceId,
  name: `GET /orders/${startMs}`,
  service: 'api',
  services: ['api'],
  startMs,
  durationMs,
  spans: 5,
  logs: 0,
  errors: 0,
  ...more,
});

test('candidates are the median, previous, fastest, and slowest traces of the same operation, and one without errors', () => {
  const traces = [
    summary('me', 500, 40, { errors: 1 }),
    summary('fast', 10, 10),
    summary('mid', 50, 20),
    summary('slow', 900, 30, { errors: 2 }),
    summary('later', 60, 50),
    summary('other-service', 5, 35, { service: 'web' }),
    summary('other-op', 5, 35, { name: 'POST /orders' }),
    summary('logs-only', 5, 35, { spans: 0 }),
  ];
  const { candidates, ...rest } = compareCandidates('me', traces);
  assert.deepEqual(rest, { traceId: 'me', name: 'GET /orders/40', service: 'api', total: 4 });
  assert.deepEqual(
    candidates.map((candidate) => [candidate.traceId, candidate.reasons]),
    [
      ['later', ['noErrors']],
      ['mid', ['median']],
      ['slow', ['previous', 'slowest']],
      ['fast', ['fastest']],
    ],
  );
  assert.deepEqual(compareCandidates('gone', traces), { traceId: 'gone', total: 0, candidates: [] });
  assert.deepEqual(compareCandidates('other-op', traces).candidates, []);
});
