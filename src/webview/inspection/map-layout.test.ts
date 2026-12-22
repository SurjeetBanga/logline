import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CARD_HEIGHT, CARD_WIDTH, mapLayout, nextNode } from './map-layout';

/** Nodes by column, each layer a list of ids, and edges as `from>to`. */
const layout = (layers: string[][], edges: string[]) => {
  const pairs = edges.map((edge) => ({ from: edge.split('>')[0], to: edge.split('>')[1] }));
  const nodes = layers.flatMap((ids, layer) => ids.map((id) => ({ id, layer })));
  return { ...mapLayout(nodes, pairs), pairs };
};

/** The corners of a path made of M, H, and V. */
function corners(path: string): [number, number][] {
  const points: [number, number][] = [];
  for (const [, command, first, second] of path.matchAll(/([MHV])(-?[\d.]+)(?: (-?[\d.]+))?/g)) {
    const [x, y] = points.at(-1) ?? [0, 0];
    points.push(
      command === 'M' ? [Number(first), Number(second)] : command === 'H' ? [Number(first), y] : [x, Number(first)],
    );
  }
  return points;
}

/** Whether any part of a line runs behind a card. */
function crosses(path: string, places: Map<string, { x: number; y: number }>): string | undefined {
  const points = corners(path);
  for (let index = 1; index < points.length; index++) {
    const [[ax, ay], [bx, by]] = [points[index - 1], points[index]];
    for (const [id, { x, y }] of places)
      if (
        Math.max(ax, bx) > x &&
        Math.min(ax, bx) < x + CARD_WIDTH &&
        Math.max(ay, by) > y &&
        Math.min(ay, by) < y + CARD_HEIGHT
      )
        return id;
  }
  return undefined;
}

test('a map has a column for each layer, with each card beside those that call it', () => {
  const { places, columns, routes, width, height } = layout(
    [['web'], ['orders'], ['shop', 'cache', 'stripe', 'queue'], ['mailer']],
    ['web>orders', 'orders>shop', 'orders>cache', 'orders>stripe', 'orders>queue', 'queue>mailer'],
  );
  assert.deepEqual(columns, [['web'], ['orders'], ['shop', 'cache', 'stripe', 'queue'], ['mailer']]);
  const y = (id: string) => places.get(id)!.y;
  assert.equal(y('web'), y('orders'));
  assert.equal((y('shop') + y('queue')) / 2, y('orders'), 'a caller is beside the middle of what it calls');
  assert.equal(y('mailer'), y('queue'));
  assert.deepEqual(
    ['shop', 'cache', 'stripe', 'queue'].map((id) => y(id) - y('shop')),
    [0, 100, 200, 300],
  );
  assert.equal(width, 3 * 226 + CARD_WIDTH);
  assert.equal(height, y('queue') + CARD_HEIGHT);
  assert.equal(corners(routes[0].path).length, 2, 'cards side by side are joined by a straight line');
  assert.equal(corners(routes[1].path).length, 4);
});

test('no line runs behind a card, however the calls go', () => {
  for (const edges of [
    ['a>b', 'b>c', 'a>c', 'c>a', 'b>b', 'a>d', 'd>c'],
    ['a>c', 'a>e', 'e>a', 'd>b', 'c>c', 'b>e', 'c>d'],
  ]) {
    const { places, routes, pairs, width, height } = layout([['a'], ['b', 'd'], ['c', 'e']], edges);
    routes.forEach(({ path }, index) => {
      assert.equal(crosses(path, places), undefined, `${edges[index]} ${path}`);
      for (const [x, y] of corners(path)) assert.ok(x >= 0 && x <= width && y >= 0 && y <= height, path);
      const to = places.get(pairs[index].to)!;
      assert.deepEqual(corners(path).at(-1), [to.x - 2, to.y + CARD_HEIGHT / 2], 'it ends at the card it leads to');
    });
  }
});

test('cards of one column never overlap, and layers left empty take no room', () => {
  const ids = Array.from({ length: 40 }, (_, index) => `s${index}`);
  const { places, columns } = layout(
    [['a', 'b'], [], ids],
    ids.map((id, index) => `${index % 2 ? 'a' : 'b'}>${id}`),
  );
  assert.equal(columns.length, 2);
  const tops = ids.map((id) => places.get(id)!.y).sort((a, b) => a - b);
  for (let index = 1; index < tops.length; index++) assert.ok(tops[index] - tops[index - 1] >= 100);
  assert.ok(tops[0] >= 0);
});

test('an empty map, and edges to nodes that are not drawn', () => {
  const none = mapLayout([], []);
  assert.deepEqual([none.columns, none.routes], [[], []]);
  const { routes } = layout([['a']], ['a>gone']);
  assert.deepEqual(routes, [{ path: '', x: 0, y: 0 }]);
});

test('arrow keys follow the calls, and otherwise go to the nearest card', () => {
  const map = layout([['a', 'b'], ['c', 'd', 'e'], ['f']], ['a>c', 'a>e', 'b>d', 'c>a']);
  const go = (id: string, key: string) => nextNode(map, map.pairs, id, key);
  assert.equal(go('a', 'ArrowDown'), 'b');
  assert.equal(go('a', 'ArrowUp'), undefined);
  assert.equal(go('b', 'ArrowRight'), 'd');
  assert.equal(go('d', 'ArrowLeft'), 'b');
  assert.equal(go('c', 'ArrowRight'), 'f', 'a call back to an earlier card is not to the right');
  assert.ok(['c', 'd', 'e'].includes(go('f', 'ArrowLeft')!), 'nothing calls it, so the nearest card');
  assert.equal(go('f', 'ArrowRight'), undefined);
  assert.equal(go('d', 'Home'), 'a');
  assert.equal(go('d', 'End'), 'f');
  assert.equal(go('d', 'x'), undefined);
  assert.equal(go('gone', 'ArrowUp'), undefined);
});
