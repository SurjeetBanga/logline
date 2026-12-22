import type { ServiceMapEdge, ServiceMapNode } from '../../core/otel/service-map';

// Where the service map's cards and lines go: a column for each layer, cards near those that call them, and lines that
// run between the cards and never behind one.

export const CARD_WIDTH = 172;
export const CARD_HEIGHT = 56;
const COLUMN_PX = 226;
const ROW_PX = 100;
const GUTTER = COLUMN_PX - CARD_WIDTH;
/** Above a card: its kind, and over that the lines that pass between two rows. */
const LABEL_PX = 20;
const LANE_PX = 26;
/** Left of a card's edge, where a line's arrow ends. */
const ARROW_GAP = 2;

export interface MapLayout {
  width: number;
  height: number;
  /** Where each node's card is, by id. */
  places: Map<string, { x: number; y: number }>;
  /** The ids in each column, from the top. */
  columns: string[][];
  /** Each edge's line, as an SVG path, and where its arrow points, in the order of `edges`. */
  routes: { path: string; x: number; y: number }[];
}

export function mapLayout(
  nodes: readonly Pick<ServiceMapNode, 'id' | 'layer'>[],
  edges: readonly Pick<ServiceMapEdge, 'from' | 'to'>[],
): MapLayout {
  // Layers left empty by a filter take no column.
  const layers = [...new Set(nodes.map((node) => node.layer))].sort((a, b) => a - b);
  const columnOf = new Map(nodes.map((node) => [node.id, layers.indexOf(node.layer)]));
  const drawn = edges.filter(({ from, to }) => columnOf.has(from) && columnOf.has(to));
  const beside = ({ from, to }: { from: string; to: string }) => columnOf.get(to) === columnOf.get(from)! + 1;
  // A line that passes a column, or goes back, runs between the rows, so then every column keeps to the same rows.
  const grid = drawn.every(beside) ? 0.5 : 1;
  const snap = (row: number) => Math.round(row / grid) * grid;

  const callers = new Map<string, string[]>();
  for (const { from, to } of drawn)
    if (columnOf.get(from)! < columnOf.get(to)!) {
      const known = callers.get(to);
      if (known) known.push(from);
      else callers.set(to, [from]);
    }
  const rows = new Map<string, number>();
  const columns = layers.map((_, column) => {
    const ids = nodes.filter((node) => columnOf.get(node.id) === column).map((node) => node.id);
    const wanted = ids.map((id, index) => {
      const above = callers.get(id) ?? [];
      const row = above.length ? above.reduce((sum, caller) => sum + rows.get(caller)!, 0) / above.length : index;
      return { id, row };
    });
    // Beside the middle of those that call it, in the order given among equals.
    wanted.sort((a, b) => a.row - b.row);
    let last = -Infinity;
    let over = 0;
    for (const node of wanted) {
      const row = Math.max(snap(node.row), last + 1);
      over += row - node.row;
      rows.set(node.id, (last = row));
    }
    const shift = snap(over / Math.max(1, wanted.length));
    for (const { id } of wanted) rows.set(id, rows.get(id)! - shift);
    return wanted.map(({ id }) => id);
  });

  const top = Math.min(0, ...rows.values());
  const bottom = Math.max(0, ...rows.values());
  const around = drawn.some((edge) => !beside(edge));
  const left = drawn.some((edge) => !beside(edge) && columnOf.get(edge.to) === 0) ? GUTTER : 0;
  const right = drawn.some((edge) => !beside(edge) && columnOf.get(edge.from) === layers.length - 1) ? GUTTER : 0;
  const above = around ? LABEL_PX + LANE_PX : LABEL_PX;
  const places = new Map(
    nodes.map(({ id }) => [id, { x: left + columnOf.get(id)! * COLUMN_PX, y: above + (rows.get(id)! - top) * ROW_PX }]),
  );

  // Each card that calls something has a line of its own down the gutter, as far as there is room for them.
  const lanes = new Map<string, number>();
  const calling = new Map<number, number>();
  for (const { from } of drawn) {
    if (lanes.has(from)) continue;
    const column = columnOf.get(from)!;
    const taken = calling.get(column) ?? 0;
    calling.set(column, taken + 1);
    lanes.set(from, taken);
  }
  const offset = (from: string) => (calling.get(columnOf.get(from)!) === 1 ? 0 : ((lanes.get(from)! % 5) - 2) * 5);

  const routes = edges.map((edge) => {
    const from = places.get(edge.from);
    const to = places.get(edge.to);
    if (!from || !to) return { path: '', x: 0, y: 0 };
    const y1 = from.y + CARD_HEIGHT / 2;
    const y2 = to.y + CARD_HEIGHT / 2;
    const x1 = from.x + CARD_WIDTH;
    const x2 = to.x - ARROW_GAP;
    const down = x1 + GUTTER / 2 + offset(edge.from);
    if (beside(edge))
      return { path: y1 === y2 ? `M${x1} ${y1}H${x2}` : `M${x1} ${y1}H${down}V${y2}H${x2}`, x: x2, y: y2 };
    const lane = to.y - LABEL_PX - 4 - (lanes.get(edge.from)! % 5) * 4;
    return { path: `M${x1} ${y1}H${down}V${lane}H${to.x - GUTTER / 2 + offset(edge.from)}V${y2}H${x2}`, x: x2, y: y2 };
  });
  return {
    width: left + Math.max(0, layers.length - 1) * COLUMN_PX + CARD_WIDTH + right,
    height: above + (bottom - top) * ROW_PX + CARD_HEIGHT,
    places,
    columns,
    routes,
  };
}

/**
 * Where an arrow key leads from a card: up and down its column, and right or left to the nearest card it calls or that
 * calls it, or with none to the nearest in the next column.
 */
export function nextNode(
  { places, columns }: Pick<MapLayout, 'places' | 'columns'>,
  edges: readonly Pick<ServiceMapEdge, 'from' | 'to'>[],
  id: string,
  key: string,
): string | undefined {
  const column = columns.findIndex((ids) => ids.includes(id));
  if (column < 0) return undefined;
  const row = columns[column].indexOf(id);
  if (key === 'ArrowDown') return columns[column][row + 1];
  if (key === 'ArrowUp') return columns[column][row - 1];
  if (key === 'Home') return columns[0][0];
  if (key === 'End') return columns.at(-1)!.at(-1);
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return undefined;
  const right = key === 'ArrowRight';
  const beside = columns[column + (right ? 1 : -1)] ?? [];
  const linked = edges
    .filter((edge) => (right ? edge.from : edge.to) === id)
    .map((edge) => (right ? edge.to : edge.from))
    .filter((other) => (right ? places.get(other)!.x > places.get(id)!.x : places.get(other)!.x < places.get(id)!.x));
  const distance = (other: string) => {
    const [a, b] = [places.get(id)!, places.get(other)!];
    return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  };
  return (linked.length ? linked : beside).reduce<string | undefined>(
    (nearest, other) => (nearest === undefined || distance(other) < distance(nearest) ? other : nearest),
    undefined,
  );
}
