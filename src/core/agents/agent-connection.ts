// How far an agent got towards reading what is shared: set up, its MCP server registered, and started by the agent
// since. Each stage misses a different step, and saying only "Connected" hid which.

/** The stages of an agent set up for Logline, before it reads. */
export const AGENT_STAGES = ['not_set_up', 'not_registered', 'not_started', 'connected'] as const;
export type AgentStage = (typeof AGENT_STAGES)[number];

/** Whether an agent's configuration names the Logline server: `unknown` when it could not be read. */
export type Registered = 'yes' | 'no' | 'unknown';

/** An agent's stage from what is known: set up, registered, when it was set up, and when it last started Logline. */
export function agentStage(known: {
  setUp: boolean;
  registered: Registered;
  setUpAt?: number;
  startedAt?: number;
}): AgentStage {
  if (!known.setUp) return 'not_set_up';
  if (known.registered === 'no') return 'not_registered';
  // A server started before the agent was set up again was an earlier setup's.
  if (known.startedAt !== undefined && (known.setUpAt === undefined || known.startedAt >= known.setUpAt))
    return 'connected';
  return 'not_started';
}

/** Whether Claude Code's configuration has a server named logline, at user scope or for any project. */
export function claudeHasServer(text: string): boolean {
  const config = JSON.parse(text) as {
    mcpServers?: Record<string, unknown>;
    projects?: Record<string, { mcpServers?: Record<string, unknown> }>;
  };
  if (config?.mcpServers && Object.hasOwn(config.mcpServers, 'logline')) return true;
  return Object.values(config?.projects ?? {}).some(
    (project) => project?.mcpServers !== undefined && Object.hasOwn(project.mcpServers, 'logline'),
  );
}

/** Whether a Codex `config.toml` has a server named logline. */
export function codexHasServer(text: string): boolean {
  return /^\s*\[\s*mcp_servers\s*\.\s*("logline"|'logline'|logline)\s*\]/m.test(text);
}

/** The editor's own agent's MCP client, by the name it gives Logline's server: Cursor, Windsurf, Kiro. */
export function isHostClient(client: string | undefined, host: string): boolean {
  const name = (client ?? '').toLowerCase();
  const first = host.toLowerCase().split(/\s+/)[0];
  if (!first) return false;
  // Windsurf, now Devin Desktop, names its client after Codeium.
  return name.includes(first) || (/windsurf|devin/.test(first) && /windsurf|codeium|devin/.test(name));
}
