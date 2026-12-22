import assert from 'node:assert/strict';
import test from 'node:test';
import { byTrace, testSpan as span } from '../../test/spans';
import type { Attributes, Span } from './otlp';
import { serviceMap, tracesThrough, type ServiceMap } from './service-map';
import { spanPeer } from './span-peers';

const map = (spans: Span[], options = {}) => serviceMap(byTrace(spans), options);
const edges = (result: ServiceMap) =>
  result.edges.map((edge) => `${edge.from} -${edge.kind === 'call' ? '' : 'm'}> ${edge.to} ×${edge.count}`).sort();
const node = (result: ServiceMap, id: string) => result.nodes.find((candidate) => candidate.id === id)!;
const client = (attributes: Attributes) => span('c', 'api', 'call', [0, 1], { kind: 'client', attributes });

/** `web` calls `api`, which queries a database, in trace `trace`. */
const checkout = (trace: string, ms: number, error = false): Span[] => [
  span('w', 'web', 'GET /', [0, ms + 20], { trace, kind: 'server' }),
  span('wc', 'web', 'GET', [5, ms + 15], {
    trace,
    kind: 'client',
    parent: 'w',
    attributes: { 'server.address': 'api.internal', 'server.port': 8080 },
  }),
  span('a', 'api', 'GET /orders', [10, ms + 10], { trace, kind: 'server', parent: 'wc', error }),
  span('q', 'api', 'SELECT', [12, 22], {
    trace,
    kind: 'client',
    parent: 'a',
    attributes: { 'db.system.name': 'postgresql', 'db.namespace': 'shop', 'server.address': 'db', 'server.port': 5432 },
  }),
];

test('calls between services are counted with their errors and latency as the caller saw it', () => {
  const result = map([...checkout('1', 100), ...checkout('2', 300, true), ...checkout('3', 200)]);
  assert.deepEqual(edges(result), ['service:api -> database:postgresql|db|shop ×3', 'service:web -> service:api ×3']);
  const call = result.edges.find((edge) => edge.to === 'service:api')!;
  assert.deepEqual(
    [call.errors, call.p50, call.p95, call.example],
    [1, 210, 310, { traceId: '2', spanId: 'a' }],
    'the client spans are 10 ms longer than the server’s, and the example is the one that failed',
  );
  assert.deepEqual(node(result, 'service:web'), {
    id: 'service:web',
    kind: 'service',
    name: 'web',
    spans: 6,
    roots: 3,
    count: 3,
    errors: 0,
    p50: 220,
    p95: 320,
    layer: 0,
  });
  assert.deepEqual(node(result, 'database:postgresql|db|shop'), {
    id: 'database:postgresql|db|shop',
    kind: 'database',
    name: 'shop',
    system: 'postgresql',
    address: 'db',
    count: 3,
    errors: 0,
    p50: 10,
    p95: 10,
    layer: 2,
  });
  assert.deepEqual([result.traces, result.spans, result.orphans, result.unnamed], [3, 12, 0, 0]);
});

test('current and older attribute names lead to the same node', () => {
  for (const [now, before] of [
    [
      { 'db.system.name': 'postgresql', 'db.namespace': 'shop', 'server.address': 'db', 'server.port': 5432 },
      { 'db.system': 'postgresql', 'db.name': 'shop', 'net.peer.name': 'DB' },
    ],
    [
      { 'server.address': 'api.stripe.com', 'server.port': 443 },
      { 'http.url': 'https://user:pw@api.stripe.com/v1/charges?key=1' },
    ],
    [{ 'url.full': 'http://localhost:9000/x' }, { 'net.peer.name': 'localhost', 'net.peer.port': 9000 }],
    [{ 'http.host': 'localhost:9000' }, { 'server.address': 'localhost', 'server.port': '9000' }],
    [{ 'network.peer.address': '10.0.0.4' }, { 'net.sock.peer.addr': '10.0.0.4' }],
    [{ 'service.peer.name': 'ledger' }, { 'peer.service': 'ledger' }],
    [
      { 'messaging.system': 'kafka', 'messaging.destination.name': 'orders', 'messaging.operation.type': 'receive' },
      { 'messaging.system': 'kafka', 'messaging.destination': 'orders', 'messaging.operation': 'receive' },
    ],
    [{ 'gen_ai.provider.name': 'anthropic' }, { 'gen_ai.system': 'anthropic' }],
  ] as [Attributes, Attributes][]) {
    const peer = spanPeer(client(now));
    assert.ok(peer);
    assert.equal(spanPeer(client(before))?.id, peer.id);
  }
});

