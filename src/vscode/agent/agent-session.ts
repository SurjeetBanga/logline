import * as vscode from 'vscode';

// Hands a prompt to a new session of Claude Code or Codex in their own extension, through the links each extension
// handles: Claude Code opens a new session tab with the prompt in its input, for the person to read and send; Codex
// opens a new chat with the prompt in its composer.

export type SessionAgent = 'claude' | 'codex';

/** The extension that runs each agent's sessions in the editor. */
export const SESSION_EXTENSIONS: Record<SessionAgent, string> = {
  claude: 'anthropic.claude-code',
  codex: 'openai.chatgpt',
};

/** The link that opens a new session of `agent` with `prompt`, in the editor whose URL scheme is `scheme`. */
export function sessionLink(agent: SessionAgent, prompt: string, scheme: string): vscode.Uri {
  // The query is form-encoded, as each extension reads it with URLSearchParams: a `&` or `+` in the prompt stays.
  return vscode.Uri.from({
    scheme,
    authority: SESSION_EXTENSIONS[agent],
    path: agent === 'claude' ? '/open' : '/',
    query: new URLSearchParams({ prompt }).toString(),
  });
}

/** Whether the agent's extension is installed, so a session can open in the editor rather than in a terminal. */
export function hasSessionExtension(agent: SessionAgent): boolean {
  return vscode.extensions?.getExtension(SESSION_EXTENSIONS[agent]) !== undefined;
}

/**
 * Open a new session of the agent in its extension with the prompt. Resolves to false when the extension is not
 * installed or the editor would not open the link, so the caller can start the agent's CLI instead.
 */
export async function openAgentSession(agent: SessionAgent, prompt: string): Promise<boolean> {
  const extension = vscode.extensions?.getExtension(SESSION_EXTENSIONS[agent]);
  if (!extension) return false;
  let opened: boolean;
  try {
    await extension.activate();
    // Codex does not say whether the prompt reached its composer, so it is on the clipboard as well.
    if (agent === 'codex') await vscode.env.clipboard.writeText(prompt);
    opened = await vscode.env.openExternal(sessionLink(agent, prompt, vscode.env.uriScheme));
  } catch {
    return false;
  }
  // The editor opens a link of its own as soon as it routes it, whether or not Codex then fills its composer, so the
  // fallback stays in view until read rather than passing by in the status bar.
  if (opened && agent === 'codex')
    void vscode.window.showInformationMessage(
      'Logline: Opened Codex with the prompt. If its chat is empty, paste the prompt: it is on the clipboard.',
    );
  return opened;
}
