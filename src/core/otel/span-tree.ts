import { roundMs, selfTimeMs } from './traces';
import { spanDurationMs, type Span } from './otlp';

// One trace's spans as a tree, for the views that draw or compare a whole trace: orphans and parent cycles become
// roots, and spans timed by a clock that disagrees with their caller's are moved to where they can have run.

const SERVER = 2;
const CLIENT = 3;

/** A span in its place in a trace. Times are in milliseconds since the epoch. */
export interface SpanNode {
  span: Span;
  /** When it ran, after `shiftMs` was added to what was reported. */
  startMs: number;
  endMs: number;
  /** How far it was moved because its clock disagreed with its caller's; usually 0. */
  shiftMs: number;
  /** Time not covered by any child, once children are in their place. */
  selfMs: number;
  /** It names a parent that is not among the spans. */
  orphan: boolean;
  /** Oldest first. */
  children: SpanNode[];
}

export interface SpanTree {
  roots: SpanNode[];
  /** Every span, each before its children. */
  nodes: SpanNode[];
  startMs: number;
  durationMs: number;
  /** Spans whose parent was not received, or is no longer retained. */
  orphans: number;
  /** Spans moved to correct for clock skew. */
  shifted: number;
  /** Spans past the limit, which were not read. */
  omitted: number;
}

/** The most spans of one trace a view reads: as many as the span store keeps. */
export const TREE_SPANS = 20000;

/** `<`-order for text: the same in every locale, unlike `localeCompare`. */
export const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Oldest first and then longest, with ties settled by what the spans are, never by the order they arrived in. */
export function compareNodes(a: SpanNode, b: SpanNode): number {
  return (
    a.startMs - b.startMs ||
    b.endMs - a.endMs ||
    byText(a.span.service, b.span.service) ||
    byText(a.span.name, b.span.name) ||
    byText(a.span.spanId, b.span.spanId)
  );
}

export function spanTree(spans: readonly Span[], limit = TREE_SPANS): SpanTree {
  const read = spans.length > limit ? spans.slice(0, limit) : spans;
  const byId = new Map<string, SpanNode>();
  for (const span of read)
    byId.set(span.spanId, {
      span,
      startMs: span.startMs,
      endMs: span.endMs,
      shiftMs: 0,
      selfMs: 0,
      orphan: false,
      children: [],
    });
  const parentOf = (node: SpanNode) => {
    const parent = node.span.parentSpanId ? byId.get(node.span.parentSpanId) : undefined;
    return parent === node ? undefined : parent;
  };
  const roots: SpanNode[] = [];
  let orphans = 0;
  for (const node of byId.values()) {
    const parent = parentOf(node);
    if (parent) parent.children.push(node);
    else {
      node.orphan = !!node.span.parentSpanId && node.span.parentSpanId !== node.span.spanId;
      if (node.orphan) orphans++;
      roots.push(node);
    }
  }
  breakCycles(byId, roots, parentOf);

  // Each parent is in place before its children, so a correction carries down to them.
  const nodes: SpanNode[] = [];
  let shifted = 0;
  const stack = roots.sort(compareNodes).slice().reverse();
  while (stack.length) {
    const node = stack.pop()!;
    nodes.push(node);
    for (const child of node.children) {
      const shift = roundMs(clockShift(node, child));
      if (!shift) continue;
      child.shiftMs = shift;
      child.startMs += shift;
      child.endMs += shift;
      shifted++;
    }
    node.children.sort(compareNodes);
    node.selfMs = selfTimeMs(node, node.children);
    for (let index = node.children.length - 1; index >= 0; index--) stack.push(node.children[index]);
  }
  let startMs = Infinity,
    endMs = -Infinity;
  for (const node of nodes) {
    if (node.startMs < startMs) startMs = node.startMs;
    if (node.endMs > endMs) endMs = node.endMs;
  }
  return {
    roots,
    nodes,
    startMs: nodes.length ? startMs : 0,
    durationMs: nodes.length ? roundMs(endMs - startMs) : 0,
    orphans,
    shifted,
    omitted: spans.length - read.length,
  };
}

/** Spans that are each other's ancestors are reached from no root: the oldest span of each such loop becomes one. */
function breakCycles(
  byId: ReadonlyMap<string, SpanNode>,
  roots: SpanNode[],
  parentOf: (node: SpanNode) => SpanNode | undefined,
): void {
  const reached = new Set<SpanNode>();
  const reach = (from: readonly SpanNode[]) => {
    const stack = [...from];
    while (stack.length) {
      const node = stack.pop()!;
      if (reached.has(node)) continue;
      reached.add(node);
      for (const child of node.children) stack.push(child);
    }
  };
  reach(roots);
  if (reached.size === byId.size) return;
  for (const node of byId.values()) {
    if (reached.has(node)) continue;
    // Its ancestors lead into the loop; the first one met twice is on it.
    const passed = new Set<SpanNode>();
    let on = node;
    while (!passed.has(on)) {
      passed.add(on);
      on = parentOf(on)!;
    }
    let oldest = on;
    for (let next = parentOf(on)!; next !== on; next = parentOf(next)!)
      if (compareNodes(next, oldest) < 0) oldest = next;
    const parent = parentOf(oldest)!;
    parent.children = parent.children.filter((child) => child !== oldest);
    roots.push(oldest);
    reach([oldest]);
  }
}

/**
 * How far to move a child so that it runs when its caller says it can have. Spans of one service share a clock, so
 * a child moves with its parent; work it left running after its parent ended stays where it was. A call to another
 * service, or to another instance of the same one, is moved as little as puts it inside the call: a server cannot
 * start before it is called, nor, unless the caller gave up waiting, end after it is answered. Anything else in
 * another service, such as a message's consumer, only cannot start first.
 */
function clockShift(parent: SpanNode, child: SpanNode): number {
  const answered = parent.span.kind === CLIENT && child.span.kind === SERVER;
  const same = parent.span.service === child.span.service;
  const shift = same ? parent.shiftMs : 0;
  if (same && !answered) return shift;
  const startMs = child.startMs + shift,
    endMs = child.endMs + shift;
  if (startMs < parent.startMs) return parent.startMs - child.startMs;
  if (!answered || endMs <= parent.endMs) return shift;
  if (endMs - startMs <= parent.endMs - parent.startMs) return parent.endMs - child.endMs;
  return startMs > parent.endMs ? parent.startMs - child.startMs : shift;
}

/** A trace as the views that draw or compare it name it. */
export interface TraceLabel {
  traceId: string;
  /** The operation and service of its first root span; missing when no span is retained. */
  name?: string;
  service?: string;
  startMs?: number;
  durationMs: number;
  services: string[];
  spans: number;
  errors: number;
}

export function traceLabel(traceId: string, tree: SpanTree): TraceLabel {
  const root = tree.roots[0]?.span;
  return {
    traceId,
    ...(root ? { name: root.name, service: root.service, startMs: tree.startMs } : {}),
    durationMs: tree.durationMs,
    services: [...new Set(tree.nodes.map((node) => node.span.service))].sort(byText),
    spans: tree.nodes.length + tree.omitted,
    errors: tree.nodes.filter(failed).length,
  };
}

export const failed = (node: SpanNode) => node.span.status.code === 2;
export const durationOf = (node: SpanNode) => spanDurationMs(node.span);
