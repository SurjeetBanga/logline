import assert from 'node:assert/strict';
import test from 'node:test';
import { spanLine } from '../core/otel/otlp';
import { sharedSessionPrefix } from '../core/shared-session';
import type { TelemetryViews } from './telemetry-views';
import { fakeContext, fakeVscode } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

const fake = fakeVscode();
const notices = fake.messages.said;
const copied = fake.clipboard.written;
const { LogsController } = withVscode(
  fake.vscode,
  () => require('./logs-controller') as typeof import('./logs-controller'),
);

function setup(t: { after(fn: () => Promise<void>): void }) {
  fake.messages.clear();
  copied.length = 0;
  fake.settings.clear();
  // Terminal capture is on by default on this machine; these windows start with it turned off.
  fake.settings.set('logline.captureTerminals', false);
  fake.prompts.clear();
  const controller = new LogsController(fakeContext());
  t.after(() => controller.dispose());
  return controller;
}

test('traces, metrics, and telemetry findings read the window stores, and findings are cached', async (t) => {
  const controller = setup(t);
  const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
  controller.store.add({ level: 'info', id: 1, serverId: 'api', message: 'GET /orders', fields: { traceId } });
  assert.deepEqual(
    controller.requestList().requests.map((request) => request.traceId),
    [traceId],
  );
  assert.equal(controller.traceView(traceId.toUpperCase()).traceId, traceId);
  assert.deepEqual(controller.metricList(), []);
  const findings = controller.telemetryFindings();
  assert.equal(controller.telemetryFindings(), findings, 'unchanged stores reuse the last result');
});

const spanOf = (spanId: string, extra: Record<string, unknown> = {}) => ({
  traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
  spanId,
  name: `op ${spanId}`,
  kind: 2,
  startMs: 1000,
  endMs: 1050,
  service: 'api',
  events: [],
  status: { code: 0 },
  attributes: {},
  ...extra,
});

test('the request list is answered from the last answer until a span or a log arrives', async (t) => {
  const controller = setup(t);
  const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
  const first = controller.requestList();
  assert.equal(controller.requestList(), first, 'nothing new, the same list');
  controller.spans.add(spanOf('1111111111111111'));
  const withSpan = controller.requestList();
  assert.notEqual(withSpan, first);
  assert.deepEqual(
    withSpan.requests.map((request) => [request.traceId, request.spans]),
    [[traceId, 1]],
  );
  assert.equal(controller.requestList(), withSpan);
  controller.ingestion.accept(`{"msg":"handled","trace_id":"${traceId}"}`, 'stdout', {
    serverId: 'web',
    server: 'web',
    sessionId: 'r',
  });
  const withLog = controller.requestList();
  assert.notEqual(withLog, withSpan, 'a log is new too');
  assert.equal(withLog.requests[0].logs, 1);
  controller.clear();
  assert.deepEqual(controller.requestList().requests, [], 'clearing makes a new list');
});

test('requests come from plain logs, by operation, and a request id opens its logs as a timeline', async (t) => {
  const controller = setup(t);
  const accept = (line: string) =>
    controller.ingestion.accept(line, 'stdout', { serverId: 'web', server: 'web', sessionId: 'r' });
  accept('{"msg":"POST /checkout started","requestId":"req_7c1a"}');
  accept('{"msg":"Authorizing card","requestId":"req_7c1a"}');
  accept('{"msg":"POST /checkout completed","requestId":"req_7c1a","statusCode":200,"durationMs":182}');
  accept('GET /orders/12 200 4 ms');
  const list = controller.requestList();
  assert.deepEqual(
    list.operations.map((stat) => [stat.operation, stat.count]),
    [
      ['POST /checkout', 1],
      ['GET /orders/*', 1],
    ],
  );
  const checkout = controller.requestList('POST /checkout');
  assert.deepEqual(
    checkout.requests.map((request) => [request.requestId, request.status, request.durationMs, request.logs]),
    [['req_7c1a', 200, 182, 3]],
  );
  const timeline = controller.traceView('req_7c1a', 'requestId');
  assert.equal(timeline.traceId, 'req_7c1a');
  assert.deepEqual(
    timeline.logs.map((log) => log.message),
    ['POST /checkout started', 'Authorizing card', 'POST /checkout completed'],
  );
  assert.equal(timeline.spans.length, 0);
});

