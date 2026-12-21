import type { AgentUse, OverviewAgentSession, OverviewAi } from '../../protocol/overview';
import { ageText, shortCount } from '../counts';
import { dollars, tokensCost, type ModelTokens, type Pricing } from '../model-prices';
import { shownSpan, spanTitle, useBars, useLine, type UseBars } from './usage-bars';
import { usagePeriods, type UsagePeriod, type UsageSpan } from './usage-ledger';

// What the Agents view shows, worked out the same way in the page and in the editor: which sessions the
// filter and the search let through, grouped by agent with each agent's token use, and the summary its
// header shows while folded. Nothing here reads the DOM or the editor.

/** What the Agents view hides and how it sorts; kept for the workspace. */
export interface AgentFilter {
  hiddenAgents: string[];
  /** Only sessions active in the last ten minutes. */
  activeOnly: boolean;
  sort: 'recent' | 'tokens';
  /** What each agent's line and bars cover. It hides no session. */
  period: UsagePeriod;
}
export const NO_FILTER: AgentFilter = { hiddenAgents: [], activeOnly: false, sort: 'recent', period: 'month' };

/** A session is active when it did something in the last 10 minutes. */
export const ACTIVE_MS = 10 * 60_000;
/** The sessions listed under an agent before **N more**. */
export const SESSIONS_PER_AGENT = 5;
/** A plan limit is drawn in the warning colour from this percent, and as full from `LIMIT_FULL`. */
export const LIMIT_WARN = 75;
export const LIMIT_FULL = 90;

/** A filter read back from storage or a message, with anything unknown dropped. */
export function readFilter(value: unknown): AgentFilter {
  const saved = value && typeof value === 'object' ? (value as Partial<AgentFilter>) : {};
  return {
    hiddenAgents: Array.isArray(saved.hiddenAgents)
      ? saved.hiddenAgents.filter((item): item is string => typeof item === 'string')
      : [],
    activeOnly: saved.activeOnly === true,
    sort: saved.sort === 'tokens' ? 'tokens' : 'recent',
    period: usagePeriods('30days').find((period) => period === saved.period) ?? NO_FILTER.period,
  };
}

/** Whether the filter hides anything; the sort and the period are not filters. */
export const filtering = (filter: AgentFilter) => filter.hiddenAgents.length > 0 || filter.activeOnly;

/** When a session was last active, as people say it: now, 5m ago, yesterday. */
export function lastActive(at: number, now: number): string {
  const age = ageText(at, now);
  if (age === 'now') return 'now';
  const days = Math.floor(Math.max(0, now - at) / 86_400_000);
  return days === 1 ? 'yesterday' : `${age} ago`;
}

/** A model as people say it: `claude-opus-4-5-20251101` is Opus 4.5; `gpt-5.1-codex` stays as it is. */
export function modelText(model: string | undefined): string {
  if (!model) return 'Unknown model';
  const name = model.replace(/^claude-/, '').replace(/-\d{8}$/, '');
  const family = /^(opus|sonnet|haiku|fable)-(\d+)(?:-(\d+))?$/.exec(name);
  if (!family) return name;
  return `${family[1]!.charAt(0).toUpperCase()}${family[1]!.slice(1)} ${family[2]}${family[3] ? `.${family[3]}` : ''}`;
}

/** The colour an agent's bars are drawn in: one of the editor's chart colours. */
export function agentColor(agent: string): 'orange' | 'blue' | 'purple' | 'green' {
  if (agent === 'Claude Code') return 'orange';
  if (agent === 'Codex') return 'blue';
  if (agent === 'Copilot') return 'purple';
  return 'green';
}

export const sessionTotal = (session: OverviewAgentSession) => session.tokens.input + session.tokens.output;

/**
 * A session as the views show it: its tokens by model priced into a cost while costs are shown. Copilot bills by plan
 * request, not by token, so its sessions have no cost.
 */
export function pricedSession(
  stat: OverviewAgentSession & { models?: ModelTokens },
  costs: Pricing,
): OverviewAgentSession {
  const { models, ...session } = stat;
  if (!costs.show || !models || session.agent === 'Copilot') return session;
  const { cost, unpriced, input, output, cacheRead, cacheWrite } = tokensCost(models, costs.price);
  if (cost <= 0) return session;
  return {
    ...session,
    cost: { total: cost, input, output, cacheRead, cacheWrite, ...(unpriced ? { partial: true } : {}) },
  };
}

/** `≈ $22.10`, the way every cost is shown: an estimate. */
export const costText = (cost: number) => `≈ ${dollars(cost)}`;

