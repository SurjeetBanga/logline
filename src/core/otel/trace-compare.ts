import { operationKey } from '../analysis-requests';
import { plural } from '../counts';
import {
  byText,
  compareNodes,
  durationOf,
  failed,
  spanTree,
  traceLabel,
  type SpanNode,
  type SpanTree,
  type TraceLabel,
} from './span-tree';
import { roundMs, type TraceSummary } from './traces';
import type { Span } from './otlp';

// Two traces side by side, normally of one operation: `a` is the one to compare with and `b` the one being explained,
// so every difference is `b` less `a`. Spans are lined up by the services and span names that lead to them.

/** The most rows sent, pairs listed in a row of repeated calls, and differences ranked. */
export const COMPARE_ROWS = 1000;
export const COMPARE_PAIRS = 20;
export const COMPARE_CAUSES = 8;
/** With less than this part of their spans on the same paths, two traces have little in common. */
const ALIKE = 0.3;

/** The spans of one trace in a row. */
export interface ComparedSide {
  count: number;
  /** Their durations and self times added up, though calls that ran at once took less time together. */
  durationMs: number;
  selfMs: number;
  errors: number;
  /** The first of them, and when it started, from the start of its trace. */
  spanId: string;
  offsetMs: number;
}

export interface ComparedSpan {
  spanId: string;
  durationMs: number;
  error: boolean;
}

/** The calls one path made to one operation: one span, or repeated siblings together, such as 12 queries against 3. */
export interface ComparedRow {
  depth: number;
  service: string;
  /** With ids in it starred, as `GET /orders/*`, when the row's spans differ by them. */
  name: string;
  in: 'a' | 'b' | 'both';
  a?: ComparedSide;
  b?: ComparedSide;
  /** `b` less `a`; a side the row is missing from counts as 0. */
  durationDeltaMs: number;
  selfDeltaMs: number;
  /** For repeated siblings, the first of `a` with the first of `b` and so on; those left over have one side. */
  pairs?: { a?: ComparedSpan; b?: ComparedSpan }[];
  /** Pairs past the most listed. */
  pairsOmitted?: number;
}

export type CauseKind =
  /** Calls only `b`, or only `a`, made. */
  | 'added'
  | 'removed'
  /** Made more, or fewer, times. */
  | 'moreCalls'
  | 'fewerCalls'
  /** Took more, or less, time each. */
  | 'slower'
  | 'faster'
  /** Time in which no span ran. */
  | 'gap';

/** What part of the difference in total time one row accounts for. */
export interface ComparedCause {
  kind: CauseKind;
  /** Its row's place in `rows`; missing for a gap, and for a row left out. */
  row?: number;
  service?: string;
  name?: string;
  countA: number;
  countB: number;
  /** Each instant of a trace is shared among the spans at work in it, so all causes add up to the whole difference. */
  deltaMs: number;
}

export interface TraceComparison {
  a: TraceLabel;
  b: TraceLabel;
  /** `b` less `a`. */
  durationDeltaMs: number;
  /** The rows of the comparison, each before those beneath it. */
  rows: ComparedRow[];
  /** Rows left out because there were too many, and spans past the most read. */
  omitted: { rows: number; spans: number };
  /** What explains the difference in total time, the largest change first. */
  causes: ComparedCause[];
  /** What the causes listed leave unexplained. */
  otherMs: number;
  common: {
    /** The part of all spans, from 0 to 1, whose path is in both traces. */
    share: number;
    /** The traces began with the same operation in the same service. */
    sameOperation: boolean;
    /** Whether they are alike enough for the comparison to mean much; when not, `note` says why. */
    alike: boolean;
    note?: string;
  };
}

interface Group {
  key: string;
  a: SpanNode[];
  b: SpanNode[];
}

interface Row {
  row: ComparedRow;
  deltaMs: number;
}

