import type { LogEvent, SessionStatus, SourceKind } from '../core/types';

// A `.logline` file: gzip-compressed JSON Lines. The first record is the header, then one record per event in the
// order they were captured, then the spans of the traces those events belong to, then a closing record, whose
// absence says the file was cut short. Every record is redacted (see session-export.ts), and none is trusted when
// it is read (see session-import.ts).

export const SESSION_EXTENSION = 'logline';
/** Raise it when a reader of this version would misread the file; a new optional property does not need it. */
export const SESSION_VERSION = 1;

/** What one file holds at most. A reader takes twice the text, so a file written at the limit always opens. */
export const SESSION_LIMITS = {
  events: 200_000,
  spans: 10_000,
  /** Characters of the span records, kept to half of what the span store holds. */
  spanText: 16 * 1024 * 1024,
  /** Bytes of the event records, uncompressed. */
  bytes: 256 * 1024 * 1024,
  /** Characters of one record. */
  record: 8 * 1024 * 1024,
  sources: 1000,
  runs: 1000,
} as const;

export interface SessionRun {
  id: string;
  serverId: string;
  /** Its command or task; a run without either goes by its source's name. */
  name?: string;
  kind?: SourceKind;
  status: SessionStatus;
  startedAt?: number;
  endedAt?: number;
  exitCode?: number;
  exitReason?: string;
  cwd?: string;
}

export interface SessionHeader {
  logline: 'session';
  version: number;
  /** The Logline that wrote it. */
  app: string;
  madeAt: string;
  /** The filter whose events these are. */
  search?: { query?: string; levels?: string[]; source?: string; run?: string };
  counts: { events: number; spans: number; sources: number; runs: number };
  /** What was left out to keep the file within its limits; the oldest events go first. */
  omitted: { events: number; spans: number };
  /** Values replaced by redaction. */
  redacted: number;
  /** The times of the first and last events, in milliseconds. */
  from?: number;
  to?: number;
  sources: { id: string; name: string; events: number }[];
  runs: SessionRun[];
}

/** An event without what only the window that captured it knows; its id orders it and ties a crash to its error. */
export type SessionEvent = Pick<LogEvent, (typeof EVENT_PROPERTIES)[number]>;

/** Everything of an event that is written; a property added to events stays out of files until it is added here. */
export const EVENT_PROPERTIES = [
  'id',
  'level',
  'message',
  'timestamp',
  'timestampMs',
  'isJson',
  'raw',
  'fields',
  'stream',
  'truncated',
  'serverId',
  'server',
  'sessionId',
  'taskName',
  'taskType',
  'taskState',
  'dependencies',
  'dependencyState',
  'exitReason',
  'location',
  'attachedTo',
] as const;
