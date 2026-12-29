import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import test from 'node:test';
import { fuzz } from '../../test/fuzz';
import { testSpan as span } from '../../test/spans';
import { flameGraph, type FlameFrame, type FlameGraph } from './flame-graph';

const placed = (graph: FlameGraph) =>
  graph.frames.map((frame) => [frame.spanId ?? '·', frame.depth, frame.row, frame.start, frame.width]);

/** Frames in one row that cover some of the same time. */
function overlaps(frames: readonly FlameFrame[]): [FlameFrame, FlameFrame][] {
  const rows = new Map<number, FlameFrame[]>();
  for (const frame of frames) rows.set(frame.row, [...(rows.get(frame.row) ?? []), frame]);
  const found: [FlameFrame, FlameFrame][] = [];
  for (const row of rows.values()) {
    row.sort((a, b) => a.start - b.start || a.width - b.width);
    for (let i = 1; i < row.length; i++)
      if (row[i - 1].start + row[i - 1].width > row[i].start + 1e-9) found.push([row[i - 1], row[i]]);
  }
  return found;
}

test('calls one after another share a row, and calls at once get rows of their own with all beneath them', () => {
  const graph = flameGraph('t', [
    span('root', 'api', 'GET /cart', [0, 100], { kind: 'server' }),
    span('a', 'api', 'load', [0, 50], { parent: 'root' }),
    span('a1', 'api', 'query', [10, 20], { parent: 'a' }),
    span('b', 'api', 'price', [40, 90], { parent: 'root', error: true }),
    span('b1', 'api', 'query', [40, 60], { parent: 'b' }),
    span('c', 'api', 'render', [90, 100], { parent: 'root' }),
  ]);
  assert.deepEqual(placed(graph), [
    ['root', 0, 0, 0, 1],
    ['a', 1, 1, 0, 0.5],
    ['a1', 2, 2, 0.1, 0.1],
    ['b', 1, 3, 0.4, 0.5],
    ['b1', 2, 4, 0.4, 0.2],
    ['c', 1, 1, 0.9, 0.1],
  ]);
  assert.equal(graph.rows, 5);
  assert.deepEqual(
    [graph.name, graph.service, graph.durationMs, graph.spans, graph.errors],
    ['GET /cart', 'api', 100, 6, 1],
  );
  const b = graph.frames[3];
  assert.deepEqual([b.offsetMs, b.durationMs, b.selfMs, b.error], [40, 50, 30, true]);
});

test('several roots and an orphan are drawn beside each other, and a skewed call inside its caller', () => {
  const graph = flameGraph('t', [
    span('call', 'web', 'GET', [0, 40], { kind: 'client' }),
    span('serve', 'api', 'GET /', [-20, 10], { kind: 'server', parent: 'call' }),
    span('lost', 'db', 'query', [20, 30], { parent: 'gone' }),
    span('next', 'web', 'GET', [60, 100]),
  ]);
  assert.deepEqual(placed(graph), [
    ['call', 0, 0, 0, 0.4],
    ['serve', 1, 1, 0, 0.3],
    ['lost', 0, 2, 0.2, 0.1],
    ['next', 0, 0, 0.6, 0.4],
  ]);
  assert.deepEqual([graph.frames[1].shiftedMs, graph.shifted], [20, 1]);
  assert.deepEqual([graph.frames[2].orphan, graph.orphans], [true, 1]);
});

test('narrow neighbours merge into one frame that counts their spans and errors, and a lone one keeps its name', () => {
  const spans = [
    span('root', 'api', 'job', [0, 100000]),
    ...Array.from({ length: 50 }, (_, i) =>
      span(`q${i}`, 'api', 'SELECT', [i * 20, i * 20 + 10], { parent: 'root', error: i === 7 }),
    ),
    span('inner', 'api', 'parse', [0, 5], { parent: 'q0' }),
    span('alone', 'api', 'commit', [90000, 90001], { parent: 'root' }),
  ];
  const graph = flameGraph('t', spans);
  assert.equal(graph.frames.length, 3);
  const [, merged, alone] = graph.frames;
  assert.deepEqual(merged, {
    name: 'SELECT',
    service: 'api',
    depth: 1,
    row: 1,
    start: 0,
    width: 0.0099,
    offsetMs: 0,
    durationMs: 990,
    selfMs: 500,
    error: true,
    merged: { spans: 51, errors: 1 },
  });
  assert.equal(alone.spanId, 'alone');
  assert.deepEqual([graph.merged, graph.omitted, graph.minWidth], [51, 0, 0.001]);
  // Different names have no one name to show.
  const mixed = flameGraph('t', [...spans, span('other', 'cache', 'GET', [995, 996], { parent: 'root' })]);
  const frame = mixed.frames.find((candidate) => candidate.merged)!;
  assert.deepEqual([frame.name, frame.service, frame.merged!.spans], [undefined, undefined, 52]);
});

