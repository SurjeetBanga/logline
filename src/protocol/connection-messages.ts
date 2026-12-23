import type { FailedJob, MinuteActivity } from '../core/connections/connection-activity';
import type { ConnectionType } from '../core/connections/connections';

/** A store the open project uses that has no connection yet, and the file that says so. */
export interface FoundStore {
  /** The file's address, which tells apart stores of one type in several repositories or folders. */
  id: string;
  type: ConnectionType;
  file: string;
  /** The repository or folder the file is in, by name. */
  where: string;
}

/** A connection's last hour, as the Connections tab draws it. */
export interface ConnectionActivityView extends MinuteActivity {
  id: string;
  /** For a CI system, its failed jobs, newest first. */
  jobs?: FailedJob[];
  /** The latest time read. */
  readAt?: number;
  /** Why the last read failed, and whether signing in again is the answer. */
  error?: string;
  signIn?: boolean;
  /** What the connection is set to read, as labels and values. */
  facts: [label: string, value: string][];
}

/** What the extension answers the Connections tab. */
export type ConnectionTabMessage =
  | { type: 'connectionActivity'; at: number; connections: ConnectionActivityView[]; found: FoundStore[] }
  | {
      type: 'connectionLogs';
      connectionId: string;
      /** When the minute starts. */
      fromMs: number;
      /** The run the logs are in, to show them in the Logs tab. */
      sessionId?: string;
      /** How many logs the minute has, of which `logs` are the newest. */
      total: number;
      logs: { level: string; message: string; atMs: number }[];
    };

/** What the Connections tab asks for. */
export type ConnectionTabRequest =
  /** Every connection's last hour, and the stores the project uses. */
  | { type: 'connectionActivity' }
  /** The logs of the minute a time is in. */
  | { type: 'connectionLogs'; connectionId: string; atMs: number }
  /** Read the last hour, or a CI system's last day, without leaving the tab. */
  | { type: 'connectionRead'; connectionId: string }
  /** Sign in again the way the last failure asks for, then read. */
  | { type: 'connectionSignIn'; connectionId: string }
  /** Connect a store found in the project. */
  | { type: 'addFoundConnection'; id: string };

export function parseConnectionTabRequest(msg: Record<string, unknown>): ConnectionTabRequest | undefined {
  if (msg.type === 'connectionActivity') return { type: msg.type };
  if (msg.type === 'addFoundConnection')
    return typeof msg.id === 'string' && msg.id ? { type: msg.type, id: msg.id } : undefined;
  if (typeof msg.connectionId !== 'string' || !msg.connectionId) return undefined;
  const connectionId = msg.connectionId.slice(0, 128);
  if (msg.type === 'connectionRead' || msg.type === 'connectionSignIn') return { type: msg.type, connectionId };
  return msg.type === 'connectionLogs' && Number.isFinite(msg.atMs)
    ? { type: msg.type, connectionId, atMs: msg.atMs as number }
    : undefined;
}
