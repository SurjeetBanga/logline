import type { ContainerTag } from '../core/container-prefix';
import { CrashLinker } from '../core/errors/crash-attach';
import { formatLabel, parseLogLine } from '../core/log-event';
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
  ): LogEvent {
    return parseLogLine(raw, stream, ++this.sequence, receivedAt, source && this.parsersFor(source));
  }

  /** The plain-text format an event's fields were read from, by the rules for its source. */
  formatOf(event: LogEvent): string | undefined {
    if (event.isJson || event.raw === undefined) return undefined;
    return formatLabel(event.raw, this.parsersFor({ serverId: event.serverId ?? '', server: event.server ?? '' }));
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

  accept(raw: string, stream: string, metadata: CaptureMetadata): LogEvent | undefined {
    const tag = metadata.container;
    const source = tag ? containerSource(metadata.serverId, tag) : metadata;
    // A timestamp printed by Docker stands in for the arrival time; one inside the payload still wins.
    const event = this.create(raw, stream, tag?.time !== undefined ? new Date(tag.time) : undefined, source);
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
