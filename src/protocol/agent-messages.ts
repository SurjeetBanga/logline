// The Logs panel's requests that hand work to an agent, and what the panel is told about it: Fix on an event or a
// row, the Ask agent workflows, rows picked to send or copy, and the fix being watched.
import { ASK_WORKFLOWS, type AskWorkflow } from '../core/agent-asks';
import type { OverviewFix } from './overview';

/** Where in the panel Investigate was started. */
export const PANEL_INVESTIGATE_FROM = ['analyze', 'inspector', 'row'] as const;
export type PanelInvestigateFrom = (typeof PANEL_INVESTIGATE_FROM)[number];
/** What the fix banner can do: show the error, hand it back to the agent, or dismiss it. */
export const BANNER_ACTIONS = ['show', 'again', 'dismiss'] as const;
// The most rows a pick sends; the panel lists at most a page.
const MAX_PICKED = 1000;

export type AgentRequest =
  /** Hand the error an event shows to an agent; `query` finds the error's other events. */
  | { type: 'investigate'; id: number; query?: string; from?: PanelInvestigateFrom }
  /**
   * Start a workflow with an agent, sharing first if nothing is shared: everything, or with `chooseRuns` the runs
   * chosen. With `copy`, its prompt is copied rather than the agent chosen.
   */
  | { type: 'askAgent'; workflow: AskWorkflow; query?: string; chooseRuns?: boolean; copy?: boolean }
  /** Rows picked in the table: share their runs and hand their ids to an agent, or copy them as redacted JSON Lines. */
  | { type: 'sendEvents'; ids: number[] }
  | { type: 'copyEvents'; ids: number[] }
  /** Act on the fix the banner shows. */
  | { type: 'fixAction'; id: string; action: (typeof BANNER_ACTIONS)[number] };

/** Sharing and fixing with agents, for the Ask agent button and the fix banner. */
export interface AgentAskView {
  /** While sharing: when the share started, and whether an agent has read it since. */
  sharedAt?: number;
  read?: boolean;
  /** The newest error handed to an agent, until it is dismissed. */
  fix?: Pick<OverviewFix, 'id' | 'message' | 'agent' | 'phase'>;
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
      };
    }
    case 'sendEvents':
    case 'copyEvents': {
      const list = ids(msg.ids);
      return list ? { type: msg.type as 'sendEvents', ids: list } : undefined;
    }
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
