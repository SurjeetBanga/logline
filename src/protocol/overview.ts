// What the Logline overview in the side bar shows, and what it asks of the editor.
import type { UsageCalendar, UsagePeriod } from '../core/agents/usage-ledger';
import type { StatusState } from '../core/status';
import type { RunnableOrigin } from '../core/runnables';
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

/** One agent session that worked in this workspace, with all it has spent. */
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
  /** What its tokens cost, while costs are shown and some of its tokens have a price. */
  cost?: SessionCost;
  toolCalls: number;
  failedCalls: number;
  /** When it last did something, in ms since the epoch. */
  lastAt?: number;
}

/** What a session's tokens cost in US dollars, in all and by kind. */
export interface SessionCost {
  total: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Some of its tokens are of a model with no price, so the cost leaves them out. */
  partial?: boolean;
}

/** What an agent used: tokens, and what they cost while costs are shown. */
export interface Used {
  tokens: number;
  cost?: number;
}
/** An agent's use of today, and over longer periods when more than today is read. */
export interface AgentUse extends Used {
  /** Over each period, without those whose files are not all read yet. */
  periods?: Partial<Record<UsagePeriod, Used>>;
  /** On each day with any use, in no set order. */
  days?: (Used & { day: string })[];
  /** The share of the older session files that is read, 0 to 1, until all of them are. */
  reading?: number;
}

/** What the AI usage section shows: the agent sessions and sharing. Today's tokens are in the status bar. */
export interface OverviewAi {
  /** `logline.agentSessions.enabled`: off offers to show agent sessions. */
  sessionsEnabled: boolean;
  /** The sessions being read, newest first. */
  sessions: OverviewAgentSession[];
  sharing: { active: boolean; sources: number };
  /** MCP clients, such as Claude Code, that read shared logs recently. */
  agents: string[];
  /** Whether an agent such as Claude Code or Codex is set up to read shared logs; unknown when left out. */
  connected?: boolean;
  /** The usage the status bar reads, for each agent whose reading is on. */
  usage?: {
    /** The periods to choose from, when more than today is read. */
    calendar?: UsageCalendar;
    /** Codex's tokens of today and its plan limits that have not reset, shortest first. */
    codex?: AgentUse & { limits: { window: string; usedPercent: number; resetsAt: number }[] };
    /** Claude Code's tokens of today, and the share of its input read from the prompt cache, 0 to 1. */
    claude?: AgentUse & { cachedShare: number };
  };
  /** Where costs' prices came from, such as `At API prices of 2026-12-19`, while costs are shown. */
  costNote?: string;
}

/** One group of retained errors, as Analyze groups them. */
export interface OverviewErrorGroup {
  key: string;
  /** Its first line, as first logged. */
  message: string;
  count: number;
  /** Where it was raised or logged, such as `src/lib/payments.ts:40`. */
  location?: string;
  /** First seen in the last quarter of the retained range. */
  isNew?: boolean;
  /** The source its errors came from, by the name the Run view gives it, such as `dev`. */
  source?: string;
}

/** Something the workspace can run with its logs captured, such as a package.json script. */
export interface OverviewRunnable {
  id: string;
  name: string;
  origin: RunnableOrigin;
  /** The file it was found in, such as `package.json`. */
  file: string;
  /** The command it runs; none for a launch configuration. */
  command?: string;
  /** What it does, as its file says, such as a script's command line. */
  detail?: string;
}

/** The newest run of something started from Logline, a launch configuration, or a task. */
export interface OverviewRun {
  /** Its source's id. */
  id: string;
  label: string;
  kind?: SourceKind;
  state: 'running' | 'stopping' | 'exited' | 'failed';
  exitCode?: number;
  /** In ms since the epoch. */
  startedAt: number;
  endedAt?: number;
  /** The newest local address it printed, such as `http://localhost:5173/`. */
  url?: string;
  /** Its retained errors. */
  errors: number;
  canStop?: boolean;
  /** Logline can start it again: Restart while it runs, Rerun once it ended. */
  canRerun?: boolean;
}

/** The Run section: the runs, and what else can be run. */
export interface OverviewRunSection {
  runs: OverviewRun[];
  /** What the workspace can run, in the order found. */
  runnables: OverviewRunnable[];
  /** The id of the runnable to offer first, such as the `dev` script. */
  preferred?: string;
}

/** An error handed to an agent with Fix, and where its fix stands. */
export interface OverviewFix {
  id: string;
  message: string;
  location?: string;
  /** Who it was handed to, such as Claude Code. */
  agent: string;
  /** Handed over; files changed since; a run after the change is going; or settled. */
  phase: 'handed' | 'changed' | 'checking' | 'fixed' | 'failing';
  /** Files saved since it was handed over. */
  files: number;
  /** The source the error came from. */
  source: string;
  /** Logline runs the source again once the changes settle. */
  rerun?: boolean;
  /** Fixed: the events of the run that showed it, and the other errors in them. */
  events?: number;
  errors?: number;
  /** Failing: how often the error happened again. */
  occurrences?: number;
  /** When it was handed over, and when it settled, in ms since the epoch. */
  at: number;
  settledAt?: number;
}

export const FIX_ACTIONS = ['again', 'show', 'changes', 'dismiss'] as const;
export type FixAction = (typeof FIX_ACTIONS)[number];

/** An operation a local app served, such as `GET /orders/*`, as it was last served. */
export interface OverviewRequestStat {
  operation: string;
  /** How many times it was served. */
  count: number;
  /** The newest status and duration, when the logs had them. */
  status?: number;
  ms?: number;
  /** Its newest status was 500 or more, or it logged errors. */
  failed: boolean;
  /** It took a second or longer at least once. */
  slow: boolean;
  /** Its newest event has a trace. */
  trace: boolean;
}

/** The Requests section: what the app served, most recently served first. */
export interface OverviewRequests {
  /** The newest operations, and every failed or slow one among those kept. */
  list: OverviewRequestStat[];
  /** All operations kept, and how many of them failed or were slow. */
  total: number;
  failed: number;
  slow: number;
}

/** Everything the overview shows, sent whole: it is small. */
export interface OverviewView {
  type: 'overview';
  logs: number;
  errors: number;
  /** The largest error groups, most errors first. */
  errorGroups: OverviewErrorGroup[];
  /** How many error groups there are in all. */
  errorGroupCount: number;
  bytes: number;
  maxBytes: number;
  status: OverviewStatus[];
  /** Commands, tasks, terminals, files, the browser, and agent sessions. */
  local: OverviewSource[];
  /** Saved connections to log stores, databases, and CI. */
  connections: OverviewSource[];
  run: OverviewRunSection;
  /** The errors handed to an agent with Fix, newest first. */
  fixes: OverviewFix[];
  requests: OverviewRequests;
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
  'showErrors',
  'pickRunnable',
  'openShare',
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
  | { type: 'showSession'; id: string }
  /** Show an error group's logs in the Logs panel, by its key. */
  | { type: 'showError'; key: string }
  /** Hand an error group to an agent, by its key. */
  | { type: 'investigateError'; key: string }
  /** Run something the workspace can run, by its id. */
  | { type: 'runRunnable'; id: string }
  /** Start a source's newest run again, stopping it first while it runs. */
  | { type: 'rerun'; id: string }
  /** Open the local address a source's newest run printed. */
  | { type: 'openUrl'; id: string }
  /** Act on a fix: hand it back to the agent, show its error, show the changes, or dismiss it. */
  | { type: 'fix'; id: string; action: FixAction }
  /** Show an operation's logs, or its newest trace, in the Logs panel. */
  | { type: 'showRequest'; operation: string; trace?: boolean };
