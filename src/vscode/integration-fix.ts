import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import * as vscode from 'vscode';
import { editorCli, integrationRemedy, profileLine, runsProfile } from '../core/integration-cause';
import type { Diagnosis } from './integration-diagnosis';
import { counted, type Usage } from './usage';

const NEW_TERMINAL = 'New Terminal';
const ADD = 'Add to Profile';
const COPY = 'Copy Line';

export interface IntegrationFixOptions {
  /** Why the first terminal Logline cannot read cannot be read, once found. */
  current: () => Diagnosis | undefined;
  read?: (path: string) => string | undefined;
  write?: (path: string, text: string) => void;
  appName?: () => string;
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

function writeText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** Offer a new terminal, which is the one that picks up the fix. */
async function offerTerminal(message: string): Promise<void> {
  if ((await vscode.window.showInformationMessage(message, NEW_TERMINAL)) === NEW_TERMINAL)
    await vscode.commands.executeCommand('workbench.action.terminal.new');
}

/** Take out every `false` for shell integration, user and workspace, so it is on as it is by default. */
export async function turnOnShellIntegration(): Promise<boolean> {
  const config = vscode.workspace.getConfiguration('terminal.integrated');
  const set = config.inspect<boolean>('shellIntegration.enabled');
  if (set?.workspaceValue === false)
    await config.update('shellIntegration.enabled', undefined, vscode.ConfigurationTarget.Workspace);
  if (set?.globalValue === false)
    await config.update('shellIntegration.enabled', undefined, vscode.ConfigurationTarget.Global);
  if (vscode.workspace.getConfiguration('terminal.integrated').get<boolean>('shellIntegration.enabled') === false) {
    void vscode.window.showWarningMessage(
      'Shell integration is still turned off, by a setting for a folder or by policy. Look for terminal.integrated.shellIntegration.enabled in Settings.',
    );
    return false;
  }
  await offerTerminal('Shell integration is on. Open a new terminal, and Logline can read it.');
  return true;
}

/**
 * Add the line that loads VS Code's shell integration to the end of a PowerShell profile, as VS Code documents for
 * a terminal it does not set up itself, once asked and only if it is not there already.
 */
export async function loadFromProfile(
  profile: string,
  cli: string,
  read: (path: string) => string | undefined = readText,
  write: (path: string, text: string) => void = writeText,
): Promise<boolean> {
  const line = profileLine(cli);
  const existing = read(profile);
  if (existing?.includes('--locate-shell-integration-path')) {
    void vscode.window.showInformationMessage(
      `Your PowerShell profile already loads shell integration (${profile}). Open a new terminal from the same profile, or run your app with Run Command.`,
    );
    return false;
  }
  const choice = await vscode.window.showInformationMessage(
    'Load shell integration from your PowerShell profile?',
    {
      modal: true,
      detail: `This adds a line to the end of ${profile}:\n\n${line}\n\nIt loads VS Code's shell integration in terminals that start PowerShell with arguments of their own, which VS Code leaves alone. Nothing else in the profile changes.`,
    },
    ADD,
    COPY,
  );
  if (choice === COPY) {
    await vscode.env.clipboard.writeText(line);
    void vscode.window.showInformationMessage(`Copied. Add it to the end of ${profile}, then open a new terminal.`);
    return false;
  }
  if (choice !== ADD) return false;
  const before = existing && !existing.endsWith('\n') ? `${existing}\n` : (existing ?? '');
  try {
    write(
      profile,
      `${before}\n# Added by Logline: VS Code's shell integration, for terminals VS Code does not set up itself.\n${line}\n`,
    );
  } catch (error) {
    await vscode.env.clipboard.writeText(line);
    void vscode.window.showWarningMessage(
      `Logline could not change ${profile}: ${(error as Error).message}. The line was copied; add it to the end of the profile yourself.`,
    );
    return false;
  }
  await offerTerminal(`Added to ${profile}. Open a new terminal from the same profile, and Logline can read it.`);
  return true;
}

/** Fix what stops the first unreadable terminal's shell integration, when Logline can; else run a command through it. */
export async function fixShellIntegration(options: IntegrationFixOptions): Promise<boolean> {
  const found = options.current();
  const remedy = found ? integrationRemedy(found.cause, false, runsProfile(found.args)) : undefined;
  if (remedy?.fix === 'setting') return turnOnShellIntegration();
  const profile = found?.powershell?.profiles.at(-1);
  if (remedy?.fix === 'profile' && profile)
    return loadFromProfile(
      profile,
      editorCli(options.appName?.() ?? vscode.env.appName ?? ''),
      options.read,
      options.write,
    );
  await vscode.commands.executeCommand('logline.runCommand');
  return false;
}

/** The command behind the empty panel's and the notice's fix button. */
export function registerIntegrationFix(options: IntegrationFixOptions, usage?: Usage): vscode.Disposable {
  return vscode.commands.registerCommand(
    'logline.fixShellIntegration',
    counted(usage, 'logline.fixShellIntegration', () => fixShellIntegration(options)),
  );
}
