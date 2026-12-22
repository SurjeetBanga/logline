import { flameGraph } from '../../core/otel/flame-graph';
import type { Span } from '../../core/otel/otlp';
import { serviceMap } from '../../core/otel/service-map';
import { compareCandidates, compareTraces } from '../../core/otel/trace-compare';
import { buildTrace, spanDetail, summarizeTraces } from '../../core/otel/traces';
import type { TraceViewRequest } from '../../protocol/trace-view-messages';
import { byTrace, testSpan } from '../spans';

// Received spans for the Requests tab's service map, flame graph, and comparison, and the host's answers about them,
// made by the code that makes them in the extension.

const T0 = Date.UTC(2026, 0, 5, 10, 40);
const traceId = (index: number) => `4bf92f3577b34da6a3ce929d0e0e47${(0x10 + index).toString(16)}`;

/** One checkout: a web server, the orders service behind it, and what that calls. */
function checkout(index: number, queries: number, charge: number, failed = false): Span[] {
  const at = T0 + index * 4000;
  const trace = traceId(index);
  const spans: Span[] = [];
  const add = (service: string, name: string, from: number, to: number, more: Parameters<typeof testSpan>[4] = {}) => {
    const id = `${index}-${spans.length}`;
    spans.push(testSpan(id, service, name, [at + from, at + to], { trace, ...more }));
    return id;
  };
  const shop = { 'db.system': 'postgresql', 'db.name': 'shop', 'net.peer.name': 'db' };
  const queue = { 'messaging.system': 'kafka', 'messaging.destination.name': 'orders' };
  const charged = 6 + queries * 9;
  const end = charged + charge + 8;
  const error = failed;
  const root = add('web', 'POST /checkout', 0, end + 6, { kind: 'server', error });
  const call = add('web', 'POST', 2, end + 4, { kind: 'client', parent: root, error });
  const orders = add('orders', 'POST /orders', 3, end + 2, { kind: 'server', parent: call, error });
  const redis = { 'db.system.name': 'redis', 'server.address': 'cache' };
  add('orders', 'GET cart', 4, 6, { kind: 'client', parent: orders, attributes: redis });
  for (let query = 0; query < queries; query++)
    add('orders', 'SELECT items', 6 + query * 9, 14 + query * 9, { kind: 'client', parent: orders, attributes: shop });
  const card = add('orders', 'charge card', charged, charged + charge + 2, { parent: orders });
  const stripe = { 'url.full': 'https://api.stripe.com/v1/charges' };
  add('orders', 'POST', charged + 1, charged + charge + 1, { kind: 'client', parent: card, attributes: stripe, error });
  // The audit write runs beside the charge.
  add('orders', 'INSERT audit', charged + 4, charged + 20, { kind: 'client', parent: orders, attributes: shop });
  if (failed) return spans;
  const sent = add('orders', 'send orders', end - 2, end, { kind: 'producer', parent: orders, attributes: queue });
  add('mailer', 'process orders', end + 10, end + 40, { kind: 'consumer', parent: sent, attributes: queue });
  return spans;
}

const checkouts = [
  checkout(0, 3, 60),
  checkout(1, 3, 70),
  checkout(2, 2, 55),
  checkout(3, 3, 420, true),
  checkout(4, 4, 64),
  checkout(5, 3, 62),
  checkout(6, 12, 180),
];

/** The slow checkout, and the failed one. */
export const SLOW = traceId(6);
export const FAILED = traceId(3);

/** A trace of a few calls at once, a caller whose clock is behind, a span with no caller, and many short spans. */
const odd = [
  testSpan('root', 'gateway', 'GET /search across every index of the catalogue', [T0, T0 + 400], { trace: 'odd' }),
  ...['books', 'music', 'games'].map((name, index) =>
    testSpan(name, `search-${name}`, `query ${name}`, [T0 + 20 + index * 10, T0 + 200 + index * 40], {
      trace: 'odd',
      parent: 'root',
      kind: 'server',
      error: name === 'music',
    }),
  ),
  testSpan('early', 'ranking', 'rank results', [T0 - 60, T0 + 40], { trace: 'odd', parent: 'root', kind: 'server' }),
  testSpan('lost', 'audit', 'write audit entry', [T0 + 250, T0 + 300], { trace: 'odd', parent: 'never-received' }),
  ...Array.from({ length: 40 }, (_, index) =>
    testSpan(`tick-${index}`, 'gateway', 'read cache', [T0 + 340 + index * 0.1, T0 + 340.05 + index * 0.1], {
      trace: 'odd',
      parent: 'root',
    }),
  ),
];