export function compareTraces(
  a: { traceId: string; spans: readonly Span[] },
  b: { traceId: string; spans: readonly Span[] },
  options: { rows?: number; pairs?: number; causes?: number; spans?: number } = {},
): TraceComparison {
  const { rows: maxRows = COMPARE_ROWS, pairs = COMPARE_PAIRS, causes: maxCauses = COMPARE_CAUSES } = options;
  const treeA = spanTree(a.spans, options.spans);
  const treeB = spanTree(b.spans, options.spans);
  const sharesA = timeShares(treeA);
  const sharesB = timeShares(treeB);
  const nameOf = operationNames();

  const all: Row[] = [];
  let common = 0;
  const stack = groupsOf(treeA.roots, treeB.roots, treeA, treeB, nameOf)
    .reverse()
    .map((group) => ({ group, depth: 0 }));
  while (stack.length) {
    const { group, depth } = stack.pop()!;
    all.push({
      row: rowOf(group, depth, treeA, treeB, pairs, nameOf),
      deltaMs: total(group.b, sharesB.of) - total(group.a, sharesA.of),
    });
    if (group.a.length && group.b.length) common += group.a.length + group.b.length;
    const children = groupsOf(childrenOf(group.a), childrenOf(group.b), treeA, treeB, nameOf);
    for (let index = children.length - 1; index >= 0; index--) stack.push({ group: children[index], depth: depth + 1 });
  }

  let kept = all;
  if (all.length > maxRows) {
    // The deepest go first, so every row kept still has the one above it; sorting keeps the order within a depth.
    const shown = new Set([...all].sort((x, y) => x.row.depth - y.row.depth).slice(0, maxRows));
    kept = all.filter((row) => shown.has(row));
  }
  const durationDeltaMs = roundMs(treeB.durationMs - treeA.durationMs);
  const causes = causesOf(all, kept, sharesB.gapMs - sharesA.gapMs).slice(0, maxCauses);
  const labelA = traceLabel(a.traceId, treeA);
  const labelB = traceLabel(b.traceId, treeB);
  return {
    a: labelA,
    b: labelB,
    durationDeltaMs,
    rows: kept.map(({ row }) => row),
    omitted: { rows: all.length - kept.length, spans: treeA.omitted + treeB.omitted },
    causes,
    otherMs: roundMs(durationDeltaMs - causes.reduce((sum, cause) => sum + cause.deltaMs, 0)),
    common: likeness(labelA, labelB, common, treeA.nodes.length + treeB.nodes.length),
  };
}

/** Span names with their ids starred, so `GET /orders/12` lines up with `GET /orders/13`; each name is read once. */
function operationNames(): (node: SpanNode) => string {
  const names = new Map<string, string>();
  return ({ span: { name } }) => {
    let key = names.get(name);
    if (key === undefined) names.set(name, (key = operationKey(name)));
    return key;
  };
}

const childrenOf = (nodes: readonly SpanNode[]) => {
  const children: SpanNode[] = [];
  for (const node of nodes) for (const child of node.children) children.push(child);
  return nodes.length > 1 ? children.sort(compareNodes) : children;
};

/** Siblings of both traces by service and operation, in the order `a` made them, with those only `b` made in between. */
function groupsOf(
  a: readonly SpanNode[],
  b: readonly SpanNode[],
  treeA: SpanTree,
  treeB: SpanTree,
  nameOf: (node: SpanNode) => string,
): Group[] {
  const groups = new Map<string, Group>();
  const add = (nodes: readonly SpanNode[], side: 'a' | 'b') => {
    for (const node of nodes) {
      const key = `${node.span.service}\0${nameOf(node)}`;
      let group = groups.get(key);
      if (!group) groups.set(key, (group = { key, a: [], b: [] }));
      group[side].push(node);
    }
  };
  add(a, 'a');
  add(b, 'b');
  const began = (group: Group) =>
    group.a.length ? group.a[0].startMs - treeA.startMs : group.b[0].startMs - treeB.startMs;
  return [...groups.values()].sort((x, y) => began(x) - began(y) || byText(x.key, y.key));
}

const total = (nodes: readonly SpanNode[], ms: (node: SpanNode) => number) =>
  nodes.reduce((sum, node) => sum + ms(node), 0);

function sideOf(nodes: readonly SpanNode[], tree: SpanTree): ComparedSide | undefined {
  if (!nodes.length) return undefined;
  return {
    count: nodes.length,
    durationMs: roundMs(total(nodes, durationOf)),
    selfMs: roundMs(total(nodes, (node) => node.selfMs)),
    errors: nodes.filter(failed).length,
    spanId: nodes[0].span.spanId,
    offsetMs: roundMs(nodes[0].startMs - tree.startMs),
  };
}

