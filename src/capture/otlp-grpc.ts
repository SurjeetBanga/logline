import {
  constants,
  createServer,
  type Http2Server,
  type Http2Session,
  type IncomingHttpHeaders,
  type ServerHttp2Stream,
} from 'node:http2';
import type { AddressInfo } from 'node:net';
import { gunzip, inflate } from 'node:zlib';
import { MalformedRequest, type OtlpSignal } from './otlp-decoder';

const MAX_MESSAGE = 16 * 1024 * 1024;
const MAX_DECODED = 64 * 1024 * 1024;

// The OTLP collector services, by the gRPC method path an exporter calls.
const METHODS: Record<string, OtlpSignal> = {
  '/opentelemetry.proto.collector.logs.v1.LogsService/Export': 'logs',
  '/opentelemetry.proto.collector.trace.v1.TraceService/Export': 'traces',
  '/opentelemetry.proto.collector.metrics.v1.MetricsService/Export': 'metrics',
};

// gRPC status codes used here.
const OK = 0;
const INVALID_ARGUMENT = 3;
const RESOURCE_EXHAUSTED = 8;
const UNIMPLEMENTED = 12;
const INTERNAL = 13;

class GrpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

/** Receives one decoded-to-bytes OTLP export; throws MalformedRequest for a body that is not valid OTLP. */
export type ExportHandler = (signal: OtlpSignal, body: Buffer) => Promise<void>;

/**
 * OTLP over gRPC: the three collector `Export` methods on cleartext HTTP/2,
 * as exporters send them to port 4317 with an insecure connection. Each
 * request carries one length-prefixed protobuf message, which goes to the
 * same decoder and ingestion as OTLP/HTTP. It binds to loopback only.
 * Browsers cannot open cleartext HTTP/2, so a web page cannot reach it.
 */
export class OtlpGrpcServer {
  private server?: Http2Server;
  private readonly sessions = new Set<Http2Session>();
  endpoint?: string;
  error?: string;

  constructor(private readonly handle: ExportHandler) {}

  get running(): boolean {
    return Boolean(this.server?.listening);
  }

  /** Listen on the port, or report why not; a port in use is left to whoever has it. */
  async listen(port: number): Promise<void> {
    const server = createServer();
    server.on('session', (session) => {
      this.sessions.add(session);
      session.on('close', () => this.sessions.delete(session));
      // A misbehaving client must not take the extension host down with it.
      session.on('error', () => undefined);
    });
    server.on('stream', (stream, headers) => void this.serve(stream, headers));
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.off('error', reject);
          resolve();
        });
      });
    } catch (error) {
      this.error =
        (error as NodeJS.ErrnoException).code === 'EADDRINUSE'
          ? `Port ${port} is in use, so OTLP/gRPC is not received.`
          : `Could not receive OTLP/gRPC: ${(error as Error).message}`;
      return;
    }
    server.on('error', (error) => {
      this.error = error.message;
    });
    this.server = server;
    this.error = undefined;
    this.endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    this.endpoint = undefined;
    this.error = undefined;
    if (!server) return;
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    // Exporters keep their connection open between exports.
    for (const session of this.sessions) session.destroy();
    this.sessions.clear();
    await closed;
  }

  private async serve(stream: ServerHttp2Stream, headers: IncomingHttpHeaders): Promise<void> {
    stream.on('error', () => undefined);
    try {
      const signal = Object.hasOwn(METHODS, String(headers[constants.HTTP2_HEADER_PATH]))
        ? METHODS[String(headers[constants.HTTP2_HEADER_PATH])]
        : undefined;
      if (headers[constants.HTTP2_HEADER_METHOD] !== 'POST' || !signal)
        throw new GrpcError(UNIMPLEMENTED, 'Use the OTLP logs, trace, or metrics Export method.');
      const type = String(headers[constants.HTTP2_HEADER_CONTENT_TYPE] ?? '');
      // The JSON codec is not part of OTLP/gRPC; send JSON to the OTLP/HTTP receiver instead.
      if (!/^application\/grpc(?:\+proto)?(?:;|$)/.test(type)) {
        stream.respond({ ':status': 415 }, { endStream: true });
        return;
      }
      const body = await this.message(stream, String(headers['grpc-encoding'] ?? 'identity'));
      await this.handle(signal, body);
      if (stream.destroyed) return;
      stream.respond({ ':status': 200, 'content-type': 'application/grpc' }, { waitForTrailers: true });
      stream.on('wantTrailers', () => stream.sendTrailers({ 'grpc-status': String(OK) }));
      // An empty Export*ServiceResponse: full success.
      stream.end(Buffer.alloc(5));
    } catch (error) {
      const code =
        error instanceof GrpcError ? error.code : error instanceof MalformedRequest ? INVALID_ARGUMENT : INTERNAL;
      const message =
        error instanceof GrpcError || error instanceof MalformedRequest ? error.message : 'Internal error';
      if (stream.destroyed || stream.headersSent) return;
      stream.respond(
        {
          ':status': 200,
          'content-type': 'application/grpc',
          'grpc-status': String(code),
          'grpc-message': encodeURIComponent(message),
          ...(code === UNIMPLEMENTED ? { 'grpc-accept-encoding': 'identity,gzip,deflate' } : {}),
        },
        { endStream: true },
      );
    }
  }

  /** The request's one message, decompressed. */
  private message(stream: ServerHttp2Stream, encoding: string): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_MESSAGE + 5) {
          stream.removeAllListeners('data');
          stream.resume();
          reject(new GrpcError(RESOURCE_EXHAUSTED, 'Message is too large.'));
          return;
        }
        chunks.push(chunk);
      });
      stream.on('error', reject);
      stream.on('end', () => {
        if (size > MAX_MESSAGE + 5) return;
        const data = Buffer.concat(chunks);
        if (data.length < 5) return reject(new MalformedRequest('Malformed request: no gRPC message.'));
        const compressed = data[0];
        const length = data.readUInt32BE(1);
        if (compressed > 1 || data.length !== 5 + length)
          return reject(new MalformedRequest('Malformed request: expected one gRPC message.'));
        const payload = data.subarray(5);
        if (!compressed) return resolve(payload);
        if (encoding !== 'gzip' && encoding !== 'deflate')
          return reject(new GrpcError(UNIMPLEMENTED, `Unsupported message encoding: ${encoding.slice(0, 40)}.`));
        (encoding === 'gzip' ? gunzip : inflate)(payload, { maxOutputLength: MAX_DECODED }, (error, result) => {
          if (!error) resolve(result);
          else if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE')
            reject(new GrpcError(RESOURCE_EXHAUSTED, 'Message is too large.'));
          else reject(new MalformedRequest('Malformed request: could not decompress the message.'));
        });
      });
    });
  }
}
