import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { ContainerTag, LineSplit } from '../core/container-prefix';
import type { SessionSummary, SourceKind } from '../core/types';

export interface SessionServer {
  id: string;
  label: string;
  jsonOnly?: boolean;
  shell?: boolean | string;
  taskName?: string;
  taskType?: string;
  dependencies?: string[];
  dependencyState?: string;
  source?: string;
  taskScope?: string;
  taskLabel?: string;
  sourceKind?: SourceKind;
  owned?: boolean;
  /** Rewrites each line before it is framed and parsed, such as a system log's records as Logline's JSON. */
  transformLine?: (line: string) => string;
  /** Set for a command Logline built that prints where each line came from, such as `kubectl logs --prefix`. */
  split?: LineSplit;
  /** The source for a line `split` tagged, when it is not one source per service under this one. */
  containerSource?: (tag: ContainerTag) => { serverId: string; server: string };
}

export interface Session {
  child: ChildProcessWithoutNullStreams;
  stopping: boolean;
  /** The process and its output pipes have closed. */
  exited: boolean;
  /** The process itself has exited; a descendant can still hold its output pipes open. */
  processExited?: boolean;
  server: SessionServer;
  record: SessionSummary;
}