function rowOf(
  group: Group,
  depth: number,
  treeA: SpanTree,
  treeB: SpanTree,
  maxPairs: number,
  nameOf: (node: SpanNode) => string,
): ComparedRow {
  const a = sideOf(group.a, treeA);
  const b = sideOf(group.b, treeB);
  const members = [...group.a, ...group.b];
  const [first] = members;
  const { name, service } = first.span;
  const most = Math.max(group.a.length, group.b.length);
  const compared = (node: SpanNode): ComparedSpan => ({
    spanId: node.span.spanId,
    durationMs: durationOf(node),
    error: failed(node),
  });
  return {
    depth,
    service,
    name: members.every((node) => node.span.name === name) ? name : nameOf(first),
    in: a && b ? 'both' : a ? 'a' : 'b',
    ...(a ? { a } : {}),
    ...(b ? { b } : {}),
    durationDeltaMs: roundMs((b?.durationMs ?? 0) - (a?.durationMs ?? 0)),
    selfDeltaMs: roundMs((b?.selfMs ?? 0) - (a?.selfMs ?? 0)),
    ...(most > 1 && a && b
      ? {
          pairs: Array.from({ length: Math.min(most, maxPairs) }, (_, index) => ({
            ...(group.a[index] ? { a: compared(group.a[index]) } : {}),
            ...(group.b[index] ? { b: compared(group.b[index]) } : {}),
          })),
          ...(most > maxPairs ? { pairsOmitted: most - maxPairs } : {}),
        }
      : {}),
  };
}

/**
 * The part of a trace's duration each span accounts for: every instant is divided evenly among the spans at work in
 * it, those running with no child running. With `gapMs`, when no span ran, the parts add up to the whole trace, which
 * self times do not where calls ran at once.
 */
function timeShares(tree: SpanTree): { of(node: SpanNode): number; gapMs: number } {
  const edges: { at: number; node: SpanNode; step: 1 | -1 }[] = [];
  for (const node of tree.nodes) {
    // What is left of the span between its children, which are in order of their start.
    let from = node.startMs;
    for (const child of node.children) {
      if (child.endMs <= from) continue;
      if (child.startMs >= node.endMs) break;
      if (child.startMs > from) {
        edges.push({ at: from, node, step: 1 }, { at: child.startMs, node, step: -1 });
      }
      from = child.endMs;
    }
    if (from < node.endMs) edges.push({ at: from, node, step: 1 }, { at: node.endMs, node, step: -1 });
  }
  edges.sort((x, y) => x.at - y.at);
  const shares = new Map<SpanNode, number>();
  let working = 0,
    gapMs = 0,
    each = 0,
    last = tree.startMs;
  for (const { at, node, step } of edges) {
    // `each` is what one span working all along would have so far; a span's part is how far it rose while it worked.
    if (working) each += (at - last) / working;
    else gapMs += at - last;
    last = at;
    working += step;
    shares.set(node, (shares.get(node) ?? 0) - step * each);
  }
  return { of: (node) => shares.get(node) ?? 0, gapMs };
}

/** Every row's part of the difference in total time, the largest first, without those too small to matter. */
function causesOf(all: readonly Row[], kept: readonly Row[], gapMs: number): ComparedCause[] {
  const places = new Map(kept.map((row, index) => [row, index]));
  const causes: ComparedCause[] = [];
  for (const entry of all) {
    const { row } = entry;
    const deltaMs = roundMs(entry.deltaMs);
    if (!deltaMs) continue;
    const place = places.get(entry);
    causes.push({
      kind: kindOf(row, deltaMs),
      ...(place !== undefined ? { row: place } : {}),
      service: row.service,
      name: row.name,
      countA: row.a?.count ?? 0,
      countB: row.b?.count ?? 0,
      deltaMs,
    });
  }
  if (roundMs(gapMs)) causes.push({ kind: 'gap', countA: 0, countB: 0, deltaMs: roundMs(gapMs) });
  causes.sort(
    (x, y) =>
      Math.abs(y.deltaMs) - Math.abs(x.deltaMs) ||
      byText(x.service ?? '', y.service ?? '') ||
      byText(x.name ?? '', y.name ?? ''),
  );
  const least = Math.abs(causes[0]?.deltaMs ?? 0) / 100;
  return causes.filter((cause) => Math.abs(cause.deltaMs) >= least);
}

