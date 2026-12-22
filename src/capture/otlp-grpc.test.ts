import assert from 'node:assert/strict';
import { connect, type IncomingHttpHeaders } from 'node:http2';
import { createServer, type AddressInfo } from 'node:net';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { Ingestion } from './ingestion';
import { MalformedRequest, type OtlpSignal } from './otlp-decoder';
import { OtlpGrpcServer } from './otlp-grpc';
import { OtlpReceiver } from './otlp-receiver';
import { RuntimeState } from './runtime-state';
import { SessionRegistry } from './session-registry';
import { LogStore } from '../core/log-store';
import { SpanStore } from '../core/otel/traces';

const TRACE_METHOD = '/opentelemetry.proto.collector.trace.v1.TraceService/Export';
const LOGS_METHOD = '/opentelemetry.proto.collector.logs.v1.LogsService/Export';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** A gRPC message: the compressed flag, the length, then the bytes. */
function frame(message: Uint8Array, compressed = false): Buffer {
  const header = Buffer.alloc(5);
  header[0] = compressed ? 1 : 0;
  header.writeUInt32BE(message.length, 1);
  return Buffer.concat([header, message]);
}

interface Reply {
  headers: IncomingHttpHeaders;
  trailers: IncomingHttpHeaders;
  body: Buffer;
}

function call(
  endpoint: string,
  path: string,
  body: Buffer,
  headers: Record<string, string> = {},
  method = 'POST',
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const client = connect(endpoint);
    client.on('error', reject);
    const stream = client.request({
      ':method': method,
      ':path': path,
      'content-type': 'application/grpc',
      te: 'trailers',
      ...headers,
    });
    let responseHeaders: IncomingHttpHeaders = {};
    let trailers: IncomingHttpHeaders = {};
    const chunks: Buffer[] = [];
    stream.on('response', (value) => (responseHeaders = value));
    stream.on('trailers', (value) => (trailers = value));
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('error', reject);
    stream.on('end', () => {
      client.close();
      resolve({ headers: responseHeaders, trailers, body: Buffer.concat(chunks) });
    });
    stream.end(body);
  });
}

/** The gRPC status of a reply: in its trailers, or in its headers for a trailers-only reply. */
const status = (reply: Reply) => Number(reply.trailers['grpc-status'] ?? reply.headers['grpc-status']);

// ExportTraceServiceRequest with one span: resource_spans { scope_spans { spans { trace_id, span_id, name, start } } }
function traceRequest(name: string): Buffer {
  const span = Buffer.concat([
    Buffer.from([0x0a, 16]),
    Buffer.from(TRACE, 'hex'),
    Buffer.from([0x12, 8]),
    Buffer.from('1111111111111111', 'hex'),
    Buffer.from([0x2a, name.length]),
    Buffer.from(name),
    Buffer.from([0x39]),
    Buffer.from(new BigUint64Array([1700000000000000000n]).buffer),
  ]);
  const scope = Buffer.concat([Buffer.from([0x12, span.length]), span]);
  const resource = Buffer.concat([Buffer.from([0x12, scope.length]), scope]);
  return Buffer.concat([Buffer.from([0x0a, resource.length]), resource]);
}

async function server(handle = async (_signal: OtlpSignal, _body: Buffer) => {}) {
  const grpc = new OtlpGrpcServer(handle);
  await grpc.listen(await freePort());
  assert.equal(grpc.running, true);
  return grpc;
}

test('an exported trace arrives through the receiver over gRPC', async (t) => {
  const store = new LogStore();
  const spans = new SpanStore();
  const settings: Record<string, unknown> = { 'otlp.showSpans': 'all' };
  const receiver = new OtlpReceiver(
    { get: <T>(key: string, fallback: T) => (key in settings ? settings[key] : fallback) as T },
    new SessionRegistry(),
    new Ingestion(store, () => {}),
    new RuntimeState(() => {}),
    spans,
  );
  const grpcPort = await freePort();
  const status = await receiver.start(0, grpcPort);
  t.after(() => receiver.stop());
  assert.equal(status.grpcEndpoint, `http://127.0.0.1:${grpcPort}`);
  assert.equal(receiver.requestedGrpcPort, grpcPort);

  const reply = await call(status.grpcEndpoint!, TRACE_METHOD, frame(traceRequest('checkout')));
  assert.equal(reply.headers[':status'], 200);
  assert.equal(reply.headers['content-type'], 'application/grpc');
  assert.equal(reply.trailers['grpc-status'], '0');
  assert.deepEqual([...reply.body], [0, 0, 0, 0, 0], 'an empty response message');
  assert.equal(spans.trace(TRACE).length, 1);
  assert.deepEqual([...receiver.protocols], ['grpc']);
  assert.equal(store.all()[0].message, 'checkout (0.00 ms)');

  const compressed = await call(status.grpcEndpoint!, TRACE_METHOD, frame(gzipSync(traceRequest('checkout')), true), {
    'grpc-encoding': 'gzip',
  });
  assert.equal(compressed.trailers['grpc-status'], '0', 'gzip messages are decompressed');

  await receiver.stop();
  assert.equal(receiver.status().grpcEndpoint, undefined);
  await assert.rejects(call(status.grpcEndpoint!, TRACE_METHOD, frame(traceRequest('late'))));
});

