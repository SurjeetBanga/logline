import type { SignatureRow } from '../core/errors/signature-compare';

/** Production (a run fetched from a connection, or an imported file) against a local source's newest runs. */
export interface CompareRequest {
  baselineServerId: string;
  baselineSessionId?: string;
  localServerId: string;
}
/** An event shown beside its counterpart, with the fields whose values differ. */
export interface CompareSample {
  id: number;
  /** The run it was logged in. */
  sessionId?: string;
  timestamp?: string;
  level: string;
  message?: string;
  fields: Record<string, string | number | boolean>;
  differs: string[];
}
export interface CompareView {
  baseline: { serverId: string; sessionId?: string; label: string; events: number };
  local: { serverId: string; label: string };
  /** The local source's newest runs, oldest first; each row has a count per run. */
  runs: { id: string; label: string; startedAt: number }[];
  rows: (SignatureRow & { samples: { baseline?: CompareSample; local?: CompareSample } })[];
  summary: string;
}