function kindOf(row: ComparedRow, deltaMs: number): CauseKind {
  const { a, b } = row;
  if (!a) return 'added';
  if (!b) return 'removed';
  const more = b.count - a.count;
  // A different number of calls explains the change when, at the self time each took before, it makes up half of it.
  const byCount = more * (a.selfMs / a.count);
  if (more && Math.sign(more) === Math.sign(deltaMs) && Math.abs(byCount) * 2 >= Math.abs(row.selfDeltaMs))
    return more > 0 ? 'moreCalls' : 'fewerCalls';
  return deltaMs > 0 ? 'slower' : 'faster';
}

function likeness(a: TraceLabel, b: TraceLabel, common: number, spans: number): TraceComparison['common'] {
  const share = spans ? Math.round((common / spans) * 1000) / 1000 : 0;
  const sameOperation = !!a.spans && !!b.spans && sameName(a, b);
  const gone = [a, b].filter((side) => !side.spans).map((side) => side.traceId);
  const alike = !gone.length && share >= ALIKE;
  if (alike) return { share, sameOperation, alike };
  const note = gone.length
    ? `No spans are retained for ${[...new Set(gone)].join(' or ')}, so there is nothing to compare.`
    : `These traces have little in common: ${common.toLocaleString()} of their ${plural(spans, 'span')} are on the same path in both.${
        sameOperation ? '' : ` One is ${a.name} in ${a.service}, the other ${b.name} in ${b.service}.`
      }`;
  return { share, sameOperation, alike, note };
}

const sameName = (a: { name?: string; service?: string }, b: { name?: string; service?: string }) =>
  a.service === b.service && (a.name === b.name || operationKey(a.name ?? '') === operationKey(b.name ?? ''));

/** Why a trace is worth comparing with. */
export type CandidateReason =
  /** The middle duration of the operation's other traces. */
  | 'median'
  | 'fastest'
  | 'slowest'
  /** The last one before it. */
  | 'previous'
  /** For a trace with errors, the newest without any. */
  | 'noErrors';

export interface CompareCandidate {
  traceId: string;
  reasons: CandidateReason[];
  startMs?: number;
  durationMs: number;
  spans: number;
  errors: number;
}

export interface CompareCandidates {
  traceId: string;
  /** The operation it serves; missing when none of its spans are retained. */
  name?: string;
  service?: string;
  /** How many other retained traces serve the same operation. */
  total: number;
  /** The best to compare with first; one trace can be there for several reasons. */
  candidates: CompareCandidate[];
}

/**
 * Traces to compare a trace with, from the others that began with the same operation in the same service.
 *
 * @param traces The retained traces, as `summarizeTraces` describes them.
 */
export function compareCandidates(traceId: string, traces: readonly TraceSummary[]): CompareCandidates {
  const subject = traces.find((trace) => trace.traceId === traceId && trace.spans);
  if (!subject) return { traceId, total: 0, candidates: [] };
  const others = traces.filter((trace) => trace !== subject && trace.spans && sameName(trace, subject));
  const byDuration = [...others].sort((a, b) => a.durationMs - b.durationMs || byText(a.traceId, b.traceId));
  const newestFirst = [...others].sort((a, b) => (b.startMs ?? 0) - (a.startMs ?? 0) || byText(a.traceId, b.traceId));
  const chosen = new Map<TraceSummary, CandidateReason[]>();
  const choose = (reason: CandidateReason, trace: TraceSummary | undefined) => {
    if (trace) chosen.set(trace, [...(chosen.get(trace) ?? []), reason]);
  };
  if (subject.errors)
    choose(
      'noErrors',
      newestFirst.find((trace) => !trace.errors),
    );
  choose('median', byDuration[(byDuration.length - 1) >> 1]);
  choose(
    'previous',
    newestFirst.find((trace) => (trace.startMs ?? 0) < (subject.startMs ?? 0)),
  );
  choose('fastest', byDuration[0]);
  choose('slowest', byDuration.at(-1));
  return {
    traceId,
    name: subject.name,
    service: subject.service,
    total: others.length,
    candidates: [...chosen].map(([trace, reasons]) => ({
      traceId: trace.traceId,
      reasons,
      ...(trace.startMs !== undefined ? { startMs: trace.startMs } : {}),
      durationMs: trace.durationMs,
      spans: trace.spans,
      errors: trace.errors,
    })),
  };
}
