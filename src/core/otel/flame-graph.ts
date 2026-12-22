import {
  compareNodes,
  durationOf,
  failed,
  spanTree,
  traceLabel,
  type SpanNode,
  type SpanTree,
  type TraceLabel,
} from './span-tree';
import { roundMs } from './traces';
import type { Span } from './otlp';

// The flame graph of one trace: every span a frame under its parent, as wide as the time it took. Calls that ran at
// once are given rows of their own, so no two frames are ever drawn over each other.

/** The most frames sent, and the narrowest frame, as a part of the trace, before frames are merged. */
export const FLAME_FRAMES = 2000;
export const FLAME_MIN_WIDTH = 0.001;
/** A trace with too many frames merges wider ones, up to this width; past it, the deepest are left out. */
const WIDEST_MERGED = 0.016;

/** One frame: a span, or with `merged`, neighbouring spans too narrow to draw apart, with all beneath them. */
export interface FlameFrame {
  /** Missing on a merged frame. */
  spanId?: string;
  /** Missing on a merged frame whose spans have different names or services. */
  name?: string;
  service?: string;
  /** How many ancestors it has. */
  depth: number;
  /** The row to draw it in, from 0; more than `depth` where calls ran at once. */
  row: number;
  /** Where it starts and how wide it is, as parts of the trace, from 0 to 1. */
  start: number;
  width: number;
  /** From the start of the trace. */
  offsetMs: number;
  durationMs: number;
  /** Time not covered by any child; of a merged frame, all of its spans' together. */
  selfMs: number;
  error: boolean;
  /** Its parent was not received, so it stands as a root. */
  orphan?: true;
  /** How far it was moved because its clock disagreed with its caller's. */
  shiftedMs?: number;
  merged?: { spans: number; errors: number };
}

export interface FlameGraph extends TraceLabel {
  /** Each frame before those beneath it, siblings oldest first. */
  frames: FlameFrame[];
  /** How many rows the frames take. */
  rows: number;
  /** Frames narrower than this were merged with their neighbours. */
  minWidth: number;
  /** Spans drawn as part of a merged frame. */
  merged: number;
  /** Spans not drawn at all, because there were too many. */
  omitted: number;
  /** Spans whose parent was not received, or is no longer retained. */
  orphans: number;
  /** Spans moved to correct for clocks that disagree. */
  shifted: number;
}

/** A span with everything beneath it: how many spans, and from when to when. */
interface Subtree {
  spans: number;
  errors: number;
  selfMs: number;
  from: number;
  to: number;
}

interface Block {
  /** One span, or the topmost spans of a merged frame. */
  nodes: SpanNode[];
  merged?: { spans: number; errors: number };
  selfMs: number;
  /** The frame's own time, and that of the frame with all beneath it, as parts of the trace. */
  start: number;
  end: number;
  from: number;
  to: number;
  depth: number;
  children: Block[];
  /** Rows it takes with all beneath it, and the row of its frame. */
  height: number;
  row: number;
}

export function flameGraph(
  traceId: string,
  spans: readonly Span[],
  options: { frames?: number; minWidth?: number; spans?: number } = {},
): FlameGraph {
  const limit = Math.max(1, options.frames ?? FLAME_FRAMES);
  const tree = spanTree(spans, options.spans);
  const subtrees = measure(tree);
  let minWidth = options.minWidth ?? FLAME_MIN_WIDTH;
  let { roots, blocks } = arrange(tree, subtrees, minWidth);
  while (blocks.length > limit && minWidth < WIDEST_MERGED) {
    minWidth *= 2;
    ({ roots, blocks } = arrange(tree, subtrees, minWidth));
  }
  let omitted = tree.omitted;
  if (blocks.length > limit) {
    // The deepest go first, and of one depth the narrowest, so every frame kept still has its parent.
    const ranked = [...blocks].sort((a, b) => a.depth - b.depth || b.end - b.start - (a.end - a.start));
    const kept = new Set(ranked.slice(0, limit));
    for (const block of blocks) {
      if (!kept.has(block)) omitted += block.merged?.spans ?? 1;
      block.children = block.children.filter((child) => kept.has(child));
    }
    roots = roots.filter((root) => kept.has(root));
    blocks = blocks.filter((block) => kept.has(block));
  }
  const rows = pack(roots, blocks);
  return {
    ...traceLabel(traceId, tree),
    frames: blocks.map((block) => frameOf(block, tree)),
    rows,
    minWidth,
    merged: blocks.reduce((sum, block) => sum + (block.merged?.spans ?? 0), 0),
    omitted,
    orphans: tree.orphans,
    shifted: tree.shifted,
  };
}

function measure(tree: SpanTree): Map<SpanNode, Subtree> {
  // A trace that took no time still has frames: each is as wide as the graph.
  const instant = tree.durationMs <= 0;
  const part = (ms: number) => (ms - tree.startMs) / tree.durationMs;
  const subtrees = new Map<SpanNode, Subtree>();
  // Children come after their parents, so from the end each span's children are measured before it.
  for (let index = tree.nodes.length - 1; index >= 0; index--) {
    const node = tree.nodes[index];
    const own: Subtree = {
      spans: 1,
      errors: failed(node) ? 1 : 0,
      selfMs: node.selfMs,
      from: instant ? 0 : part(node.startMs),
      to: instant ? 1 : part(node.endMs),
    };
    for (const child of node.children) {
      const below = subtrees.get(child)!;
      own.spans += below.spans;
      own.errors += below.errors;
      own.selfMs += below.selfMs;
      own.from = Math.min(own.from, below.from);
      own.to = Math.max(own.to, below.to);
    }
    subtrees.set(node, own);
  }
  return subtrees;
}

