// The Logs panel's requests that hand work to an agent, and what the panel is told about it: Fix on an event or a
// row, the Ask agent workflows, rows picked to send or copy, and the fix being watched.
import { ASK_WORKFLOWS, type AskWorkflow } from '../core/agent-asks';
import type { OverviewAgentSession, OverviewFix } from './overview';

/** The agents a workflow can be handed to by name: `copy` copies its prompt for the editor's own agent. */
export const ASK_AGENTS = ['copilot', 'claude', 'codex', 'copy'] as const;
export type AskAgent = (typeof ASK_AGENTS)[number];

/** Where in the panel Investigate was started. */
export const PANEL_INVESTIGATE_FROM = ['analyze', 'inspector', 'row'] as const;
export type PanelInvestigateFrom = (typeof PANEL_INVESTIGATE_FROM)[number];
/** What the fix banner and the AI tab can do: show the error, hand it back, review the changes, or dismiss it. */
export const BANNER_ACTIONS = ['show', 'again', 'changes', 'dismiss'] as const;
// The most rows a pick sends; the panel lists at most a page.
const MAX_PICKED = 1000;

export type AgentRequest =
  /** Hand the error an event shows to an agent; `query` finds the error's other events. */
  | { type: 'investigate'; id: number; query?: string; from?: PanelInvestigateFrom }
  /**
   * Start a workflow with an agent, sharing first if nothing is shared: everything, or with `chooseRuns` the runs
   * chosen. With `copy`, its prompt is copied rather than the agent chosen.
   */
  | {
      type: 'askAgent';
      workflow: AskWorkflow;
      query?: string;
      chooseRuns?: boolean;
      copy?: boolean;
      /** The agent to hand it to, as an agent's row in the AI tab names it; else one is chosen. */
      agent?: AskAgent;
    }
  /** Rows picked in the table: share their runs and hand their ids to an agent, or copy them as redacted JSON Lines. */
  | { type: 'sendEvents'; ids: number[] }
  | { type: 'copyEvents'; ids: number[] }
  /** Act on a fix the banner or the AI tab shows. */
  | { type: 'fixAction'; id: string; action: (typeof BANNER_ACTIONS)[number] }
  /** The agent sessions in this workspace, for the AI tab. */
  | { type: 'agentSessions' };

/** The agent sessions in this workspace, as the side bar's Agents view lists them; off offers to show them. */
export interface AgentSessionsMessage {
  type: 'agentSessions';
  enabled: boolean;
  sessions: OverviewAgentSession[];
  /** Where the sessions' costs' prices came from, while costs are shown. */
  costNote?: string;
}

/** Sharing and fixing with agents, for the Ask agent button, the fix banner, and the AI tab. */
export interface AgentAskView {
  /** While sharing: when the share started. */
  sharedAt?: number;
  /** While sharing: the agents that read recently and when each last did, the latest first. */
  readers?: { agent: string; at: number }[];
  /** The errors handed to an agent, newest first, until each is dismissed; the banner shows the first. */
  fixes?: OverviewFix[];
}

function ids(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((id): id is number => Number.isSafeInteger(id) && id >= 0).slice(0, MAX_PICKED);
  return list.length ? [...new Set(list)] : undefined;
}

/** An agent request from the panel, its values checked, or undefined when it is not one. */
export function parseAgentRequest(msg: Record<string, unknown>): AgentRequest | undefined {
  switch (msg.type) {
    case 'investigate': {
      const id = msg.id;
      if (!Number.isSafeInteger(id) || (id as number) < 0) return undefined;
      const query = typeof msg.query === 'string' && msg.query.length <= 2000 ? msg.query : undefined;
      const from = PANEL_INVESTIGATE_FROM.find((item) => item === msg.from);
      return { type: msg.type, id: id as number, ...(query ? { query } : {}), ...(from ? { from } : {}) };
    }
    case 'askAgent': {
      const workflow = ASK_WORKFLOWS.find((item) => item === msg.workflow);
      if (!workflow) return undefined;
      const query = typeof msg.query === 'string' ? msg.query.slice(0, 2000) : '';
      return {
        type: msg.type,
        workflow,
        ...(query ? { query } : {}),
        ...(msg.chooseRuns === true ? { chooseRuns: true } : {}),
        ...(msg.copy === true ? { copy: true } : {}),
        ...(ASK_AGENTS.includes(msg.agent as AskAgent) ? { agent: msg.agent as AskAgent } : {}),
      };
    }
    case 'sendEvents':
    case 'copyEvents': {
      const list = ids(msg.ids);
      return list ? { type: msg.type as 'sendEvents', ids: list } : undefined;
    }
    case 'agentSessions':
      return { type: msg.type };
    case 'fixAction': {
      const action = BANNER_ACTIONS.find((item) => item === msg.action);
      return action && typeof msg.id === 'string' && msg.id.length <= 20
        ? { type: msg.type, id: msg.id, action }
        : undefined;
    }
    default:
      return undefined;
  }
}
