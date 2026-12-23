import { pipeline, Readable } from 'node:stream';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { createGzip } from 'node:zlib';
import { isGenAiContentKey, type Attributes, type AttrValue, type Span } from '../core/otel/otlp';
import { getField } from '../core/query/query';
import { createRedactor, type RedactionOptions, type Redactor } from '../core/redaction';
import { SHARED_LABEL, sharedPrefixOf } from '../core/shared-session';
import type { LogEvent, SessionSummary } from '../core/types';
import {
  EVENT_PROPERTIES,
  SESSION_LIMITS,
  SESSION_VERSION,
  type SessionEvent,
  type SessionHeader,
  type SessionRun,
} from './session-file';
import { pathShortener, type LocalFolders } from './share-paths';

/** What a session is made from: references into the stores, which nothing here changes. */
export interface SessionSource {
  events: readonly LogEvent[];
  /** The run of an event, while Logline still knows it. */
  run(sessionId: string): SessionSummary | undefined;
  spans(traceId: string): readonly Span[];
  search?: SessionHeader['search'];
  app: string;
  madeAt: Date;
}

export interface SessionLimits {
  events: number;
  spans: number;
  spanText: number;
  bytes: number;
  record: number;
  sources: number;
  runs: number;
}

/** A session ready to write: its header, and the events and spans that fit. */
export interface SessionPlan {
  header: SessionHeader;
  events: readonly LogEvent[];
  spans: readonly Span[];
  /** Spans carry what was said to and by a model. */
  prompts: boolean;
}

