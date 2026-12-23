import { pipeline, Readable } from 'node:stream';
import { constants, createGunzip } from 'node:zlib';
import { MAX_LINKS, type Attributes, type AttrValue, type Span } from '../core/otel/otlp';
import { getField } from '../core/query/query';
import { isTraceId } from '../core/request-list';
import type { LogEvent, SessionStatus, SourceKind } from '../core/types';
import { importRecords } from './log-import';
import { SESSION_LIMITS, SESSION_VERSION, type SessionHeader, type SessionRun } from './session-file';

// Reads a `.logline` file that anyone may have written. It is decompressed and parsed a piece at a time, each record
// is rebuilt from the properties Logline knows, and what does not fit its type is left out.

export type SessionRecord =
  { kind: 'header'; header: SessionHeader } | { kind: 'event'; event: LogEvent } | { kind: 'span'; span: Span };

export interface ReadLimits {
  events: number;
  spans: number;
  spanText: number;
  /** Uncompressed bytes read before the rest of the file is left. */
  bytes: number;
  record: number;
  /** Distinct sources, and distinct runs, that events may name. */
  sources: number;
  runs: number;
  /** The `maxLineLength` setting: characters kept of one line. */
  line: number;
}

export const READ_LIMITS: ReadLimits = { ...SESSION_LIMITS, bytes: SESSION_LIMITS.bytes * 2, line: 65536 };

/** Why a file was not read to its end. */
export type SessionCut =
  /** It stops in the middle, or its bytes are damaged. */
  | 'damaged'
  /** It holds more than Logline reads of one file. */
  | 'limit';

type Json = Record<string, unknown>;

const FIELDS_MAX = 500;
const KINDS = new Set<string>([
  'process',
  'task',
  'terminal',
  'import',
  'file',
  'debug',
  'otel',
  'remote',
  'browser',
  'agent',
] satisfies SourceKind[]);

const object = (value: unknown): Json | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : undefined;
const text = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' ? value.slice(0, max) : undefined;
/** A name or id shown on one line: control characters become spaces. */
const label = (value: unknown, max = 512): string | undefined =>
  text(value, max)
    ?.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]+/gu, ' ')
    .trim() || undefined;
const time = (value: unknown): number | undefined =>
  typeof value === 'number' && Math.abs(value) <= 8.64e15 ? value : undefined;
const whole = (value: unknown, min = 0): number | undefined =>
  Number.isSafeInteger(value) && (value as number) >= min ? (value as number) : undefined;
const list = (value: unknown, max: number): unknown[] => (Array.isArray(value) ? value.slice(0, max) : []);
const spanId = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value.toLowerCase() : undefined;

/** Leave out the properties that have no value. */
function defined<T extends object>(value: T): T {
  for (const key of Object.keys(value) as (keyof T)[]) if (value[key] === undefined) delete value[key];
  return value;
}

function set<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/** The header, or nothing for a file that is no session. A session of a newer format is refused by name. */
export function readHeader(value: unknown): SessionHeader | undefined {
  const header = object(value);
  if (header?.logline !== 'session') return undefined;
  const version = whole(header.version, 1);
  if (version === undefined) return undefined;
  const app = label(header.app, 32)?.replace(/[^\w.+-]/g, '') || 'unknown';
  if (version > SESSION_VERSION)
    throw new Error(
      `This session was saved by a newer Logline (${app}, format ${version}), and this one reads up to format ${SESSION_VERSION}. Update Logline to open it.`,
    );
  const count = (from: unknown, key: string) => whole(object(from)?.[key]) ?? 0;
  const search = object(header.search);
  const levels = list(search?.levels, 16)
    .map((level) => label(level, 32))
    .filter((level) => level !== undefined);
  return defined({
    logline: 'session',
    version,
    app,
    madeAt: label(header.madeAt, 40) ?? '',
    search:
      search &&
      defined({
        query: label(search.query, 2048),
        levels: Array.isArray(search.levels) ? levels : undefined,
        source: label(search.source, 1024),
        run: label(search.run),
      }),
    counts: {
      events: count(header.counts, 'events'),
      spans: count(header.counts, 'spans'),
      sources: count(header.counts, 'sources'),
      runs: count(header.counts, 'runs'),
    },
    omitted: { events: count(header.omitted, 'events'), spans: count(header.omitted, 'spans') },
    redacted: whole(header.redacted) ?? 0,
    from: time(header.from),
    to: time(header.to),
    sources: list(header.sources, SESSION_LIMITS.sources).flatMap((item) => {
      const source = object(item);
      const id = label(source?.id, 1024);
      return id ? [{ id, name: label(source!.name) ?? id, events: whole(source!.events) ?? 0 }] : [];
    }),
    runs: list(header.runs, SESSION_LIMITS.runs).flatMap((item) => readRun(object(item)) ?? []),
  } satisfies SessionHeader as SessionHeader);
}