/**
 * A session's hover, the same in the AI tab and the Agents view: its title, then `Label\tvalue` lines, which the
 * tooltip sets out as a table, of its agent and model, tokens, cost by kind of token (cache reads and writes make
 * most of a long session's cost), tool calls, and when it was last active; then where the prices came from, and
 * what choosing it does.
 */
export function sessionTip(session: OverviewAgentSession, now: number, costNote = '', action = ''): string {
  const { tokens, cost } = session;
  const failed = session.failedCalls ? ` · ${session.failedCalls.toLocaleString()} failed` : '';
  const prices = [costNote, cost?.partial ? 'some of its models have no price' : ''].filter(Boolean).join('; ');
  return [
    session.title,
    `Agent\t${session.agent}`,
    session.model && `Model\t${modelText(session.model)}`,
    `Tokens\t${shortCount(tokens.input)} in · ${shortCount(tokens.output)} out`,
    tokens.cached > 0 && `Cached\t${shortCount(tokens.cached)} read from cache`,
    cost && `Cost\t${costText(cost.total)}`,
    cost && `\t${dollars(cost.input)} in · ${dollars(cost.output)} out`,
    cost && `\t${dollars(cost.cacheRead)} cache reads · ${dollars(cost.cacheWrite)} cache writes`,
    `Tool calls\t${session.toolCalls.toLocaleString()}${failed}`,
    session.lastAt !== undefined && `Active\t${lastActive(session.lastAt, now)}`,
    cost && prices && `${prices.charAt(0).toUpperCase()}${prices.slice(1)}.`,
    action,
  ]
    .filter(Boolean)
    .join('\n');
}

/** The cost of sessions, for those that have one; nothing when none does. */
export function sessionsCost(sessions: readonly OverviewAgentSession[]): number | undefined {
  let total: number | undefined;
  for (const session of sessions) if (session.cost) total = (total ?? 0) + session.cost.total;
  return total;
}
export const isActive = (session: OverviewAgentSession, now: number) =>
  session.lastAt !== undefined && now - session.lastAt < ACTIVE_MS;

/** Whether every word of the search is in the session's title, model, or agent. */
export function matches(session: OverviewAgentSession, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = [session.title, session.model ?? '', modelText(session.model), session.agent].join(' ').toLowerCase();
  return words.every((word) => text.includes(word));
}

/** The sessions the filter and the search let through, in the filter's order. */
export function shownSessions(ai: OverviewAi, filter: AgentFilter, now: number, query = ''): OverviewAgentSession[] {
  const shown = ai.sessions.filter(
    (session) =>
      !filter.hiddenAgents.includes(session.agent) &&
      (!filter.activeOnly || isActive(session, now)) &&
      matches(session, query),
  );
  if (filter.sort === 'tokens') shown.sort((a, b) => sessionTotal(b) - sessionTotal(a));
  else shown.sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0));
  return shown;
}

/** Every agent the view knows of: those with sessions, then those whose usage alone is read. */
export function agentNames(ai: OverviewAi): string[] {
  const names = new Set(ai.sessions.map((session) => session.agent));
  if (ai.usage?.claude) names.add('Claude Code');
  if (ai.usage?.codex) names.add('Codex');
  return [...names];
}

export interface PanelLimit {
  window: string;
  /** Used, 0 to 100, rounded down. */
  percent: number;
  resetsAt: number;
  level: 'ok' | 'warn' | 'full';
}

export interface PanelAgent {
  name: string;
  color: ReturnType<typeof agentColor>;
  /** Its use beside its name, such as `44M today · 99% cache` or `786M · this month · ≈ $522`. */
  use?: string;
  /** A bar for each day of a period longer than today. */
  bars?: UseBars;
  limits: PanelLimit[];
  sessions: OverviewAgentSession[];
}

export interface AgentPanel {
  /** Sessions in all, and those shown. */
  total: number;
  shown: number;
  /** One chip for each agent the view knows, with its sessions and whether the filter hides it. */
  chips: { name: string; count: number; hidden: boolean }[];
  /** Sessions active now, for the Active chip. */
  active: number;
  /** What the chips hide, such as `active only` or `Codex hidden`; empty when they hide nothing. */
  hidden: string[];
  /** The periods to choose from, with the one shown; empty when only today is read or no agent shown has usage. */
  periods: { period: UsagePeriod; title: string; on: boolean }[];
  /** The agents with something to show, the one active most recently first. */
  agents: PanelAgent[];
  /** The tokens of the largest session shown, which the bars are drawn against. */
  largest: number;
}