// Stands in for a redacted value until its record is finished, so the values redacted can be counted whatever the
// replacement is set to. Private-use characters, which no log means anything by.
const MARK = '\uE0F5\uE0F6\uE0F5';
const TOKENS = /"[^"\\]*(?:\\.[^"\\]*)*"(:?)/g;

/** Removes what a session must not carry, from every text of every record. */
export class SessionCleaner {
  private readonly redactor: Redactor;
  private readonly shorten: (text: string) => string;
  private readonly replacement: string;
  private readonly escaped: string;
  private count = 0;

  constructor(redaction: RedactionOptions, folders: LocalFolders) {
    // A session is always redacted, whatever `enabled` says.
    this.redactor = createRedactor({ fields: redaction.fields, enabled: true, replacement: MARK });
    this.replacement = redaction.replacement ?? '[REDACTED]';
    this.escaped = JSON.stringify(this.replacement).slice(1, -1);
    this.shorten = pathShortener(folders);
  }

  /** How many values were replaced since the last call. */
  takeCount(): number {
    const { count } = this;
    this.count = 0;
    return count;
  }

  private finish(text: string, counts = true, replacement = this.replacement): string {
    if (!text.includes(MARK)) return text;
    const parts = text.split(MARK);
    if (counts) this.count += parts.length - 1;
    return parts.join(replacement);
  }

  text(text: string, counts = true): string {
    return this.finish(this.shorten(this.redactor.text(text)), counts);
  }

  /** A string that redaction has been over already. */
  private redacted(text: string, counts: boolean): string {
    return this.finish(this.shorten(text), counts);
  }

  // A key can hold a secret or a path as well, such as a map from file to result.
  private key(key: string): string {
    return key.length < 8 ? key : this.text(key, false);
  }

  /** JSON text that redaction has been over: each string is read, shortened, and written back, so escapes stay valid. */
  private json(json: string): string {
    const text = json.replace(TOKENS, (token, colon: string) => {
      const quoted = colon ? token.slice(0, -1) : token;
      if (quoted.length < 10) return token;
      const value = JSON.parse(quoted) as string;
      const cleaned = colon ? this.key(value) : this.shorten(value);
      return cleaned === value ? token : JSON.stringify(cleaned) + colon;
    });
    return this.finish(text, true, this.escaped);
  }

  value(value: AttrValue): AttrValue {
    if (typeof value === 'string') return this.redacted(value, true);
    if (Array.isArray(value)) return value.map((item) => this.value(item));
    if (!value || typeof value !== 'object') return value;
    return this.record(value, (item) => this.value(item));
  }

  private record<T>(record: Record<string, T>, clean: (value: T) => T): Record<string, T> {
    const result: Record<string, T> = {};
    for (const [key, value] of Object.entries(record))
      Object.defineProperty(result, this.key(key), {
        value: clean(value),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    return result;
  }

  event(original: LogEvent): SessionEvent {
    const event = this.redactor.event(original);
    // The message, fields, and metadata repeat what the raw line holds, so only the line's values are counted.
    const line = event.raw !== undefined;
    const plain = (value: string | undefined, counts = false) =>
      value === undefined ? undefined : this.redacted(value, counts);
    const cleaned: SessionEvent = {
      id: event.id,
      // A level read from a payload is whatever the payload said.
      level: event.level.length > 12 ? this.text(event.level, false) : event.level,
      message: plain(event.message, !line),
      timestamp: plain(event.timestamp),
      timestampMs: event.timestampMs,
      isJson: event.isJson,
      raw: event.raw === undefined ? undefined : event.isJson ? this.json(event.raw) : plain(event.raw, true),
      fields:
        event.fields &&
        this.record(event.fields, (value) => (typeof value === 'string' ? this.redacted(value, !line) : value)),
      stream: plain(event.stream),
      truncated: event.truncated,
      ...this.source(event),
      taskName: plain(event.taskName),
      taskType: plain(event.taskType),
      taskState: plain(event.taskState),
      dependencies: event.dependencies?.map((name) => this.redacted(name, false)),
      dependencyState: plain(event.dependencyState),
      exitReason: plain(event.exitReason),
      location: event.location && { ...event.location, file: this.text(event.location.file, false) },
      attachedTo: event.attachedTo,
    };
    for (const key of EVENT_PROPERTIES) if (cleaned[key] === undefined) delete cleaned[key];
    return cleaned;
  }

  /** A source's id and name, and a run's id, as they were where the logs were captured, even when shared on. */
  source({ serverId, server, sessionId }: Pick<LogEvent, 'serverId' | 'server' | 'sessionId'>) {
    const own = (id: string | undefined) =>
      id === undefined ? undefined : this.text(id.slice(sharedPrefixOf(id).length), false);
    const name = server && sharedPrefixOf(serverId) && server.startsWith(SHARED_LABEL);
    return {
      serverId: own(serverId),
      server: server === undefined ? undefined : this.text(name ? server.slice(SHARED_LABEL.length) : server, false),
      sessionId: own(sessionId),
    };
  }

  span(span: Span): Span {
    const attributes = (values: Attributes) => this.value(this.redactor.value(values) as Attributes) as Attributes;
    const { sessionId } = this.source({ sessionId: span.sessionId });
    return {
      traceId: span.traceId,
      spanId: span.spanId,
      ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
      name: this.text(span.name),
      kind: span.kind,
      startMs: span.startMs,
      endMs: span.endMs,
      service: this.text(span.service),
      attributes: attributes(span.attributes),
      events: span.events.map((event) => ({
        timeMs: event.timeMs,
        name: this.text(event.name),
        attributes: attributes(event.attributes),
      })),
      ...(span.links?.length ? { links: span.links.map(({ traceId, spanId }) => ({ traceId, spanId })) } : {}),
      status: {
        code: span.status.code,
        ...(span.status.message === undefined ? {} : { message: this.text(span.status.message) }),
      },
      ...(span.scope ? { scope: this.text(span.scope) } : {}),
      ...(sessionId ? { sessionId } : {}),
    };
  }
}

const eventRecord = (cleaner: SessionCleaner, event: LogEvent) =>
  JSON.stringify({ event: cleaner.event(event) }) + '\n';
const spanRecord = (cleaner: SessionCleaner, span: Span) => JSON.stringify({ span: cleaner.span(span) }) + '\n';

/** Let the host run between batches, and stop when the person cancelled. */
function pacer(cancelled: () => boolean): () => Promise<void> | undefined {
  let since = performance.now();
  return () => {
    if (cancelled()) throw new Error('Export cancelled.');
    if (performance.now() - since < 15) return undefined;
    return yieldToHost().then(() => void (since = performance.now()));
  };
}

function hasPrompts(span: Span): boolean {
  const content = (attributes: Attributes) => Object.keys(attributes).some(isGenAiContentKey);
  return content(span.attributes) || span.events.some((event) => content(event.attributes));
}

/**
 * Measure a session before it is written: what fits, and what the person should know before saving it. Each record is
 * made and let go, so no more than one is held; writing makes it again.
 */
export async function planSession(
  source: SessionSource,
  cleaner: SessionCleaner,
  cancelled: () => boolean = () => false,
  limits: SessionLimits = SESSION_LIMITS,
): Promise<SessionPlan> {
  const pace = pacer(cancelled);
  const events: LogEvent[] = [];
  let redacted = 0;
  let bytes = 0;
  cleaner.takeCount();
  // Newest first, so when something has to go it is the oldest.
  for (let index = source.events.length - 1; index >= 0 && events.length < limits.events; index--) {
    const event = source.events[index];
    const record = eventRecord(cleaner, event);
    const values = cleaner.takeCount();
    // A single event too large to read back goes alone.
    if (record.length <= limits.record) {
      bytes += Buffer.byteLength(record);
      if (bytes > limits.bytes) break;
      events.push(event);
      redacted += values;
    }
    await pace();
  }
  events.reverse();

  const traces = new Set<string>();
  const sources = new Map<string, SessionHeader['sources'][number]>();
  const runs = new Map<string, SessionRun>();
  let from: number | undefined;
  let to: number | undefined;
  for (const event of events) {
    const traceId = getField(event, 'traceId');
    if (typeof traceId === 'string' && traceId) traces.add(traceId.toLowerCase());
    const time = event.timestampMs;
    if (time !== undefined && Number.isFinite(time)) {
      from = Math.min(from ?? time, time);
      to = Math.max(to ?? time, time);
    }
    if (event.serverId === undefined) continue;
    const known = sources.get(event.serverId);
    if (known) known.events++;
    else {
      const { serverId, server } = cleaner.source(event);
      sources.set(event.serverId, { id: serverId!, name: server ?? serverId!, events: 1 });
    }
    if (event.sessionId === undefined) continue;
    const key = `${event.serverId}\0${event.sessionId}`;
    if (!runs.has(key)) runs.set(key, describeRun(cleaner, event, source.run(event.sessionId)));
    await pace();
  }

  const spans: Span[] = [];
  let found = 0;
  let spanText = 0;
  let prompts = false;
  cleaner.takeCount();
  for (const traceId of traces)
    for (const span of source.spans(traceId)) {
      found++;
      if (spans.length >= limits.spans || spanText >= limits.spanText) continue;
      const { length } = spanRecord(cleaner, span);
      const values = cleaner.takeCount();
      if (spanText + length > limits.spanText || length > limits.record) continue;
      spanText += length;
      spans.push(span);
      redacted += values;
      prompts ||= hasPrompts(span);
      await pace();
    }

  const listed = [...sources.values()];
  const ran = [...runs.values()];
  const { search } = source;
  const cleanSearch = search && {
    ...(search.query ? { query: cleaner.text(search.query, false) } : {}),
    ...(search.levels ? { levels: search.levels.map((level) => cleaner.text(level, false)) } : {}),
    ...(search.source ? { source: cleaner.source({ serverId: search.source }).serverId } : {}),
    ...(search.run ? { run: cleaner.source({ sessionId: search.run }).sessionId } : {}),
  };
  return {
    header: {
      logline: 'session',
      version: SESSION_VERSION,
      app: source.app,
      madeAt: source.madeAt.toISOString(),
      ...(cleanSearch && Object.keys(cleanSearch).length ? { search: cleanSearch } : {}),
      counts: { events: events.length, spans: spans.length, sources: listed.length, runs: ran.length },
      omitted: { events: source.events.length - events.length, spans: found - spans.length },
      redacted,
      ...(from === undefined ? {} : { from, to }),
      sources: listed.slice(-limits.sources),
      runs: ran.slice(-limits.runs),
    },
    events,
    spans,
    prompts,
  };
}

function describeRun(cleaner: SessionCleaner, event: LogEvent, record: SessionSummary | undefined): SessionRun {
  const { serverId, sessionId } = cleaner.source(event);
  const name = record?.command || (record?.taskName && `Task: ${record.taskName}`);
  const startedAt = record?.startedAt || event.timestampMs;
  return {
    id: sessionId!,
    serverId: serverId!,
    ...(name ? { name: cleaner.text(name, false) } : {}),
    ...(record?.sourceKind ? { kind: record.sourceKind } : {}),
    status: record?.status ?? 'exited',
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(record?.endedAt === undefined ? {} : { endedAt: record.endedAt }),
    ...(record?.exitCode === undefined ? {} : { exitCode: record.exitCode }),
    ...(record?.exitReason ? { exitReason: cleaner.text(record.exitReason, false) } : {}),
    ...(record?.cwd ? { cwd: cleaner.text(record.cwd, false) } : {}),
  };
}

async function* records(plan: SessionPlan, cleaner: SessionCleaner, cancelled: () => boolean): AsyncGenerator<string> {
  const pace = pacer(cancelled);
  let batch = JSON.stringify(plan.header) + '\n';
  const all = function* () {
    for (const event of plan.events) yield eventRecord(cleaner, event);
    for (const span of plan.spans) yield spanRecord(cleaner, span);
    yield JSON.stringify({ end: { events: plan.events.length, spans: plan.spans.length } }) + '\n';
  };
  for (const record of all()) {
    batch += record;
    if (batch.length >= 256 * 1024) {
      yield batch;
      batch = '';
    }
    await pace();
  }
  yield batch;
}

/** The file's bytes, compressed as they are made. */
export async function* sessionChunks(
  plan: SessionPlan,
  cleaner: SessionCleaner,
  cancelled: () => boolean = () => false,
): AsyncGenerator<Uint8Array> {
  const gzip = createGzip();
  pipeline(Readable.from(records(plan, cleaner, cancelled)), gzip, () => {});
  for await (const chunk of gzip) yield chunk as Uint8Array;
}