function readRun(run: Json | undefined): SessionRun | undefined {
  const id = label(run?.id);
  const serverId = label(run?.serverId, 1024);
  if (!run || !id || !serverId) return undefined;
  const { kind, exitCode } = run;
  const status: SessionStatus =
    run.status === 'failed' || run.status === 'running' || run.status === 'stopping' ? run.status : 'exited';
  return defined({
    id,
    serverId,
    name: label(run.name, 1024),
    kind: typeof kind === 'string' && KINDS.has(kind) ? (kind as SourceKind) : undefined,
    status,
    startedAt: time(run.startedAt),
    endedAt: time(run.endedAt),
    exitCode: Number.isSafeInteger(exitCode) ? (exitCode as number) : undefined,
    exitReason: label(run.exitReason),
    cwd: label(run.cwd, 1024),
  });
}

/** An event rebuilt from what a record says, or nothing when it is none. */
export function readEvent(value: unknown, line: number): LogEvent | undefined {
  const event = object(value);
  const id = whole(event?.id);
  const level = event?.level;
  const serverId = label(event?.serverId, 1024) ?? 'logs';
  if (!event || id === undefined || typeof level !== 'string' || !/^[A-Za-z]{1,16}$/.test(level)) return undefined;
  if (typeof event.message !== 'string' && typeof event.raw !== 'string') return undefined;
  const cut = [event.raw, event.message].some((part) => typeof part === 'string' && part.length > line);
  let fields: LogEvent['fields'];
  const given = object(event.fields);
  if (given) {
    fields = {};
    for (const [key, field] of Object.entries(given).slice(0, FIELDS_MAX)) {
      if (key.length > 512) continue;
      if (typeof field === 'string') set(fields, key, field.slice(0, line));
      else if (typeof field === 'number' || typeof field === 'boolean') set(fields, key, field);
    }
  }
  const at = object(event.location);
  const file = label(at?.file, 4096);
  const lineNumber = whole(at?.line, 1);
  const dependencies = list(event.dependencies, 100).flatMap((name) => label(name) ?? []);
  return defined({
    id,
    level: level.toLowerCase(),
    message: text(event.message, line),
    timestamp: label(event.timestamp, 128),
    timestampMs: time(event.timestampMs),
    // A line that is cut is no longer the JSON it was.
    isJson: event.isJson === true && !cut,
    raw: text(event.raw, line),
    fields,
    stream: label(event.stream, 32),
    truncated: event.truncated === true || cut || undefined,
    serverId,
    server: label(event.server) ?? serverId,
    sessionId: label(event.sessionId),
    taskName: label(event.taskName),
    taskType: label(event.taskType, 64),
    taskState: label(event.taskState, 64),
    dependencies: dependencies.length ? dependencies : undefined,
    dependencyState: label(event.dependencyState, 64),
    exitReason: label(event.exitReason),
    location: file && lineNumber ? defined({ file, line: lineNumber, column: whole(at!.column, 1) }) : undefined,
    attachedTo: whole(event.attachedTo),
  } satisfies LogEvent as LogEvent);
}

function attribute(value: unknown, depth: number): AttrValue {
  if (typeof value === 'string') return value.slice(0, 64 * 1024);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth >= 12) return null;
  if (Array.isArray(value)) return value.slice(0, 256).map((item) => attribute(item, depth + 1));
  const nested = object(value);
  return nested ? readAttributes(nested, depth + 1) : null;
}

function readAttributes(value: unknown, depth = 0): Attributes {
  const attributes: Attributes = {};
  for (const [key, item] of Object.entries(object(value) ?? {}).slice(0, 128))
    if (key.length <= 512) set(attributes, key, attribute(item, depth));
  return attributes;
}

