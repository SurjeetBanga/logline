// What the Logline overview in the side bar shows, and what it asks of the editor.
import type { StatusState } from '../core/status';
import type { SourceKind } from '../core/types';

/** One part of Logline, as Logline: Show Status reports it; choosing it runs its fix, when it has one. */
export interface OverviewStatus {
  area: string;
  state: StatusState;
  summary: string;
  /** What choosing it does, such as `Start the receiver`. */
  action?: string;
}

/** A source of logs: a command, task, terminal, file, browser, or connection. */
export interface OverviewSource {
  id: string;
  label: string;
  kind?: SourceKind;
  /** Something of it is running now. */
  running: boolean;
  /** Its retained logs. */
  events: number;
  /** A run of it can be stopped from Logline. */
  canStop?: boolean;
}

export interface OverviewSearch {
  id: string;
  name: string;
  query: string;
  /** New logs that match it are counted, and announced while the Logs panel is hidden. */
  watch?: boolean;
  /** New logs that matched it since it was last shown, while watched. */
  matched?: number;
}

/** Everything the overview shows, sent whole: it is small. */
export interface OverviewView {
  type: 'overview';
  logs: number;
  errors: number;
  bytes: number;
  maxBytes: number;
  status: OverviewStatus[];
  /** Commands, tasks, terminals, files, the browser, and agent sessions. */
  local: OverviewSource[];
  /** Saved connections to log stores, databases, and CI. */
  connections: OverviewSource[];
  searches: OverviewSearch[];
  sharing: { active: boolean; sources: number };
  /** MCP clients, such as Claude Code, that read shared logs recently. */
  agents: string[];
}

/** What a button in the overview runs, with no argument. */
export const OVERVIEW_COMMANDS = [
  'showLogs',
  'addConnection',
  'shareWithAgent',
  'stopSharing',
  'captureTerminals',
  'openFile',
  'setUpAgent',
  'showStatus',
] as const;
export type OverviewCommand = (typeof OVERVIEW_COMMANDS)[number];

export type OverviewRequest =
  /** The overview loaded and wants the current view. */
  | { type: 'ready' }
  | { type: 'command'; command: OverviewCommand }
  /** Show a source's logs in the Logs panel. */
  | { type: 'showSource'; id: string }
  | { type: 'stopSource'; id: string }
  /** Run the fix of a Status line, named by its area. */
  | { type: 'runStatus'; area: string }
  /** Apply a saved search in the Logs panel. */
  | { type: 'applySearch'; id: string }
  /** Watch a saved search, or stop watching it. */
  | { type: 'watchSearch'; id: string; watch: boolean };
