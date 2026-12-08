// What the Logline overview shows, built from what the window already knows: no capture path is touched.
import type { ServerSummary } from '../../capture/session-registry';
import { fullest, startOfDay, type CodexUsage } from '../../core/agents/codex-usage';
import type { ClaudeUsage } from '../../core/agents/claude-usage';
import type { StatusItem } from '../../core/status';
import type { ConnectionView } from '../../protocol/messages';
import type { OverviewAgentSession, OverviewAi, OverviewSource, OverviewView } from '../../protocol/overview';

/** The most sources of each kind the overview lists; the Logs panel's rail has the rest. */
export const OVERVIEW_SOURCES_MAX = 50;

/** What the AI usage section is built from. */
export interface OverviewAiInput {
  codex: CodexUsage;
  claude: ClaudeUsage;
  codexOn: boolean;
  claudeOn: boolean;
  sessionsEnabled: boolean;
  sessions: OverviewAgentSession[];
  sharing: { active: boolean; sources: number };
  agents: string[];
  /** Epoch milliseconds: a limit that reset by now is left out. */
  now: number;
}

export interface OverviewInput {
  status: StatusItem[];
  retained: number;
  bytes: number;
  maxBytes: number;
  errors: number;
  servers: ServerSummary[];
  /** Retained logs of a source. */
  events(serverId: string): number;
  connections: Pick<ConnectionView, 'sourceId' | 'label' | 'tailing'>[];
  ai: OverviewAiInput;
}

const live = (status: string) => status === 'running' || status === 'stopping';

/**
 * Copilot records no usage of its own outside its sessions: what its sessions active today spent, since the logs
 * were last cleared. A session that began yesterday counts whole.
 */
function copilotToday(input: OverviewAiInput): OverviewAi['copilot'] {
  if (!input.sessionsEnabled) return undefined;
  const day = startOfDay(input.now);
  const today = input.sessions.filter(
    (session) => session.serverId === 'agent:copilot' && session.lastAt !== undefined && session.lastAt >= day,
  );
  if (today.length === 0) return undefined;
  const tokens = today.reduce((sum, session) => sum + session.tokens.input + session.tokens.output, 0);
  return { tokens, sessions: today.length };
}

/** Codex's tokens and fullest plan limit that has not reset, Claude Code's tokens, and Copilot's sessions of today. */
function overviewAi(input: OverviewAiInput): OverviewAi {
  const limit = input.codexOn ? fullest(input.codex.limits.filter((l) => l.resetsAt > input.now)) : undefined;
  const copilot = copilotToday(input);
  return {
    ...(input.claudeOn ? { claude: { tokens: input.claude.tokens, cachedShare: input.claude.cachedShare } } : {}),
    ...(limit ? { codex: { window: limit.window, usedPercent: limit.usedPercent, resetsAt: limit.resetsAt } } : {}),
    ...(input.codexOn ? { codexTokens: input.codex.tokens } : {}),
    ...(copilot ? { copilot } : {}),
    claudeOn: input.claudeOn,
    codexOn: input.codexOn,
    sessionsEnabled: input.sessionsEnabled,
    sessions: input.sessions,
    sharing: input.sharing,
    agents: input.agents,
  };
}

export function overviewView(input: OverviewInput): OverviewView {
  const connected = new Set(input.connections.map((connection) => connection.sourceId));
  const byId = new Map(input.servers.map((server) => [server.id, server]));
  const local: OverviewSource[] = input.servers
    .filter((server) => !connected.has(server.id))
    .map((server) => ({
      id: server.id,
      label: server.label,
      ...(server.kind ? { kind: server.kind } : {}),
      running: live(server.status),
      events: input.events(server.id),
      ...(server.canStop ? { canStop: true } : {}),
    }))
    // Running sources first, each group in the rail's order.
    .sort((a, b) => Number(b.running) - Number(a.running))
    .slice(0, OVERVIEW_SOURCES_MAX);
  const connections: OverviewSource[] = input.connections.slice(0, OVERVIEW_SOURCES_MAX).map((connection) => {
    const server = byId.get(connection.sourceId);
    return {
      id: connection.sourceId,
      label: connection.label,
      running: connection.tailing || (server ? live(server.status) : false),
      events: input.events(connection.sourceId),
      ...(server?.canStop ? { canStop: true } : {}),
    };
  });
  return {
    type: 'overview',
    logs: input.retained,
    errors: input.errors,
    bytes: input.bytes,
    maxBytes: input.maxBytes,
    status: input.status.map((item) => ({
      area: item.area,
      state: item.state,
      summary: item.summary,
      ...(item.action ? { action: item.action.label } : {}),
    })),
    local,
    connections,
    ai: overviewAi(input.ai),
  };
}
