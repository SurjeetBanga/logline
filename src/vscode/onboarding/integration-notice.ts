import * as vscode from 'vscode';
import { fixLabel, type IntegrationCause, integrationRemedy } from '../../core/integration-cause';
import {
  READABLE_POWERSHELL_TITLE,
  SHELL_INTEGRATION_DOCS,
  type ShellFamily,
  unreadableTerminalText,
} from '../../core/shell-integration';
import type { NudgeStep } from '../../core/usage-events';
import { shellKind } from '../agent/agent-setup';

/** Set once someone chose not to hear about terminals without shell integration again. */
export const INTEGRATION_NOTICE_KEY = 'logline.integrationNotice.never';

const OPEN_POWERSHELL = `Open ${READABLE_POWERSHELL_TITLE}`;
const RUN_COMMAND = 'Run Command';
const LEARN_MORE = 'Learn More';
const NEVER = "Don't Show Again";

export interface IntegrationNoticeOptions {
  global: Pick<vscode.Memento, 'get' | 'update'>;
  record?: (step: NudgeStep) => void;
  /** Whether a terminal of this shell can be opened in a form Logline reads. */
  fixable?: (shell: string | undefined) => boolean;
}

/** Why a shell may not have brought up shell integration, from its path or name. */
export function integrationHint(shell: string | undefined): string {
  const name = (shell ?? '').toLowerCase();
  if (/(^|[\\/])cmd(\.exe)?$/.test(name))
    return 'Command Prompt has no shell integration; run your app in PowerShell or Git Bash instead.';
  if (/pwsh|powershell/.test(name))
    return "PowerShell's often does not start when its execution policy blocks scripts or a custom prompt replaces VS Code's.";
  return 'A custom prompt or shell configuration can stop it from starting.';
}

/** What was found about the terminal: why it cannot be read, its PowerShell's version, and whether its profile runs. */
export interface NoticeCause {
  cause: IntegrationCause;
  version?: string;
  profileRuns?: boolean;
  /** The terminal it describes, which the fix button acts on. */
  terminal?: object;
}

/**
 * Says, once a window and until told not to, that capture is on but a
 * terminal cannot be read because it has no shell integration: without this,
 * capture says it is on and nothing ever arrives. With the cause found, it
 * names it and leads with its fix.
 */
export class IntegrationNotice {
  private told = false;

  constructor(private readonly options: IntegrationNoticeOptions) {}

  /** A terminal came up without shell integration; returns whether it was said. */
  async noIntegration(shell: string | undefined, found?: NoticeCause): Promise<boolean> {
    const { global, record } = this.options;
    if (this.told || global.get<boolean>(INTEGRATION_NOTICE_KEY, false)) return false;
    this.told = true;
    record?.('shown');
    const fixable = this.options.fixable?.(shell) ?? false;
    const remedy = integrationRemedy(found?.cause, fixable, found?.profileRuns);
    const fix = remedy.fix ? fixLabel(remedy.fix) : undefined;
    let message: string;
    if (found) {
      const family = shellKind(shell) as ShellFamily;
      message = `Logline can't capture this terminal. ${unreadableTerminalText(1, family, fixable, found).detail}`;
    } else {
      const next = fixable
        ? `${READABLE_POWERSHELL_TITLE} loads shell integration for its own terminal and changes no setting; Run Command captures a command without it.`
        : 'Run Command captures a command without it.';
      message = `Logline cannot capture this terminal: its shell integration did not start, so VS Code does not pass on its output. ${integrationHint(shell)} ${next}`;
    }
    // The fix leads, unless PowerShell (Logline) needs no change at all.
    const fixFirst = fix && !remedy.powershell;
    const answer = await vscode.window.showWarningMessage(
      message,
      ...(fix && fixFirst ? [fix] : []),
      ...(remedy.powershell ? [OPEN_POWERSHELL] : []),
      ...(fix && !fixFirst ? [fix] : []),
      RUN_COMMAND,
      LEARN_MORE,
      NEVER,
    );
    if (answer !== undefined && answer === fix) {
      record?.('accepted');
      await vscode.commands.executeCommand('logline.fixShellIntegration', found?.terminal);
    } else if (answer === OPEN_POWERSHELL) {
      record?.('accepted');
      await vscode.commands.executeCommand('logline.openReadablePowershell');
    } else if (answer === RUN_COMMAND) {
      record?.('accepted');
      await vscode.commands.executeCommand('logline.runCommand');
    } else if (answer === LEARN_MORE) {
      record?.('accepted');
      await vscode.env.openExternal(vscode.Uri.parse(SHELL_INTEGRATION_DOCS));
    } else if (answer === NEVER) {
      record?.('never');
      await global.update(INTEGRATION_NOTICE_KEY, true);
    } else record?.('dismissed');
    return true;
  }
}
