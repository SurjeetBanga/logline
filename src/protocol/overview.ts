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

/** One agent session that worked in this workspace, with what it has spent since the logs were last cleared. */
export interface OverviewAgentSession {
  /** The session's run id, which the Logs panel shows. */
  id: string;
  /** The agent's source. */
  serverId: string;
  /** Claude Code, Codex, or Copilot. */
  agent: string;
  /** Its title, or what the person first asked. */
  title: string;
  model?: string;
  tokens: { input: number; output: number; cached: number };
  toolCalls: number;
  failedCalls: number;
  /** When it last did something, in ms since the epoch. */
  lastAt?: number;
}

/** What the AI usage section shows. */
export interface OverviewAi {
  /** Claude Code's tokens of today, while `logline.aiUsage.claude` is on. */
  claude?: { tokens: number; cachedShare: number };
  /** Codex's fullest plan limit, while `logline.aiUsage.codex` is on and Codex recorded one. */
  codex?: { window: string; usedPercent: number; resetsAt: number };
  /** Codex's tokens of today, while `logline.aiUsage.codex` is on. */
  codexTokens?: number;
  /** The tokens of Copilot's sessions that were active today, while agent sessions are on and there is one. */
  copilot?: { tokens: number; sessions: number };
  /** `logline.aiUsage.claude` and `logline.aiUsage.codex`: off offers to turn it on. */
  claudeOn: boolean;
  codexOn: boolean;
  /** `logline.agentSessions.enabled`: off offers to show agent sessions. */
  sessionsEnabled: boolean;
  /** The sessions being read, newest first. */
  sessions: OverviewAgentSession[];
  sharing: { active: boolean; sources: number };
  /** MCP clients, such as Claude Code, that read shared logs recently. */
  agents: string[];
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
  ai: OverviewAi;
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
  'addLogs',
  'showAgentSessions',
  'enableClaudeUsage',
  'enableCodexUsage',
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
  /** Show an agent session's run in the Logs panel, by its run id. */
  | { type: 'showSession'; id: string };