test('span rows shown in Logs do not use up the logs a trace or the trace list reads', async (t) => {
  const controller = setup(t);
  const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
  const logOnly = '00000000000000000000000000000abc';
  const accept = (line: string) =>
    controller.ingestion.accept(line, 'stdout', { serverId: 'web', server: 'web', sessionId: 'r' });
  for (let index = 0; index < 5; index++) accept(`{"msg":"log ${index}","trace_id":"${traceId}"}`);
  accept(`{"msg":"alone","trace_id":"${logOnly}"}`);
  // Newer than every log, and more of them than either read takes.
  for (let index = 0; index < 1100; index++) {
    const spanId = index.toString(16).padStart(16, '0');
    const span = spanOf(spanId);
    accept(spanLine(span));
    if (index < 3) controller.spans.add(span);
  }
  const view = controller.traceView(traceId);
  assert.deepEqual(
    view.logs.map((log) => log.message),
    ['log 0', 'log 1', 'log 2', 'log 3', 'log 4'],
    'every log is read, and no span row stands in for one',
  );
  assert.equal(view.logsLimited, undefined);
  const { requests } = controller.requestList();
  assert.ok(
    requests.some((request) => request.traceId === logOnly),
    'a trace known from its logs is still listed',
  );
  assert.equal(requests.find((request) => request.traceId === traceId)?.logs, 5);
});

test('the request list reads traces from more than a thousand logs, and counts those past the newest 200', async (t) => {
  const controller = setup(t);
  // Oldest first: the first trace is known only from a log 1,500 lines back.
  for (let index = 0; index < 1500; index++)
    controller.ingestion.accept(
      `{"msg":"log ${index}","trace_id":"${index.toString(16).padStart(32, '0')}"}`,
      'stdout',
      { serverId: 'web', server: 'web', sessionId: 'r' },
    );
  const list = controller.requestList();
  assert.equal(list.requests.length, 200, 'the list holds the newest');
  assert.equal(list.total, 1500, 'and every trace is counted, the oldest log included');
});

test('a trace with no retained spans still shows its span rows', async (t) => {
  const controller = setup(t);
  const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
  controller.ingestion.accept(spanLine(spanOf('1111111111111111')), 'stdout', {
    serverId: 'web',
    server: 'web',
    sessionId: 'r',
  });
  assert.equal(controller.traceView(traceId).logs.length, 1);
});

test('a trace says when it has more logs than the 500 it reads', async (t) => {
  const controller = setup(t);
  const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
  const accept = (index: number) =>
    controller.ingestion.accept(`{"msg":"log ${index}","trace_id":"${traceId}"}`, 'stdout', {
      serverId: 'web',
      server: 'web',
      sessionId: 'r',
    });
  for (let index = 0; index < 500; index++) accept(index);
  assert.equal(controller.traceView(traceId).logsLimited, undefined, 'exactly 500 is not cut');
  accept(500);
  const view = controller.traceView(traceId);
  assert.equal(view.logs.length, 500);
  assert.equal(view.logsLimited, true);
  assert.equal(view.logs.at(-1)?.message, 'log 500', 'the newest are kept');
});