/** A span rebuilt from what a record says, or nothing when it is none. */
export function readSpan(value: unknown): Span | undefined {
  const span = object(value);
  const id = spanId(span?.spanId);
  const startMs = time(span?.startMs);
  const endMs = time(span?.endMs);
  if (!span || !id || typeof span.traceId !== 'string' || !isTraceId(span.traceId)) return undefined;
  if (startMs === undefined || endMs === undefined) return undefined;
  const status = object(span.status);
  const links = list(span.links, MAX_LINKS).flatMap((item) => {
    const link = object(item);
    const linked = spanId(link?.spanId);
    return linked && typeof link!.traceId === 'string' && isTraceId(link!.traceId)
      ? [{ traceId: link!.traceId.toLowerCase(), spanId: linked }]
      : [];
  });
  return defined({
    traceId: span.traceId.toLowerCase(),
    spanId: id,
    parentSpanId: spanId(span.parentSpanId),
    name: label(span.name) ?? '',
    kind: whole(span.kind) ?? 0,
    startMs,
    endMs: Math.max(startMs, endMs),
    service: label(span.service) ?? 'unknown_service',
    attributes: readAttributes(span.attributes),
    events: list(span.events, 128).flatMap((item) => {
      const event = object(item);
      const timeMs = time(event?.timeMs);
      return timeMs === undefined
        ? []
        : [{ timeMs, name: label(event!.name) ?? '', attributes: readAttributes(event!.attributes) }];
    }),
    links: links.length ? links : undefined,
    status: defined({ code: whole(status?.code) ?? 0, message: text(status?.message, 4096) }),
    scope: label(span.scope),
    sessionId: label(span.sessionId),
  } satisfies Span as Span);
}

/** Reads one file; what `read` leaves is said by the counts once it is done. */
export class SessionReader {
  header?: SessionHeader;
  /** Records that were no event or span, or one too many sources or runs. */
  skipped = 0;
  cut?: SessionCut;
  private bytes = 0;

  constructor(private readonly limits: ReadLimits = READ_LIMITS) {}

  /** The file's text, until it ends, is damaged, or has given as much as is read of one file. */
  private async *inflate(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
    // Flushed at the end rather than checked, so a file cut short gives all it has; its missing last record tells.
    const gunzip = createGunzip({ chunkSize: 64 * 1024, finishFlush: constants.Z_SYNC_FLUSH });
    // A file that cannot be read fails with its own error; one that cannot be inflated, with zlib's.
    let unreadable: Error | undefined;
    const source = async function* () {
      try {
        yield* chunks;
      } catch (error) {
        unreadable = error as Error;
        throw error;
      }
    };
    pipeline(Readable.from(source()), gunzip, () => {});
    try {
      for await (const chunk of gunzip) {
        this.bytes += (chunk as Uint8Array).byteLength;
        if (this.bytes > this.limits.bytes) {
          this.cut = 'limit';
          return;
        }
        yield chunk as Uint8Array;
      }
    } catch (error) {
      if (unreadable) throw unreadable;
      if (!this.bytes) throw new Error('This is not a Logline session file.', { cause: error });
      this.cut = 'damaged';
    }
  }

  async *read(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<SessionRecord> {
    const { limits } = this;
    const sources = new Set<string>();
    const runs = new Set<string>();
    const traces = new Set<string>();
    let events = 0;
    let spans = 0;
    let spanText = 0;
    let ended = false;
    // The last record of a file cut short is half a record, which the cut already accounts for.
    let broken = false;
    for await (const { raw, truncated } of importRecords(this.inflate(chunks), 'jsonl', limits.record)) {
      if (broken) this.skipped++;
      broken = false;
      let record: Json | undefined;
      try {
        record = truncated ? undefined : object(JSON.parse(raw));
      } catch {
        // Not a record.
      }
      if (!this.header) {
        this.header = readHeader(record);
        if (!this.header) throw new Error('This is not a Logline session file.');
        yield { kind: 'header', header: this.header };
        continue;
      }
      if (record && object(record.end)) {
        ended = true;
        break;
      }
      const event = record?.event === undefined ? undefined : readEvent(record.event, limits.line);
      if (event) {
        if (events >= limits.events) {
          this.cut = 'limit';
          return;
        }
        const run = `${event.serverId}\0${event.sessionId ?? ''}`;
        if (
          (!sources.has(event.serverId!) && sources.size >= limits.sources) ||
          (!runs.has(run) && runs.size >= limits.runs)
        ) {
          this.skipped++;
          continue;
        }
        sources.add(event.serverId!);
        runs.add(run);
        events++;
        const traceId = getField(event, 'traceId');
        if (typeof traceId === 'string' && traceId) traces.add(traceId.toLowerCase());
        yield { kind: 'event', event };
        continue;
      }
      const span = record?.span === undefined ? undefined : readSpan(record.span);
      // Only the traces of the events are taken: a span of any other could join a trace of this window unseen.
      if (span && traces.has(span.traceId)) {
        spanText += raw.length;
        if (spans >= limits.spans || spanText > limits.spanText) {
          this.cut = 'limit';
          return;
        }
        spans++;
        // Nor may a link lead to one.
        const links = span.links?.filter((link) => traces.has(link.traceId));
        if (links?.length) span.links = links;
        else delete span.links;
        yield { kind: 'span', span };
        continue;
      }
      if (record) this.skipped++;
      else broken = true;
    }
    if (!this.header) throw new Error('This is not a Logline session file.');
    if (!ended) this.cut ??= 'damaged';
  }
}
