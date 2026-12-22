import type { MetricSeriesData } from '../../core/query/metric-query';
import type { SqlDialect, SqlValue } from '../../core/query/remote-query';

export type Row = Record<string, unknown>;

export interface QueryOptions {
  timeoutMs: number;
  signal?: AbortSignal;
  /** At most this many rows, for a query that is run as typed rather than wrapped in a LIMIT. */
  maxRows?: number;
}

/** Runs read-only SQL against one database. */
export interface SqlDriver {
  readonly dialect: SqlDialect;
  query(sql: string, params: SqlValue[], options: QueryOptions): Promise<Row[]>;
  close(): Promise<void>;
}

/** A fetched row as a JSON log line, with its time when the row had one. */
export interface RemoteRecord {
  line: string;
  timeMs?: number;
}

export interface FetchRequest {
  query: string;
  /** A query in the store's own syntax, sent as it is instead of translating `query`. */
  native?: string;
  fromMs?: number;
  toMs?: number;
  limit: number;
  order: 'asc' | 'desc';
  /** Also count every matching row when the limit cuts the result short. */
  countTotal?: boolean;
  /**
   * Sees the first rows while more are still being read, so they can be shown sooner. A store that reads in
   * pages calls it once, with a small first page, when the limit asks for more than that page holds.
   */
  firstPage?(records: RemoteRecord[]): void;
}

export interface FetchResult {
  /** In the order the database returned them. */
  records: RemoteRecord[];
  /** Matching rows in the range, when counted. */
  total?: number;
  /** Search terms the database applied, and the ones left for Logline. */
  pushed: string[];
  local: string[];
  /** The statement that ran, for display. */
  statement: string;
  elapsedMs: number;
  /** Why the store returned only a part of what matched, such as one of its nodes failing; the records are kept. */
  partial?: string;
}

/** A store of logs outside the editor that can be searched over a time range. */
export interface RemoteConnector {
  fetchLogs(request: FetchRequest, signal?: AbortSignal): Promise<FetchResult>;
  /** Run a query typed by a person; only stores that speak SQL have it. */
  runSql?(sql: string, limit: number, signal?: AbortSignal): Promise<FetchResult>;
  /**
   * How late a log can become searchable after its own time, such as while a
   * service indexes it. Tails read this far back and skip what they showed.
   */
  readonly tailLagMs?: number;
  /** The shortest time between a tail's reads, for stores that limit how often they are searched; read before each one. */
  readonly tailPollMs?: number;
  /**
   * The services that logged in a window, most logs first; only stores that know services have it. A store
   * that cannot count them for free lists its services without a count.
   */
  services?(fromMs: number, toMs: number, signal?: AbortSignal): Promise<{ name: string; count?: number }[]>;
}

export interface MetricResult {
  series: MetricSeriesData[];
  /** The query that ran, for display. */
  statement: string;
  elapsedMs: number;
}

/** A store of metric time series. */
export interface MetricConnector {
  queryMetrics(query: string, fromMs: number, toMs: number, signal?: AbortSignal): Promise<MetricResult>;
  /** Metric names that contain `search`, for suggestions. */
  listMetrics(search: string, signal?: AbortSignal): Promise<string[]>;
}

/** A connection's store, as the editor uses it. */
export interface Connector extends RemoteConnector, Partial<MetricConnector> {
  /** A short description of what was reached, to confirm the connection works. */
  test(): Promise<string>;
  /** What a search would send, and which terms Logline would apply itself, without running it. */
  preview(query: string, fromMs?: number, toMs?: number): Promise<{ statement: string; local: string[] }>;
  dispose(): Promise<void>;
}

/** The error for a query stopped at its time limit. */
export function timedOut(timeoutMs: number): Error {
  const limit = timeoutMs < 1000 ? `${timeoutMs} ms` : `${Math.round(timeoutMs / 1000)} s`;
  return new Error(`The query took longer than ${limit} and was stopped.`);
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
