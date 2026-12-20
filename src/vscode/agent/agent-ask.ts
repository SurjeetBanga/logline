import type { AgentAskView, AgentRequest, AgentSessionsMessage } from '../../protocol/agent-messages';
import type { OverviewAgentSession } from '../../protocol/overview';
import { pricedSession } from '../../core/agents/agent-panel';
import { pricesNote, pricing, type ModelTokens } from '../../core/model-prices';
import type { Settings } from '../../core/settings';
import { currentPricing } from '../costs';
import type { Investigator } from './investigate';

export interface AgentAskHost {
  investigator?: Pick<Investigator, 'ask' | 'sendEvents' | 'fixStates' | 'showFix' | 'fixAgain' | 'dismissFix'>;
  agentBridge?: {
    sharedSince(): number | undefined;
    recentReads(): { agent: string; at: number }[];
  };
  agentSessions?: { readonly enabled: boolean; sessionStats(): (OverviewAgentSession & { models?: ModelTokens })[] };
  /** The settings that say how sessions' costs are shown. */
  config?: Settings;
  transfer: { copyEvents(ids: readonly number[]): Promise<void> };
}

/**
 * For the Ask agent button, the fix banner, and the AI tab: since when logs are shared, which agents read
 * them, and the errors handed to an agent.
 */
export function agentAskView(host: AgentAskHost): AgentAskView | undefined {
  const sharedAt = host.agentBridge?.sharedSince();
  const fixes = host.investigator?.fixStates() ?? [];
  const readers = sharedAt !== undefined ? host.agentBridge!.recentReads() : [];
  const view: AgentAskView = {
    ...(sharedAt !== undefined ? { sharedAt } : {}),
    ...(readers.length ? { readers } : {}),
    ...(fixes.length ? { fixes } : {}),
  };
  return Object.keys(view).length ? view : undefined;
}

/** How sessions are priced: without settings, not at all. */
const costs = (config: Settings | undefined) => (config ? currentPricing(config) : pricing({ showCost: false }));

/**
 * The panel's requests to start a workflow, send or copy picked rows, act on a fix, or list the agent sessions,
 * which is answered with them.
 */
export async function agentRequest(
  host: AgentAskHost,
  msg: Exclude<AgentRequest, { type: 'investigate' }>,
): Promise<AgentSessionsMessage | undefined> {
  const investigator = host.investigator;
  if (msg.type === 'agentSessions') {
    const enabled = host.agentSessions?.enabled ?? false;
    const prices = costs(host.config);
    return {
      type: 'agentSessions',
      enabled,
      sessions: enabled ? host.agentSessions!.sessionStats().map((stat) => pricedSession(stat, prices)) : [],
      ...(prices.show ? { costNote: pricesNote(prices) } : {}),
    };
  }
  if (msg.type === 'copyEvents') await host.transfer.copyEvents(msg.ids);
  else if (!investigator) return undefined;
  else if (msg.type === 'askAgent')
    await investigator.ask(msg.workflow, msg.query, msg.chooseRuns, msg.copy ? 'copy' : msg.agent);
  else if (msg.type === 'sendEvents') await investigator.sendEvents(msg.ids);
  else if (msg.action === 'show') await investigator.showFix(msg.id);
  else if (msg.action === 'again') await investigator.fixAgain(msg.id);
  // Review opens Source Control, which the message router does; the rest is Dismiss.
  else if (msg.action === 'dismiss') investigator.dismissFix(msg.id);
  return undefined;
}
