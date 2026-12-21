// What the views show of AI agents: their sessions, what they used, and sharing with them.
import type { UsageCalendar, UsagePeriod } from './usage-ledger';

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