/** The frames to draw, each before those beneath it, with spans narrower than `minWidth` merged with their neighbours. */
function arrange(
  tree: SpanTree,
  subtrees: ReadonlyMap<SpanNode, Subtree>,
  minWidth: number,
): { roots: Block[]; blocks: Block[] } {
  const instant = tree.durationMs <= 0;
  const blockOf = (node: SpanNode, depth: number): Block => {
    const { from, to } = subtrees.get(node)!;
    return {
      nodes: [node],
      selfMs: node.selfMs,
      start: instant ? 0 : (node.startMs - tree.startMs) / tree.durationMs,
      end: instant ? 1 : (node.endMs - tree.startMs) / tree.durationMs,
      from,
      to,
      depth,
      children: [],
      height: 1,
      row: 0,
    };
  };
  const siblings = (nodes: readonly SpanNode[], depth: number): Block[] => {
    const result: Block[] = [];
    let narrow: SpanNode[] = [];
    let from = 0,
      to = 0;
    const flush = () => {
      if (!narrow.length) return;
      const below = narrow.map((node) => subtrees.get(node)!);
      const count = below.reduce((sum, subtree) => sum + subtree.spans, 0);
      // One narrow span is one frame either way, and keeps its name and details.
      if (count === 1) result.push(blockOf(narrow[0], depth));
      else
        result.push({
          nodes: narrow,
          merged: { spans: count, errors: below.reduce((sum, subtree) => sum + subtree.errors, 0) },
          selfMs: roundMs(below.reduce((sum, subtree) => sum + subtree.selfMs, 0)),
          start: from,
          end: to,
          from,
          to,
          depth,
          children: [],
          height: 1,
          row: 0,
        });
      narrow = [];
    };
    for (const node of nodes) {
      const subtree = subtrees.get(node)!;
      if (subtree.to - subtree.from >= minWidth) {
        result.push(blockOf(node, depth));
        continue;
      }
      if (narrow.length && subtree.from - to >= minWidth) flush();
      if (!narrow.length) ({ from, to } = subtree);
      else {
        from = Math.min(from, subtree.from);
        to = Math.max(to, subtree.to);
      }
      narrow.push(node);
    }
    flush();
    return result.sort((a, b) => compareNodes(a.nodes[0], b.nodes[0]));
  };
  const roots = siblings(tree.roots, 0);
  const blocks: Block[] = [];
  const stack = [...roots].reverse();
  while (stack.length) {
    const block = stack.pop()!;
    blocks.push(block);
    if (block.merged) continue;
    block.children = siblings(block.nodes[0].children, block.depth + 1);
    for (let index = block.children.length - 1; index >= 0; index--) stack.push(block.children[index]);
  }
  return { roots, blocks };
}

/**
 * Gives every frame a row and returns how many rows there are. Siblings share rows as long as neither they nor
 * anything beneath them ran at once; one that did goes below all the rows of those it ran beside.
 */
function pack(roots: Block[], blocks: readonly Block[]): number {
  const place = (siblings: readonly Block[]): number => {
    siblings = [...siblings].sort((a, b) => a.from - b.from || compareNodes(a.nodes[0], b.nodes[0]));
    const lanes: { to: number; height: number; blocks: Block[] }[] = [];
    for (const block of siblings) {
      const lane = lanes.find((candidate) => candidate.to <= block.from);
      if (lane) {
        lane.to = block.to;
        lane.height = Math.max(lane.height, block.height);
        lane.blocks.push(block);
      } else lanes.push({ to: block.to, height: block.height, blocks: [block] });
    }
    let row = 0;
    for (const lane of lanes) {
      for (const block of lane.blocks) block.row = row;
      row += lane.height;
    }
    return row;
  };
  for (let index = blocks.length - 1; index >= 0; index--) blocks[index].height = 1 + place(blocks[index].children);
  const rows = place(roots);
  // Rows so far count from the frame's parent; parents come first, so each is final when its children are reached.
  for (const block of blocks) for (const child of block.children) child.row += block.row + 1;
  return rows;
}

const roundPart = (part: number) => Math.round(part * 1e6) / 1e6;

function frameOf(block: Block, tree: SpanTree): FlameFrame {
  const [node] = block.nodes;
  const { span } = node;
  const start = roundPart(block.start);
  const placed = {
    depth: block.depth,
    row: block.row,
    start,
    // From rounded ends, so that frames side by side still meet and never overlap.
    width: roundPart(roundPart(block.end) - start),
  };
  if (block.merged) {
    const same = (key: 'name' | 'service') => block.nodes.every((other) => other.span[key] === span[key]);
    return {
      ...(same('name') && same('service') ? { name: span.name } : {}),
      ...(same('service') ? { service: span.service } : {}),
      ...placed,
      offsetMs: roundMs(block.start * tree.durationMs),
      durationMs: roundMs((block.end - block.start) * tree.durationMs),
      selfMs: block.selfMs,
      error: block.merged.errors > 0,
      merged: block.merged,
    };
  }
  return {
    spanId: span.spanId,
    name: span.name,
    service: span.service,
    ...placed,
    offsetMs: roundMs(node.startMs - tree.startMs),
    durationMs: durationOf(node),
    selfMs: node.selfMs,
    error: failed(node),
    ...(node.orphan ? { orphan: true as const } : {}),
    ...(node.shiftMs ? { shiftedMs: node.shiftMs } : {}),
  };
}
