import type { ContainerTag } from '../core/container-prefix';
import { CrashLinker } from '../core/errors/crash-attach';
import { formatLabel, parseLogLine, type FormatCounts } from '../core/log-event';
import type { LogStore } from '../core/log-store';
import type { TextParser } from '../core/text-parsers';
import type { LogEvent } from '../core/types';

export interface CaptureMetadata {
  serverId: string;
  server: string;
  sessionId: string;
  truncated?: boolean;
  jsonOnly?: boolean;
  persist?: boolean;
  location?: LogEvent['location'];
  /** Set when the line carried a container prefix; the container becomes its own source. */
  container?: ContainerTag;
  /** Names the container's source in place of {@link containerSource}. */
  containerSource?: (tag: ContainerTag) => { serverId: string; server: string };
  /** Drop events this rejects, such as fetched rows that the full search does not match. */
  accept?: (event: LogEvent) => boolean;
}

/** The source id and label for one container of a capture source. */
export function containerSource(serverId: string, tag: ContainerTag): { serverId: string; server: string } {
  return { serverId: `${serverId}::${tag.service}`, server: tag.service };
}

/** All capture sources share one monotonic ID sequence and retention path. */
export class Ingestion {
  sequence = 0;
  readonly crashes = new CrashLinker();
  /** What read the plain-text lines captured so far, for usage counts. */
  readonly lineFormats: FormatCounts = {};
  private parsers: readonly TextParser[] = [];
  // The parsers for each source, by its id and name, found once rather than for every line.
  private readonly sourceParsers = new Map<string, readonly TextParser[]>();
  constructor(
    readonly store: LogStore,
    private readonly persist: (raw: string) => void,
  ) {}

  /** Use these parsing rules from now on; lines already captured keep how they were read. */
  setParsers(parsers: readonly TextParser[]): void {
    for (const parser of this.parsers) parser.dispose();
    this.parsers = parsers;
    this.sourceParsers.clear();
  }

  create(
    raw: string,
    stream: string,
    receivedAt = new Date(),
    source?: { serverId: string; server: string },
    formats?: FormatCounts,
  ): LogEvent {
    return parseLogLine(raw, stream, ++this.sequence, receivedAt, source && this.parsersFor(source), formats);
  }

  /**
   * The plain-text format an event's fields were read from, by the rules for its source. Rules changed since it was
   * captured may read it otherwise, so a format is named only when they read the message and fields it has.
   */
  formatOf(event: LogEvent): string | undefined {
    if (event.isJson || event.raw === undefined) return undefined;
    const parsers = this.parsersFor({ serverId: event.serverId ?? '', server: event.server ?? '' });
    const again = parseLogLine(
      event.raw,
      event.stream ?? '',
      event.id,
      new Date(event.timestampMs ?? Date.now()),
      parsers,
    );
    const fields = event.fields ?? {};
    const read = again.fields ?? {};
    // A container's name and pod are added after the line is read.
    const keys = new Set([
      ...Object.keys(read),
      ...Object.keys(fields).filter((key) => key !== 'container' && key !== 'pod'),
    ]);
    const same =
      again.message === event.message &&
      [...keys].every((key) => Object.hasOwn(read, key) && Object.hasOwn(fields, key) && read[key] === fields[key]);
    return same ? formatLabel(event.raw, parsers) : undefined;
  }

  private parsersFor({ serverId, server }: { serverId: string; server: string }): readonly TextParser[] {
    if (!this.parsers.length) return this.parsers;
    const key = `${serverId}\0${server}`;
    let parsers = this.sourceParsers.get(key);
    if (!parsers) {
      if (this.sourceParsers.size >= 1000) this.sourceParsers.clear();
      parsers = this.parsers.filter((parser) => parser.appliesTo(serverId, server));
      this.sourceParsers.set(key, parsers);
    }
    return parsers;
  }

  commit(event: LogEvent, persist = false): void {
    if (persist) this.persist(event.raw ?? event.message ?? '');
    this.store.add(event);
  }

  /**
   * Add an event read from a session a teammate shared, as it was captured there: it is not parsed, written to disk,
   * or linked to a crash again. Gives it an id of this window.
   */
  addShared(event: LogEvent): number {
    event.id = ++this.sequence;
    this.store.addShared(event);
    return event.id;
  }

  accept(raw: string, stream: string, metadata: CaptureMetadata): LogEvent | undefined {
    const tag = metadata.container;
    const source = !tag ? metadata : (metadata.containerSource?.(tag) ?? containerSource(metadata.serverId, tag));
    // A timestamp printed by Docker stands in for the arrival time; one inside the payload still wins.
    const event = this.create(
      raw,
      stream,
      tag?.time !== undefined ? new Date(tag.time) : undefined,
      source,
      // A source that keeps only JSON drops its plain-text lines, so what would read them says nothing.
      metadata.jsonOnly ? undefined : this.lineFormats,
    );
    if (metadata.jsonOnly && !event.isJson) return undefined;
    if (metadata.accept && !metadata.accept(event)) return undefined;
    event.serverId = source.serverId;
    event.server = source.server;
    if (tag) {
      event.fields ??= {};
      if (!Object.hasOwn(event.fields, 'container')) event.fields.container = tag.container;
      if (tag.pod && !Object.hasOwn(event.fields, 'pod')) event.fields.pod = tag.pod;
    }
    event.sessionId = metadata.sessionId;
    event.truncated = metadata.truncated;
    if (event.truncated) event.isJson = false;
    if (metadata.location) event.location = metadata.location;
    // Imported and fetched lines arrive all at once, so arrival time says nothing about them.
    if (stream !== 'import' && stream !== 'remote') this.crashes.observe(event, Date.now());
    // Disk capture retains the physical line, including ANSI and surrounding whitespace.
    if (metadata.persist) this.persist(tag ? `${tag.container} | ${raw}` : raw);
    this.commit(event);
    return event;
  }
}