test('a span is read in full by either case of its ids, and copied as an id or as redacted JSON', async (t) => {
  const controller = setup(t);
  const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
  // Built at runtime: secret-shaped literals are refused by push protection.
  const token = ['Bearer', 'x'.repeat(24)].join(' ');
  controller.spans.add(
    spanOf('aaaaaaaaaaaaaaaa', { attributes: { 'http.route': '/x', authorization: token }, scope: 'lib' }),
  );
  const detail = controller.spanDetail(traceId.toUpperCase(), 'AAAAAAAAAAAAAAAA')!;
  assert.deepEqual([detail.name, detail.scope, detail.attributes['http.route']], ['op aaaaaaaaaaaaaaaa', 'lib', '/x']);
  assert.equal(controller.spanDetail(traceId, 'bbbbbbbbbbbbbbbb'), undefined);

  await controller.copySpan(traceId.toUpperCase());
  await controller.copySpan(traceId, 'AAAAAAAAAAAAAAAA');
  assert.deepEqual(copied, [traceId, 'aaaaaaaaaaaaaaaa']);
  assert.deepEqual(notices, ['Copied the trace id.', 'Copied the span id.']);

  await controller.copySpan(traceId, 'aaaaaaaaaaaaaaaa', true);
  const json = JSON.parse(copied.at(-1)!);
  assert.equal(json.spanId, 'aaaaaaaaaaaaaaaa');
  assert.equal(json.attributes['http.route'], '/x');
  assert.doesNotMatch(copied.at(-1)!, /x{24}/, 'the secret is redacted like an export');
  assert.equal(notices.at(-1), 'Copied the span as JSON.');

  const before = copied.length;
  await controller.copySpan(traceId, 'bbbbbbbbbbbbbbbb', true);
  assert.equal(copied.length, before, 'a span that is gone copies nothing');
  assert.equal(notices.at(-1), 'That span is no longer retained.');
});

test('the service map covers every trace, or those a search or scope matches by a log or a span, each read whole', async (t) => {
  const controller = setup(t);
  const { telemetry } = controller as unknown as { telemetry: TelemetryViews };
  const trace = (digit: string) => digit.repeat(32);
  for (const digit of ['1', '2', '3']) {
    const spanId = (last: string) => last.padStart(16, digit);
    controller.spans.add(spanOf(spanId('a'), { traceId: trace(digit), service: 'web', kind: 3, sessionId: 'web-run' }));
    controller.spans.add(
      spanOf(spanId('b'), {
        traceId: trace(digit),
        parentSpanId: spanId('a'),
        sessionId: 'api-run',
        status: { code: digit === '2' ? 2 : 0 },
        attributes: { 'http.route': `/r${digit}` },
      }),
    );
  }
  const calls = (scope?: Parameters<TelemetryViews['serviceMap']>[0]) =>
    telemetry.serviceMap(scope).edges.map((edge) => [edge.from, edge.to, edge.count]);
  const whole = (count: number) => [['service:web', 'service:api', count]];
  assert.deepEqual(calls(), whole(3));
  assert.equal(telemetry.serviceMap(), telemetry.serviceMap({ query: ' ' }), 'unchanged spans reuse the map');

  // Neither span has a row in Logs; each is matched as the row it would have.
  assert.deepEqual(calls({ query: 'http.route:/r3' }), whole(1));
  assert.deepEqual(calls({ query: '"/r1"' }), whole(1));
  assert.deepEqual(calls({ levels: ['error'] }), whole(1));
  assert.deepEqual(calls({ serverId: 'otel:api' }), whole(3));
  assert.deepEqual(calls({ sessionId: 'api-run', query: 'kind:span' }), whole(3));
  assert.deepEqual(calls({ sessionId: 'other-run' }), []);
  assert.deepEqual(calls({ query: 'nothing-has-this' }), []);

  controller.ingestion.accept(`{"msg":"card declined","trace_id":"${trace('2')}"}`, 'stdout', {
    serverId: 'worker',
    server: 'worker',
    sessionId: 'r',
  });
  assert.deepEqual(calls({ query: 'declined' }), whole(1), 'a log of the trace selects it');
  assert.deepEqual(calls({ serverId: 'worker' }), whole(1));
});

