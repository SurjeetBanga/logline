import { startOfDay } from './codex-usage';

/** What Copilot's sessions spent today, or since another day. */
export interface CopilotToday {
  tokens: number;
}

/** Of a session, what Copilot's usage of today is counted from. */
export interface SessionSpend {
  serverId: string;
  lastAt?: number;
  tokens: { input: number; output: number };
}

/**
 * Copilot records no usage outside its sessions: what its sessions active today spent, input and output. A session
 * that began yesterday counts whole. Nothing when no Copilot session was active today. `since` begins earlier.
 */
export function copilotToday(
  sessions: readonly SessionSpend[],
  now: number,
  since = startOfDay(now),
): CopilotToday | undefined {
  const today = sessions.filter(
    (session) => session.serverId === 'agent:copilot' && session.lastAt !== undefined && session.lastAt >= since,
  );
  if (today.length === 0) return undefined;
  const tokens = today.reduce((sum, session) => sum + session.tokens.input + session.tokens.output, 0);
  return { tokens };
}