test('a trace with too many frames merges wider ones, then leaves out the deepest, and counts both', () => {
  const wide = Array.from({ length: 900 }, (_, i) => span(`s${i}`, 'api', 'step', [i * 10, i * 10 + 10]));
  const merged = flameGraph('t', wide, { frames: 200 });
  assert.ok(merged.frames.length <= 200);
  assert.ok(merged.minWidth > 0.001);
  assert.equal(merged.omitted, 0);
  assert.equal(merged.merged, 900);

  // Recursion: every frame is the whole width, so none can merge.
  const deep = Array.from({ length: 5000 }, (_, i) =>
    span(`d${i}`, 'api', 'recurse', [0, 100], i ? { parent: `d${i - 1}` } : {}),
  );
  const cut = flameGraph('t', deep);
  assert.equal(cut.frames.length, 2000);
  assert.equal(cut.omitted, 3000);
  assert.equal(cut.frames.at(-1)!.depth, 1999);
  assert.equal(flameGraph('t', deep, { spans: 50 }).omitted, 4950, 'spans not read are left out too');
});

test('no spans make no frames, and spans that took no time are still drawn apart', () => {
  assert.deepEqual(flameGraph('t', []), {
    traceId: 't',
    durationMs: 0,
    services: [],
    spans: 0,
    errors: 0,
    frames: [],
    rows: 0,
    minWidth: 0.001,
    merged: 0,
    omitted: 0,
    orphans: 0,
    shifted: 0,
  });
  const instant = flameGraph('t', [span('a', 'api', 'a', [5, 5]), span('b', 'api', 'b', [5, 5], { parent: 'a' })]);
  assert.deepEqual(placed(instant), [
    ['a', 0, 0, 0, 1],
    ['b', 1, 1, 0, 1],
  ]);
});

test('any trace is drawn without overlaps, with every span accounted for, the same whatever order spans came in', async () => {
  const trace = fc
    .array(
      fc.record({
        parent: fc.integer({ min: -3, max: 30 }),
        from: fc.integer({ min: 0, max: 1000 }),
        ms: fc.integer({ min: 0, max: 400 }),
        kind: fc.constantFrom('internal' as const, 'server' as const, 'client' as const, 'consumer' as const),
        service: fc.constantFrom('web', 'api'),
      }),
      { maxLength: 30 },
    )
    .map((items) =>
      items.map(({ parent, from, ms, kind, service }, i) =>
        span(`s${i}`, service, 'op', [from, from + ms], { kind, ...(parent >= 0 ? { parent: `s${parent}` } : {}) }),
      ),
    );
  await fc.assert(
    fc.property(trace, fc.integer({ min: 1, max: 40 }), (spans, frames) => {
      const graph = flameGraph('t', spans, { frames, minWidth: 0.01 });
      assert.deepEqual(overlaps(graph.frames), []);
      assert.ok(graph.frames.length <= frames);
      const single = graph.frames.filter((frame) => !frame.merged).length;
      assert.equal(single + graph.merged + graph.omitted, spans.length);
      for (const frame of graph.frames) {
        assert.ok(frame.start >= 0 && frame.start + frame.width <= 1 + 1e-9);
        assert.ok(frame.row >= frame.depth && frame.row < graph.rows);
      }
    }),
    fuzz(500),
  );
  await fc.assert(
    fc.property(trace, (spans) => {
      assert.deepEqual(flameGraph('t', [...spans].reverse()), flameGraph('t', spans));
    }),
    fuzz(300),
  );
});
