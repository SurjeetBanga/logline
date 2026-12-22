import assert from 'node:assert/strict';
import test from 'node:test';
import { testSpan as span } from '../../test/spans';
import { spanTree } from './span-tree';

const at = (tree: ReturnType<typeof spanTree>) =>
  Object.fromEntries(tree.nodes.map((node) => [node.span.spanId, [node.startMs, node.endMs, node.shiftMs]]));

test('a server whose clock is behind or ahead is moved just inside the call it answers, with all beneath it', () => {
  const tree = spanTree([
    span('call', 'web', 'POST', [100, 200], { kind: 'client' }),
    span('early', 'api', 'POST /pay', [40, 120], { kind: 'server', parent: 'call' }),
    span('work', 'api', 'charge', [50, 110], { parent: 'early' }),
    span('call2', 'web', 'POST', [300, 400], { kind: 'client' }),
    span('late', 'api', 'POST /pay', [390, 450], { kind: 'server', parent: 'call2' }),
  ]);
  assert.deepEqual(at(tree), {
    call: [100, 200, 0],
    early: [100, 180, 60],
    work: [110, 170, 60],
    call2: [300, 400, 0],
    late: [340, 400, -50],
  });
  assert.equal(tree.shifted, 3);
  assert.equal(tree.nodes[0].selfMs, 20, 'the caller’s own time is what the moved call leaves');
});

test('work that really ran outside its parent stays where it was', () => {
  const tree = spanTree([
    span('req', 'api', 'GET', [0, 10], { kind: 'server' }),
    span('after', 'api', 'flush', [15, 40], { parent: 'req' }),
    span('send', 'api', 'send', [5, 6], { kind: 'producer', parent: 'req' }),
    span('handle', 'mail', 'process', [500, 600], { kind: 'consumer', parent: 'send' }),
    // The caller gave up at 100 ms; the server went on.
    span('call', 'web', 'GET', [0, 100], { kind: 'client' }),
    span('slow', 'api', 'GET /slow', [5, 700], { kind: 'server', parent: 'call' }),
  ]);
  assert.equal(tree.shifted, 0);
  assert.equal(tree.durationMs, 700);
});

test('a message cannot be handled before it was sent', () => {
  const tree = spanTree([
    span('send', 'api', 'send', [100, 101], { kind: 'producer' }),
    span('handle', 'mail', 'process', [90, 130], { kind: 'consumer', parent: 'send' }),
  ]);
  assert.deepEqual(at(tree).handle, [100, 140, 10]);
});

test('orphans, a span that is its own parent, and loops of parents all become roots, and no span is lost', () => {
  const tree = spanTree([
    span('orphan', 'api', 'a', [5, 6], { parent: 'gone' }),
    span('self', 'api', 'b', [0, 1], { parent: 'self' }),
    // Under a loop of two and older than either, so it must not be taken for part of the loop.
    span('leaf', 'api', 'c', [1, 2], { parent: 'x' }),
    span('y', 'api', 'y', [8, 9], { parent: 'x' }),
    span('x', 'api', 'x', [7, 9], { parent: 'y' }),
  ]);
  assert.deepEqual(
    tree.roots.map((node) => [node.span.spanId, node.orphan]),
    [
      ['self', false],
      ['orphan', true],
      ['x', false],
    ],
  );
  assert.equal(tree.orphans, 1);
  assert.deepEqual(tree.nodes.map((node) => node.span.spanId).sort(), ['leaf', 'orphan', 'self', 'x', 'y']);
});

test('a trace past the limit is read in part, and says how much was left', () => {
  const spans = Array.from({ length: 10 }, (_, i) => span(`s${i}`, 'api', 'op', [i, i + 1]));
  assert.equal(spanTree(spans, 4).nodes.length, 4);
  assert.equal(spanTree(spans, 4).omitted, 6);
  assert.deepEqual([spanTree([]).startMs, spanTree([]).durationMs], [0, 0]);
});