test('names are readable, bounded, and never hold credentials', () => {
  const name = (attributes: Attributes) => spanPeer(client(attributes))?.name;
  assert.equal(name({ 'url.full': ['https://me', 'hunter@api.example.com:8443/x'].join(':') }), 'api.example.com:8443');
  assert.equal(name({ 'url.full': 'http://[::1]:4000/x' }), '[::1]:4000');
  assert.equal(name({ 'db.system': 'redis', 'db.namespace': '0', 'server.address': 'cache' }), 'cache');
  assert.equal(name({ 'db.system': 'SQLite' }), 'sqlite');
  assert.equal(name({ 'server.address': 'x'.repeat(5000) })!.length, 200);
  assert.equal(name({ 'messaging.system': 'sqs' }), 'sqs');
  assert.equal(
    name({ 'messaging.destination.name': 'amq.gen-1', 'messaging.destination.temporary': true }),
    '(temporary)',
  );
  assert.equal(
    name({ 'messaging.destination.name': 'eu.orders', 'messaging.destination.template': '{region}.orders' }),
    '{region}.orders',
  );
  assert.equal(name({ 'server.address': '  ', 'http.request.method': 'GET', 'rpc.service': 'S3' }), 'S3');
  assert.equal(spanPeer(client({ 'messaging.system': 'sqs', 'messaging.operation.type': 'settle' })), undefined);
  assert.equal(spanPeer(span('s', 'api', 'x', [0, 1], { attributes: { 'server.address': 'api' } })), undefined);
});

test('a host that sends its own spans is that service even when a call’s server span is missing', () => {
  const lost = checkout('2', 50).slice(0, 2);
  const result = map([...checkout('1', 100), ...lost]);
  assert.ok(edges(result).includes('service:web -> service:api ×2'));
  assert.equal(
    result.nodes.some((candidate) => candidate.kind === 'external'),
    false,
  );

  // A gateway in front of two services answers for neither.
  const behind = (trace: string, service: string) => [
    span('c', 'web', 'GET', [0, 9], { trace, kind: 'client', attributes: { 'server.address': 'gateway' } }),
    ...(service ? [span('s', service, 'GET /', [1, 8], { trace, kind: 'server', parent: 'c' })] : []),
  ];
  const gateway = map([...behind('1', 'a'), ...behind('2', 'b'), ...behind('3', 'b'), ...behind('4', '')]);
  assert.deepEqual(edges(gateway), [
    'service:web -> external:gateway ×1',
    'service:web -> service:a ×1',
    'service:web -> service:b ×2',
  ]);

  const named = map([
    ...checkout('1', 100),
    span('c', 'web', 'GET', [0, 9], { trace: '2', kind: 'client', attributes: { 'peer.service': 'api' } }),
  ]);
  assert.ok(edges(named).includes('service:web -> service:api ×2'));
});

test('a client inside another client is one call, by the outer one’s name', () => {
  const chat = [
    span('chat', 'app', 'chat', [0, 100], { kind: 'client', attributes: { 'gen_ai.provider.name': 'anthropic' } }),
    span('http', 'app', 'POST', [1, 99], {
      kind: 'client',
      parent: 'chat',
      attributes: { 'server.address': 'api.anthropic.com' },
    }),
  ];
  // An outer client that names nothing leaves it to the inner one, in whatever order they came.
  const unnamed = [
    span('in', 'app', 'POST', [1, 99], {
      trace: '2',
      kind: 'client',
      parent: 'out',
      attributes: { 'peer.service': 'x' },
    }),
    span('out', 'app', 'sdk', [0, 100], { trace: '2', kind: 'client' }),
    span('lost', 'app', 'sdk', [0, 100], { trace: '3', kind: 'client' }),
  ];
  const result = map([...chat, ...unnamed]);
  assert.deepEqual(edges(result), ['service:app -> external:anthropic ×1', 'service:app -> external:x ×1']);
  assert.equal(result.unnamed, 1);
  // And one whose inner client reached a service that sends spans called that service.
  const sdk = map([
    span('sdk', 'web', 'getOrders', [0, 50], { kind: 'client', attributes: { 'server.address': 'orders.sdk' } }),
    span('http', 'web', 'GET', [1, 49], { kind: 'client', parent: 'sdk' }),
    span('serve', 'api', 'GET /', [2, 48], { kind: 'server', parent: 'http' }),
  ]);
  assert.deepEqual(edges(sdk), ['service:web -> service:api ×1']);
  assert.equal(sdk.unnamed, 0);
});

