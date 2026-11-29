import type { LogEvent } from '../types';

/** Answers `changed:true`, and changes its version whenever an answer could. */
export interface ChangeScopeLike {
  readonly version: string;
  matches(event: LogEvent): boolean;
}

export interface Stats {
  total: number;
  retained: number;
  discarded: number;
  truncated: number;
  bytes: number;
  maxBytes: number;
  maxRows: number;
}

export interface PageOptions {
  query?: string;
  // A server selected in the UI is an exact identity filter. This stays
  // separate from query text, where serverId:foo intentionally remains a
  // substring search for compatibility with the search language.
  serverId?: string;
  // Omitted = no filter (all levels). An empty array deliberately matches
  // nothing — that's a real, distinct choice from "not filtering at all".
  levels?: string[];
  page?: number;
  before?: number;
  /** Sort by a field; omitted keeps capture order. */
  sort?: string;
  sortDirection?: 'asc' | 'desc';
  /** Restrict analysis/export helpers to one capture session. */
  sessionId?: string;
  /** Restrict a scan to a set of capture sessions. `[]` matches nothing. */
  sessionIds?: readonly string[];
  /** Internal readers can retain the complete event payload, including raw text. */
  full?: boolean;
  from?: number;
  to?: number;
}

export interface PageResult extends Stats {
  events: LogEvent[];
  page: number;
  pages: number;
  matched: number;
}

export interface SuggestedValue {
  value: string;
  count: number;
}