test('gRPC can be turned off, and a port in use leaves OTLP/HTTP running', async (t) => {
  const make = () =>
    new OtlpReceiver(
      { get: <T>(_key: string, fallback: T) => fallback },
      new SessionRegistry(),
      new Ingestion(new LogStore(), () => {}),
      new RuntimeState(() => {}),
      new SpanStore(),
      undefined,
      undefined,
      10,
    );
  const off = make();
  t.after(() => off.stop());
  const plain = await off.start(0, 0);
  assert.equal(plain.running, true);
  assert.equal(plain.grpcEndpoint, undefined);
  assert.equal(plain.grpcError, undefined);

  const taken = await server();
  t.after(() => taken.close());
  const port = Number(new URL(taken.endpoint!).port);
  const second = make();
  t.after(() => second.stop());
  const status = await second.start(0, port);
  assert.equal(status.running, true, 'OTLP/HTTP still runs');
  assert.equal(status.grpcEndpoint, undefined);
  assert.equal(status.grpcError, `Port ${port} is in use, so OTLP/gRPC is not received.`);
  // The port is taken once it is free, without the receiver starting again.
  await taken.close();
  for (let i = 0; i < 200 && !second.status().grpcEndpoint; i++) await new Promise((done) => setTimeout(done, 10));
  assert.equal(second.status().grpcEndpoint, `http://127.0.0.1:${port}`);
  assert.equal(second.status().grpcError, undefined);
});

test('each OTLP service reaches the handler with its signal and message', async (t) => {
  const seen: [OtlpSignal, string][] = [];
  const grpc = await server(async (signal, body) => {
    seen.push([signal, body.toString()]);
  });
  t.after(() => grpc.close());
  for (const service of ['logs.v1.LogsService', 'trace.v1.TraceService', 'metrics.v1.MetricsService'])
    assert.equal(
      status(await call(grpc.endpoint!, `/opentelemetry.proto.collector.${service}/Export`, frame(Buffer.from('m')))),
      0,
    );
  assert.deepEqual(seen, [
    ['logs', 'm'],
    ['traces', 'm'],
    ['metrics', 'm'],
  ]);
});

test('requests that are not one OTLP export get a gRPC error status', async (t) => {
  const grpc = await server(async (_signal, body) => {
    if (body.toString() === 'bad') throw new MalformedRequest('Malformed request: truncated.');
    if (body.toString() === 'boom') throw new Error('secret detail');
  });
  t.after(() => grpc.close());
  const endpoint = grpc.endpoint!;

  const unknown = await call(
    endpoint,
    '/opentelemetry.proto.collector.profiles.v1.ProfilesService/Export',
    frame(Buffer.from('')),
  );
  assert.equal(status(unknown), 12, 'unknown methods are unimplemented');
  assert.equal(status(await call(endpoint, LOGS_METHOD, Buffer.alloc(0), {}, 'PUT')), 12);

  const malformed = await call(endpoint, LOGS_METHOD, frame(Buffer.from('bad')));
  assert.equal(status(malformed), 3);
  assert.equal(decodeURIComponent(String(malformed.headers['grpc-message'])), 'Malformed request: truncated.');

  const failed = await call(endpoint, LOGS_METHOD, frame(Buffer.from('boom')));
  assert.equal(status(failed), 13);
  assert.equal(
    decodeURIComponent(String(failed.headers['grpc-message'])),
    'Internal error',
    'internal errors say nothing more',
  );

  assert.equal(status(await call(endpoint, LOGS_METHOD, Buffer.from([0, 0, 0]))), 3, 'a short frame');
  assert.equal(
    status(await call(endpoint, LOGS_METHOD, frame(Buffer.from('ab')).subarray(0, 6))),
    3,
    'a truncated message',
  );
  const two = Buffer.concat([frame(Buffer.from('a')), frame(Buffer.from('b'))]);
  assert.equal(status(await call(endpoint, LOGS_METHOD, two)), 3, 'a unary call has one message');
  assert.equal(
    status(await call(endpoint, LOGS_METHOD, frame(Buffer.from('x'), true), { 'grpc-encoding': 'snappy' })),
    12,
    'unknown compression is unimplemented',
  );
  assert.equal(
    status(await call(endpoint, LOGS_METHOD, frame(Buffer.from('not gzip'), true), { 'grpc-encoding': 'gzip' })),
    3,
  );

  const json = await call(endpoint, LOGS_METHOD, frame(Buffer.from('{}')), { 'content-type': 'application/grpc+json' });
  assert.equal(json.headers[':status'], 415, 'only the protobuf codec');
});

test('a message over the size limit is refused', async (t) => {
  const grpc = await server();
  t.after(() => grpc.close());
  const big = Buffer.alloc(16 * 1024 * 1024 + 1);
  assert.equal(status(await call(grpc.endpoint!, LOGS_METHOD, frame(big))), 8);
});

test('closing ends connections an exporter keeps open', async () => {
  const grpc = await server();
  const client = connect(grpc.endpoint!);
  client.on('error', () => undefined);
  await new Promise((resolve) => client.once('connect', resolve));
  const closed = new Promise((resolve) => client.once('close', resolve));
  await grpc.close();
  await closed;
  assert.equal(grpc.running, false);
});
