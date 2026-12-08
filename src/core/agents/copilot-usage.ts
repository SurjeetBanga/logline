import { startOfDay } from './codex-usage';

/** What Copilot's sessions spent today. */
export interface CopilotToday {
  tokens: number;
  sessions: number;
}

/** Of a session, what Copilot's usage of today is counted from. */
export interface SessionSpend {
  serverId: string;
  lastAt?: number;
  tokens: { input: number; output: number };
}

/**
 * Copilot records no usage outside its sessions: what its sessions active today spent, input and output. A session
 * that began yesterday counts whole. Nothing when no Copilot session was active today.
 */
export function copilotToday(sessions: readonly SessionSpend[], now: number): CopilotToday | undefined {
  const day = startOfDay(now);
  const today = sessions.filter(
    (session) => session.serverId === 'agent:copilot' && session.lastAt !== undefined && session.lastAt >= day,
  );
  if (today.length === 0) return undefined;
  const tokens = today.reduce((sum, session) => sum + session.tokens.input + session.tokens.output, 0);
  return { tokens, sessions: today.length };
}