test('flame graphs, comparisons, and candidates read the retained spans by either case of an id', async (t) => {
  const controller = setup(t);
  const { telemetry } = controller as unknown as { telemetry: TelemetryViews };
  const [a, b] = ['a'.repeat(32), 'b'.repeat(32)];
  controller.spans.add(spanOf('1111111111111111', { traceId: a, name: 'GET /x' }));
  controller.spans.add(spanOf('2222222222222222', { traceId: b, name: 'GET /x', startMs: 2000, endMs: 2080 }));
  const graph = telemetry.flameGraph(a.toUpperCase());
  assert.deepEqual([graph.traceId, graph.frames.length, graph.durationMs], [a, 1, 50]);
  assert.equal(telemetry.flameGraph('gone').frames.length, 0);
  const comparison = telemetry.compareTraces(a.toUpperCase(), b);
  assert.deepEqual([comparison.a.traceId, comparison.durationDeltaMs, comparison.causes[0].kind], [a, 30, 'slower']);
  const { candidates } = telemetry.compareCandidates(b.toUpperCase());
  assert.deepEqual(candidates, [
    {
      traceId: a,
      reasons: ['median', 'previous', 'fastest', 'slowest'],
      startMs: 1000,
      durationMs: 50,
      spans: 1,
      errors: 0,
    },
  ]);
});

test('the requests behind a part of the map are listed, with the filter the map was drawn with', async (t) => {
  const controller = setup(t);
  const { telemetry } = controller as unknown as { telemetry: TelemetryViews };
  const trace = (digit: string) => digit.repeat(32);
  for (const digit of ['1', '2']) {
    const id = (last: string) => last.padStart(16, digit);
    controller.spans.add(spanOf(id('a'), { traceId: trace(digit), service: 'web', kind: 3 }));
    const route = { 'http.route': `/r${digit}` };
    controller.spans.add(spanOf(id('b'), { traceId: trace(digit), parentSpanId: id('a'), attributes: route }));
  }
  controller.spans.add(spanOf('cccccccccccccccc', { traceId: trace('3'), service: 'cron' }));
  const listed = (through?: Parameters<TelemetryViews['requestList']>[1]) =>
    telemetry
      .requestList(undefined, through)
      .requests.map(({ traceId }) => traceId![0])
      .sort();
  assert.deepEqual(listed(), ['1', '2', '3']);
  const edge = { from: 'service:web', to: 'service:api' };
  assert.deepEqual(listed(edge), ['1', '2']);
  assert.deepEqual(listed({ ...edge, query: 'http.route:/r2' }), ['2']);
  assert.deepEqual(listed({ to: 'service:cron' }), ['3']);
  assert.deepEqual(listed({ to: 'service:gone' }), []);
  assert.equal(telemetry.requestList(undefined, edge).total, 2);
});

test('traces of a shared session are mapped and suggested only among themselves', async (t) => {
  const controller = setup(t);
  const { telemetry } = controller as unknown as { telemetry: TelemetryViews };
  const shared = sharedSessionPrefix('ab12');
  const trace = (digit: string) => digit.repeat(32);
  const add = (digit: string, sessionId: string, startMs: number) =>
    controller.spans.add(
      spanOf(digit.repeat(16), { traceId: trace(digit), name: 'GET /x', sessionId, startMs, endMs: startMs + 5 }),
    );
  add('1', 'run', 1000);
  add('2', 'run', 2000);
  add('3', `${shared}run`, 3000);
  add('4', `${shared}run`, 4000);
  const count = (scope?: Parameters<TelemetryViews['serviceMap']>[0]) => telemetry.serviceMap(scope).traces;
  assert.equal(count(), 2, 'the map of this machine leaves them out');
  assert.equal(count({ query: 'kind:span' }), 2);
  assert.equal(count({ serverId: `${shared}otel:api` }), 2);
  assert.equal(count({ sessionId: `${shared}run` }), 2);
  assert.equal(count({ serverId: `${sharedSessionPrefix('ff')}otel:api` }), 0, 'another session’s');
  assert.equal(count({ serverId: 'otel:api' }), 2);
  const suggested = (digit: string) => [
    ...new Set(telemetry.compareCandidates(trace(digit)).candidates.map(({ traceId }) => traceId[0])),
  ];
  assert.deepEqual(suggested('1'), ['2']);
  assert.deepEqual(suggested('4'), ['3']);
});
