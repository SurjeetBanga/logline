import * as vscode from 'vscode';
import type { AgentSessionCapture } from '../../capture/agent-sessions';
import type { RuntimeState } from '../../capture/runtime-state';
import type { SessionRegistry } from '../../capture/session-registry';
import { AGENT_NAMES, agentSource, type AgentName } from '../../core/agents/agent-session';
import type { LogStore } from '../../core/log-store';
import { fromSharedSession } from '../../core/shared-session';
import type { LogEvent } from '../../core/types';
import type { AgentHintView } from '../../protocol/messages';

/** `<agent> <folder>` for each folder where the rail's offer of an agent's sessions was dismissed. */
const AGENT_HINTS_DISMISSED_KEY = 'logline.agentHints.dismissed';
const AGENT_SERVER_IDS = new Map<string, AgentName>(AGENT_NAMES.map((agent) => [agentSource(agent).serverId, agent]));

/** What the actions read from the window; the panel's requests go through it, so they can be stood in for. */
export interface AgentSessionHost {
  readonly agentSessions: AgentSessionCapture;
  readonly store: LogStore;
  readonly registry: SessionRegistry;
  readonly state: RuntimeState;
  showQuery(query: string): Promise<void>;
  showSource(sourceId: string, runId?: string, query?: string): Promise<void>;
}

/**
 * Agent sessions in the Logs panel: the rail's offer of an agent's sessions, reading them again, and the
 * inspector's actions on an agent's tool call.
 */
export class AgentSessionActions {
  constructor(
    private readonly host: AgentSessionHost,
    private readonly globalState: vscode.Memento,
  ) {}

  /** Agents whose sessions the rail offers, leaving out those dismissed in an open folder. */
  agentHints(): AgentHintView[] {
    const dismissed = new Set(this.globalState.get<string[]>(AGENT_HINTS_DISMISSED_KEY) ?? []);
    const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
    return this.host.agentSessions.hints
      .filter((hint) => !folders.some((folder) => dismissed.has(`${hint.agent} ${folder}`)))
      .map(({ agent, label, sessions }) => ({ agent, label, sessions }));
  }
  async agentHint(action: 'show' | 'dismiss', agent: AgentName): Promise<void> {
    if (action === 'show' && this.host.agentSessions.enabled) {
      // A removed agent comes back without asking: agent sessions are already on.
      this.host.agentSessions.restore(agent);
      void this.host.agentSessions.poll();
      await this.host.showQuery('kind:agent');
      return;
    }
    if (action === 'show') {
      // The dialog names the agents on offer here, not every agent Logline can read.
      const offered = this.agentHints().map((hint) => hint.label);
      await vscode.commands.executeCommand('logline.showAgentSessions', offered.length ? offered : undefined);
      return;
    }
    const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => `${agent} ${folder.uri.fsPath}`);
    const dismissed = new Set(this.globalState.get<string[]>(AGENT_HINTS_DISMISSED_KEY) ?? []);
    for (const key of folders) dismissed.add(key);
    // The newest ones are kept, so the list stays small however many folders are opened.
    await this.globalState.update(AGENT_HINTS_DISMISSED_KEY, [...dismissed].slice(-200));
    this.host.state.notify();
  }
  /** Removing an agent's source offers it in the rail again, even where its offer was dismissed. */
  /** A source was removed: if it was an agent's, its offer comes back. */
  sourceStopped(serverId: string): void {
    const agent = AGENT_SERVER_IDS.get(serverId);
    if (agent) this.undismissAgent(agent);
  }
  private undismissAgent(agent: AgentName): void {
    const folders = new Set((vscode.workspace.workspaceFolders ?? []).map((folder) => `${agent} ${folder.uri.fsPath}`));
    const dismissed = this.globalState.get<string[]>(AGENT_HINTS_DISMISSED_KEY) ?? [];
    if (dismissed.some((key) => folders.has(key)))
      void this.globalState.update(
        AGENT_HINTS_DISMISSED_KEY,
        dismissed.filter((key) => !folders.has(key)),
      );
  }
  /** An agent's tool call, from its actions in the inspector. */
  async agentCall(id: number, action: 'logs' | 'transcript' | 'terminal'): Promise<void> {
    const event = this.host.store.find(id);
    const fields = event?.fields;
    if (!event || fields?.kind !== 'agent') {
      void vscode.window.showWarningMessage('This agent event is no longer available.');
      return;
    }
    if (action === 'logs') {
      const query = agentCallQuery(event);
      if (query) await this.host.showSource('', undefined, query);
      else void vscode.window.showWarningMessage('This agent event has no time to look around.');
      return;
    }
    if (action === 'transcript') {
      const file = event.sessionId && this.host.agentSessions.transcriptOf(event.sessionId);
      if (!file) {
        void vscode.window.showWarningMessage("This session's transcript is no longer being read.");
        return;
      }
      await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true });
      return;
    }
    const command = typeof fields.command === 'string' ? fields.command : undefined;
    if (!command) return;
    // A file someone sent must not bring a command to a terminal, even one that waits for Enter.
    if (fromSharedSession(event)) {
      void vscode.window.showWarningMessage('This command is from a shared session, so Logline does not open it here.');
      return;
    }
    // Cut short in the log, it is not what the agent ran, and pasted it could run something else.
    if (command.endsWith('…')) {
      void vscode.window.showWarningMessage(
        'This command was cut short in the log. Open the transcript to see all of it.',
      );
      return;
    }
    const cwd = event.sessionId ? this.host.registry.records.get(event.sessionId)?.cwd : undefined;
    const terminal = vscode.window.createTerminal({ name: 'Agent command', ...(cwd ? { cwd } : {}) });
    terminal.show();
    // A line break sent to a shell runs the line before it, and other control characters act as keys, so a command
    // with any is copied for the person to paste, where the terminal asks before pasting several lines.
    if (/[\u0000-\u0008\u000a-\u001f\u007f]/.test(command)) {
      await vscode.env.clipboard.writeText(command);
      void vscode.window.showInformationMessage(
        'The command has a line break or a control character, so it was copied rather than pasted, where it could run. Paste it into the terminal to review it.',
      );
      return;
    }
    // Pasted, not run: the person reads it and presses Enter.
    terminal.sendText(command, false);
  }
  /**
   * Read agent sessions again from their start, such as after a clear: one
   * run's, one agent's, or with neither every one's. Their logs are dropped
   * first, so nothing shows twice. Returns how many sessions are read again.
   */
  reloadAgentSessions(serverId?: string, sessionId?: string): number {
    if (!this.host.agentSessions.enabled) return 0;
    const runs = this.host.agentSessions.reload({ serverId, sessionId });
    this.host.store.removeSessions(new Set(runs));
    this.host.state.status = runs.length
      ? `Reading ${runs.length === 1 ? 'the agent session' : `${runs.length.toLocaleString()} agent sessions`} again`
      : 'No agent sessions to read again';
    this.host.state.invalidate();
    void this.host.agentSessions.poll();
    return runs.length;
  }
}

/** The app's logs while an agent's tool call ran: every source but the agents, from its start to its end. */
export function agentCallQuery(event: LogEvent): string | undefined {
  const start = event.timestampMs;
  if (start === undefined) return undefined;
  const duration = typeof event.fields?.durationMs === 'number' ? event.fields.durationMs : 0;
  // A second either side catches what the call set off as it began and ended.
  const from = new Date(start - 1000).toISOString();
  const to = new Date(start + duration + 1000).toISOString();
  return `-kind:agent @timestamp:[${from} TO ${to}]`;
}