/** One trace of 2,000 spans, each long enough to draw: 990 calls one after another, all but a few with a call beneath. */
const wide = [
  testSpan('w', 'batch', 'import everything', [T0, T0 + 10_000], { trace: 'wide' }),
  ...Array.from({ length: 1999 }, (_, index) => {
    const at = T0 + (index % 990) * 10.1;
    const under = Math.floor(index / 990);
    const parent = under ? `w${index - 990}` : 'w';
    return testSpan(`w${index}`, `worker-${index % 3}`, `import row ${index}`, [at, at + 10.05], {
      trace: 'wide',
      parent,
    });
  }),
];

const all = [...checkouts.flat(), ...odd, ...wide];
const traces = new Map(byTrace(all));
const spansOf = (id: string) => traces.get(id) ?? [];
const summaries = summarizeTraces(traces.entries(), [], Infinity);

/** The host's answer to a request about a trace, or none for another kind of request. */
export function answer(request: { type: string; [key: string]: unknown }): object | undefined {
  const asked = request as TraceViewRequest | { type: 'trace' | 'span'; traceId: string; spanId: string };
  switch (asked.type) {
    case 'trace':
      return { type: 'trace', trace: buildTrace(asked.traceId, spansOf(asked.traceId), []) };
    case 'span': {
      const { traceId, spanId } = asked;
      return { type: 'span', traceId, spanId, detail: spanDetail(spansOf(traceId), spanId) };
    }
    case 'serviceMap':
      return { ...checkoutMap, requestId: asked.requestId };
    case 'flameGraph':
      return { type: 'flameGraph', graph: flameGraph(asked.traceId, spansOf(asked.traceId)) };
    case 'compareCandidates':
      return { type: 'compareCandidates', ...compareCandidates(asked.traceId, summaries) };
    case 'compareTraces': {
      const side = (id: string) => ({ traceId: id, spans: spansOf(id) });
      return { type: 'compareTraces', comparison: compareTraces(side(asked.a), side(asked.b)) };
    }
  }
}

/** The checkouts' map. */
export const checkoutMap = { type: 'serviceMap', map: serviceMap(checkouts.map((spans) => [spans[0].traceId, spans])) };

/** The Requests tab's list of the traces here. */
export const checkoutList = {
  type: 'traces',
  operations: [],
  operationTotal: 1,
  requests: summaries.map(({ traceId, name, services, startMs, durationMs, spans, errors }) => ({
    traceId,
    name,
    operation: name,
    services,
    startMs,
    durationMs,
    spans,
    logs: 0,
    errors,
  })),
  total: summaries.length,
  withSpans: summaries.length,
};

const mapOf = (spans: Span[]) => ({ type: 'serviceMap', map: serviceMap(byTrace(spans)) });

/** A call from one service to another, as its two spans. */
function called(from: string, to: string, index: number): Span[] {
  const trace = `call-${index}`;
  return [
    testSpan(`${index}a`, from, `GET /${to}`, [0, 40 + (index % 90)], {
      trace,
      kind: 'client',
      error: index % 17 === 0,
    }),
    testSpan(`${index}b`, to, `GET /${to}`, [2, 30 + (index % 90)], { trace, kind: 'server', parent: `${index}a` }),
  ];
}

/** A map as large as the host sends: 100 services and 300 kinds of call. */
export const largeMap = mapOf(
  Array.from({ length: 300 }, (_, index) => {
    const from = index % 100;
    return called(`service-${from}`, `service-${(from * 3 + 1 + Math.floor(index / 100) * 7) % 100}`, index);
  }).flat(),
);

/** Services that call each other in a loop, and one that calls itself. */
export const loopMap = mapOf(
  [
    ['orders', 'stock'],
    ['stock', 'prices'],
    ['prices', 'orders'],
    ['stock', 'stock'],
  ].flatMap(([from, to], index) => called(from, to, index)),
);

/** One service, with nothing it called named, and a map of long names. */
export const lonelyMap = mapOf([
  testSpan('one', 'worker', 'tick', [0, 20], { trace: 'one' }),
  testSpan('two', 'worker', 'fetch', [1, 10], { trace: 'one', parent: 'one', kind: 'client' }),
  testSpan('three', 'worker', 'orphan', [1, 10], { trace: 'two', parent: 'gone' }),
]);
export const longMap = mapOf(
  called(
    'the-service-that-serves-the-public-website-of-the-european-region',
    'a-billing-service-whose-name-was-made-of-its-team-and-its-product-and-its-cluster',
    17,
  ),
);

/** Answers what a panel has posted since the last call, until it asks for nothing more. */
export function answering(
  posted: () => { type: string; [key: string]: unknown }[],
  receive: (message: Record<string, unknown>) => void,
) {
  let seen = 0;
  return () => {
    for (let messages = posted(); seen < messages.length; messages = posted()) {
      const message = messages[seen++];
      const reply =
        message.type === 'traces'
          ? { ...checkoutList, operation: message.operation, through: message.through }
          : answer(message);
      if (reply) receive(JSON.parse(JSON.stringify(reply)) as Record<string, unknown>);
    }
  };
}