/** What the Agents view shows for a filter and a search. */
export function agentPanel(ai: OverviewAi, filter: AgentFilter, now: number, query = ''): AgentPanel {
  const names = agentNames(ai);
  const shown = shownSessions(ai, filter, now, query);
  // The search box shows what it matches, so the line names only what the chips hide.
  const hidden = [
    ...(filter.activeOnly ? ['active only'] : []),
    ...filter.hiddenAgents.filter((name) => names.includes(name)).map((name) => `${name} hidden`),
  ];
  const latest = (name: string) => Math.max(0, ...shown.filter((s) => s.agent === name).map((s) => s.lastAt ?? 0));
  const calendar = ai.usage?.calendar;
  const span = shownSpan(calendar, filter.period);
  const agents: PanelAgent[] = [];
  for (const name of names.filter((name) => !filter.hiddenAgents.includes(name))) {
    const sessions = shown.filter((session) => session.agent === name);
    const usage = agentUsage(ai, name, span);
    // A search shows only the agents it matched; otherwise an agent shows while it has sessions or usage.
    if (sessions.length === 0 && (query.trim() || !usage.use)) continue;
    agents.push({ name, color: agentColor(name), ...usage, sessions });
  }
  if (calendar && span && span.period !== 'today') {
    const used = agents.flatMap(({ name }) => {
      const use = agentUse(ai, name);
      return use ? [{ name, use }] : [];
    });
    const bars = useBars(used, span, calendar.today);
    for (const agent of agents) if (bars.has(agent.name)) agent.bars = bars.get(agent.name);
  }
  agents.sort((a, b) => latest(b.name) - latest(a.name) || a.name.localeCompare(b.name));
  return {
    total: ai.sessions.length,
    shown: shown.length,
    chips: names.map((name) => ({
      name,
      count: ai.sessions.filter((session) => session.agent === name).length,
      hidden: filter.hiddenAgents.includes(name),
    })),
    active: ai.sessions.filter((session) => isActive(session, now)).length,
    hidden,
    periods:
      calendar && calendar.spans.length > 1 && agents.some((agent) => agent.use)
        ? calendar.spans.map((each) => ({ period: each.period, title: spanTitle(each), on: each === span }))
        : [],
    agents,
    largest: shown.reduce((most, session) => Math.max(most, sessionTotal(session)), 0),
  };
}

const agentUse = (ai: OverviewAi, name: string): AgentUse | undefined =>
  name === 'Codex' ? ai.usage?.codex : name === 'Claude Code' ? ai.usage?.claude : undefined;

/** An agent's use over the period shown and its plan limits, as the status bar reads them. */
function agentUsage(ai: OverviewAi, name: string, span?: UsageSpan): Pick<PanelAgent, 'use' | 'limits'> {
  const longer = span && span.period !== 'today' ? span : undefined;
  if (name === 'Codex' && ai.usage?.codex) {
    const { tokens, limits, cost } = ai.usage.codex;
    return {
      use: longer
        ? useLine(ai.usage.codex, longer)
        : [`${shortCount(tokens)} today`, ...(cost ? [costText(cost)] : [])].join(' · '),
      limits: limits.map(({ window, usedPercent, resetsAt }) => ({
        window,
        percent: Math.min(100, Math.max(0, Math.floor(usedPercent))),
        resetsAt,
        level: usedPercent >= LIMIT_FULL ? 'full' : usedPercent >= LIMIT_WARN ? 'warn' : 'ok',
      })),
    };
  }
  if (name === 'Claude Code' && ai.usage?.claude) {
    if (longer) return { use: useLine(ai.usage.claude, longer), limits: [] };
    const { tokens, cachedShare, cost } = ai.usage.claude;
    const parts = [`${shortCount(tokens)} today`, ...(tokens ? [`${Math.round(cachedShare * 100)}% cache`] : [])];
    return { use: [...parts, ...(cost ? [costText(cost)] : [])].join(' · '), limits: [] };
  }
  return { limits: [] };
}

/** What the Agents view's header says beside its name, even while folded: `2 sessions · 256k · sharing on`. */
export function agentSummary(ai: OverviewAi, filter: AgentFilter, now: number): string {
  const sessions = ai.sessionsEnabled ? shownSessions(ai, filter, now) : [];
  const parts: string[] = [];
  if (sessions.length > 0) {
    const count = filtering(filter)
      ? `${sessions.length} of ${ai.sessions.length} sessions`
      : `${sessions.length} ${sessions.length === 1 ? 'session' : 'sessions'}`;
    parts.push(count, shortCount(sessions.reduce((sum, session) => sum + sessionTotal(session), 0)));
    const cost = sessionsCost(sessions);
    if (cost) parts.push(costText(cost));
  }
  parts.push(ai.sharing.active ? 'sharing on' : 'not sharing');
  return parts.join(' · ');
}