test('messages go through the queue they name, joined to their producer by parent, by link, or by the queue alone', () => {
  const kafka = { 'messaging.system': 'kafka', 'messaging.destination.name': 'orders' };
  const send = (id: string, service: string, attributes: Attributes = kafka) =>
    span(id, service, 'send', [0, 2], { kind: 'producer', trace: id, attributes });
  const through = map([
    send('1', 'shop'),
    span('r1', 'mail', 'process', [50, 90], { trace: '1', parent: '1', kind: 'consumer', attributes: kafka }),
    send('2', 'shop'),
    span('r2', 'mail', 'process', [50, 90], { trace: 'x', kind: 'consumer', attributes: kafka }),
    // Receiving and then processing is one message.
    span('r3', 'mail', 'process', [51, 80], { trace: 'x', parent: 'r2', kind: 'consumer', attributes: kafka }),
  ]);
  assert.deepEqual(edges(through), [
    'queue:kafka|orders -m> service:mail ×2',
    'service:shop -m> queue:kafka|orders ×2',
  ]);
  assert.deepEqual(
    through.nodes.map((n) => [n.name, n.count, n.layer]),
    [
      ['mail', 2, 2],
      ['shop', 2, 0],
      ['orders', 2, 1],
    ],
  );

  // The broker calls the consumer's queue something else.
  const exchange = map([
    send('1', 'shop', { 'messaging.system': 'rabbitmq', 'messaging.destination.name': 'orders:new' }),
    span('r', 'mail', 'process', [5, 9], {
      trace: 'y',
      kind: 'consumer',
      links: [{ traceId: '1', spanId: '1' }],
      attributes: { 'messaging.system': 'rabbitmq', 'messaging.destination.name': 'orders:new:mail' },
    }),
  ]);
  assert.deepEqual(edges(exchange), [
    'queue:rabbitmq|orders:new -m> service:mail ×1',
    'service:shop -m> queue:rabbitmq|orders:new ×1',
  ]);

  // Only the consumer names the queue; two consumers of one message are not two sends.
  const half = map([
    send('1', 'shop', {}),
    span('r', 'mail', 'process', [5, 9], { trace: '1', parent: '1', kind: 'consumer', attributes: kafka }),
    span('s', 'stock', 'process', [5, 9], { trace: '1', parent: '1', kind: 'consumer', attributes: kafka }),
  ]);
  assert.deepEqual(edges(half), [
    'queue:kafka|orders -m> service:mail ×1',
    'queue:kafka|orders -m> service:stock ×1',
    'service:shop -m> queue:kafka|orders ×1',
  ]);
  assert.equal(half.unnamed, 0);

  // Nobody does: a batch linked to three messages of two services, and one no longer retained.
  const direct = map([
    send('1', 'shop', {}),
    send('2', 'shop', {}),
    send('3', 'web', {}),
    span('r', 'mail', 'process', [5, 9], {
      trace: 'z',
      kind: 'consumer',
      links: ['1', '2', '3', 'gone'].map((id) => ({ traceId: id, spanId: id })),
    }),
  ]);
  assert.deepEqual(edges(direct), ['service:shop -m> service:mail ×1', 'service:web -m> service:mail ×1']);
  assert.equal(direct.unnamed, 0);

  // A client that polls takes messages; acknowledging one is no message.
  const poll = map([
    span('p', 'mail', 'receive', [0, 5], {
      kind: 'client',
      attributes: { ...kafka, 'messaging.operation.type': 'receive' },
    }),
    span('ack', 'mail', 'ack', [6, 7], {
      kind: 'client',
      attributes: { ...kafka, 'messaging.operation.type': 'settle' },
    }),
  ]);
  assert.deepEqual(edges(poll), ['queue:kafka|orders -m> service:mail ×1']);
  assert.equal(poll.unnamed, 0);
});

