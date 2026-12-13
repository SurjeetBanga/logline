import type { AgentAskView, AgentRequest, AgentSessionsMessage } from '../../protocol/agent-messages';
import type { OverviewAgentSession } from '../../protocol/overview';
import type { Investigator } from './investigate';

export interface AgentAskHost {
  investigator?: Pick<Investigator, 'ask' | 'sendEvents' | 'fixStates' | 'showFix' | 'fixAgain' | 'dismissFix'>;
  agentBridge?: {
    shareReads(): { sharedAt?: number; read: boolean };
    recentReads(): { agent: string; at: number }[];
  };
  agentSessions?: { readonly enabled: boolean; sessionStats(): OverviewAgentSession[] };
  transfer: { copyEvents(ids: readonly number[]): Promise<void> };
}

/**
 * For the Ask agent button, the fix banner, and the AI tab: since when logs are shared, whether and when agents read
 * them, and the errors handed to an agent.
 */
export function agentAskView(host: AgentAskHost): AgentAskView | undefined {
  const reads = host.agentBridge?.shareReads();
  const fixes = host.investigator?.fixStates() ?? [];
  const readers = reads?.sharedAt !== undefined ? host.agentBridge!.recentReads() : [];
  const view: AgentAskView = {
    ...(reads?.sharedAt !== undefined ? { sharedAt: reads.sharedAt, read: reads.read } : {}),
    ...(readers.length ? { readers } : {}),
    ...(fixes.length ? { fixes } : {}),
  };
  return Object.keys(view).length ? view : undefined;
}

/**
 * The panel's requests to start a workflow, send or copy picked rows, act on a fix, or list the agent sessions,
 * which is answered with them.
 */
export async function agentRequest(
  host: AgentAskHost,
  msg: Exclude<AgentRequest, { type: 'investigate' }>,
): Promise<AgentSessionsMessage | undefined> {
  const investigator = host.investigator;
  if (msg.type === 'agentSessions')
    return {
      type: 'agentSessions',
      enabled: host.agentSessions?.enabled ?? false,
      sessions: host.agentSessions?.enabled ? host.agentSessions.sessionStats() : [],
    };
  if (msg.type === 'copyEvents') await host.transfer.copyEvents(msg.ids);
  else if (!investigator) return undefined;
  else if (msg.type === 'askAgent')
    await investigator.ask(msg.workflow, msg.query, msg.chooseRuns, msg.copy ? 'copy' : undefined);
  else if (msg.type === 'sendEvents') await investigator.sendEvents(msg.ids);
  else if (msg.action === 'show') await investigator.showFix(msg.id);
  else if (msg.action === 'again') await investigator.fixAgain(msg.id);
  // Review opens Source Control, which the message router does; the rest is Dismiss.
  else if (msg.action === 'dismiss') investigator.dismissFix(msg.id);
  return undefined;
}
