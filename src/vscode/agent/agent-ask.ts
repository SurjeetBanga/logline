import type { AgentAskView, AgentRequest } from '../../protocol/agent-messages';
import type { Investigator } from './investigate';

export interface AgentAskHost {
  investigator?: Pick<Investigator, 'ask' | 'sendEvents' | 'fixStates' | 'showFix' | 'fixAgain' | 'dismissFix'>;
  agentBridge?: { shareReads(): { sharedAt?: number; read: boolean } };
  transfer: { copyEvents(ids: readonly number[]): Promise<void> };
}

/** For the Ask agent button and the fix banner: since when logs are shared and whether read, and the newest fix. */
export function agentAskView(host: AgentAskHost): AgentAskView | undefined {
  const reads = host.agentBridge?.shareReads();
  const fix = host.investigator?.fixStates()[0];
  const view: AgentAskView = {
    ...(reads?.sharedAt !== undefined ? { sharedAt: reads.sharedAt, read: reads.read } : {}),
    ...(fix ? { fix: { id: fix.id, message: fix.message, agent: fix.agent, phase: fix.phase } } : {}),
  };
  return Object.keys(view).length ? view : undefined;
}

/** The panel's requests to start a workflow, send or copy picked rows, or act on the fix banner. */
export async function agentRequest(
  host: AgentAskHost,
  msg: Exclude<AgentRequest, { type: 'investigate' }>,
): Promise<void> {
  const investigator = host.investigator;
  if (msg.type === 'copyEvents') return host.transfer.copyEvents(msg.ids);
  if (!investigator) return;
  if (msg.type === 'askAgent')
    await investigator.ask(msg.workflow, msg.query, msg.chooseRuns, msg.copy ? 'copy' : undefined);
  else if (msg.type === 'sendEvents') await investigator.sendEvents(msg.ids);
  else if (msg.action === 'show') await investigator.showFix(msg.id);
  else if (msg.action === 'again') await investigator.fixAgain(msg.id);
  else investigator.dismissFix(msg.id);
}
