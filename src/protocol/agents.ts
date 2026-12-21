import { readFilter, type AgentFilter } from '../core/agents/agent-panel';
import type { OverviewAi } from './overview';

// The messages between the Agents view, a page of its own in the side bar, and the editor.

/** What the editor sends: the sessions, sharing, and usage, and the filter kept for the workspace. */
export interface AgentsMessage {
  type: 'agents';
  ai: OverviewAi;
  filter: AgentFilter;
}

/** The commands the Agents view runs. */
export const AGENTS_COMMANDS = [
  'shareWithAgent',
  'stopSharing',
  'showAgentSessions',
  'openShare',
  'setUpAgent',
] as const;
export type AgentsCommand = (typeof AGENTS_COMMANDS)[number];

/** What the Agents view asks of the editor. */
export type AgentsRequest =
  /** The page loaded and wants the sessions. */
  | { type: 'ready' }
  /** The chips, the sort, or the usage period changed: keep the filter for the workspace. */
  | { type: 'filter'; filter: AgentFilter }
  /** Show an agent session's run in the Logs panel, by its run id. */
  | { type: 'showSession'; id: string }
  | { type: 'command'; command: AgentsCommand };

/** A message from the page, checked: anything unknown or malformed is undefined. */
export function agentsRequest(message: unknown): AgentsRequest | undefined {
  if (!message || typeof message !== 'object') return undefined;
  const value = message as Record<string, unknown>;
  switch (value.type) {
    case 'ready':
      return { type: 'ready' };
    case 'filter':
      return { type: 'filter', filter: readFilter(value.filter) };
    case 'showSession':
      return typeof value.id === 'string' && value.id ? { type: 'showSession', id: value.id } : undefined;
    case 'command':
      return AGENTS_COMMANDS.includes(value.command as AgentsCommand)
        ? { type: 'command', command: value.command as AgentsCommand }
        : undefined;
    default:
      return undefined;
  }
}