test('a service that calls itself, services that call each other, and missing parents', () => {
  const result = map([
    span('a', 'api', 'GET /', [0, 100], { kind: 'server' }),
    span('ac', 'api', 'GET', [10, 40], { kind: 'client', parent: 'a' }),
    span('a2', 'api', 'GET /inner', [11, 39], { kind: 'server', parent: 'ac' }),
    // One request, spanned by the HTTP server and again by the framework in it.
    span('mw', 'api', 'GET /inner', [12, 38], { kind: 'server', parent: 'a2' }),
    span('bc', 'api', 'GET', [40, 90], { kind: 'client', parent: 'a' }),
    span('b', 'billing', 'GET /', [41, 89], { kind: 'server', parent: 'bc' }),
    span('cb', 'billing', 'POST', [50, 60], { kind: 'client', parent: 'b' }),
    span('a3', 'api', 'POST /callback', [51, 59], { kind: 'server', parent: 'cb' }),
    span('lost', 'stock', 'GET /', [0, 5], { kind: 'server', parent: 'gone' }),
  ]);
  assert.deepEqual(edges(result), [
    'service:api -> service:api ×1',
    'service:api -> service:billing ×1',
    'service:billing -> service:api ×1',
  ]);
  assert.equal(node(result, 'service:api').count, 3);
  assert.equal(result.orphans, 1);
  assert.deepEqual(
    result.nodes.map((n) => [n.name, n.layer]),
    [
      ['api', 0],
      ['billing', 1],
      ['stock', 0],
    ],
    'where requests begin is first even when something calls it back',
  );
});

test('loops of parents and one client span over several calls are counted once each', () => {
  const loop = map([
    span('x', 'a', 'x', [0, 9], { kind: 'client', parent: 'y', attributes: { 'peer.service': 'far' } }),
    span('y', 'a', 'y', [0, 9], { kind: 'client', parent: 'x', attributes: { 'peer.service': 'far' } }),
  ]);
  assert.deepEqual(edges(loop), ['service:a -> external:far ×1']);
  const retried = map([
    span('c', 'web', 'GET', [0, 100], { kind: 'client', error: true }),
    span('one', 'api', 'GET /', [0, 10], { kind: 'server', parent: 'c', error: true }),
    span('two', 'api', 'GET /', [50, 70], { kind: 'server', parent: 'c' }),
  ]);
  const [edge] = retried.edges;
  assert.deepEqual([edge.count, edge.errors, edge.p95], [2, 1, 20], 'by each server’s own time and status');
});

test('a map past its limits keeps the newest traces, services, and busiest calls, and says what it left out', () => {
  const calls = Array.from({ length: 40 }, (_, i) =>
    span(`c${i}`, 'crawler', 'GET', [0, 1], {
      trace: `t${i}`,
      kind: 'client',
      attributes: { 'server.address': i < 10 ? 'often.example' : `host${i}.example` },
    }),
  );
  const result = map(calls, { nodes: 5, edges: 3 });
  assert.deepEqual([result.nodes.length, result.edges.length], [5, 3]);
  assert.deepEqual([result.nodes[0].name, result.nodes[1].name], ['crawler', 'often.example']);
  assert.deepEqual(result.omitted, { spans: 0, nodes: 27, edges: 28 });
  const read = map(calls, { spans: 4 });
  assert.deepEqual([read.spans, read.traces, read.omitted.spans], [4, 4, 36]);
  assert.ok(read.nodes.some((n) => n.name === 'host39.example'));
  assert.deepEqual(map([]), {
    nodes: [],
    edges: [],
    traces: 0,
    spans: 0,
    orphans: 0,
    unnamed: 0,
    omitted: { spans: 0, nodes: 0, edges: 0 },
  });
});

test('the traces behind a node or an edge are those its count comes from', () => {
  const spans = [
    ...checkout('t1', 100),
    ...checkout('t2', 50, true),
    span('only', 'web', 'GET /health', [0, 1], { trace: 't3', kind: 'server' }),
    span('p', 'api', 'send', [0, 1], { trace: 't4', kind: 'producer', attributes: { 'messaging.system': 'kafka' } }),
  ];
  const result = map(spans);
  const through = (to: string, from?: string) =>
    [...tracesThrough(byTrace(spans), { to, ...(from ? { from } : {}) })].sort();
  assert.deepEqual(through('service:web'), ['t1', 't2', 't3']);
  assert.deepEqual(through('service:api'), ['t1', 't2', 't4']);
  assert.deepEqual(through('service:api', 'service:web'), ['t1', 't2']);
  const database = result.nodes.find(({ kind }) => kind === 'database')!.id;
  assert.deepEqual(through(database), ['t1', 't2']);
  assert.deepEqual(through(database, 'service:web'), []);
  assert.deepEqual(through(result.nodes.find(({ kind }) => kind === 'queue')!.id), ['t4']);
  assert.deepEqual(through('service:gone'), []);
});
