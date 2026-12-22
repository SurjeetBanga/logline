import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as vscode from 'vscode';
import { editorCli, integrationRemedy, profileAllowed, profileLine } from '../core/integration-cause';
import type { Diagnosis } from './integration-diagnosis';
import { counted, type Usage } from './usage';

const NEW_TERMINAL = 'New Terminal';
const ADD = 'Add to Profile';
const COPY = 'Copy Line';

export interface IntegrationFixOptions {
  /**
   * Why this terminal cannot be read, once found; with none given, or none found for it, the first terminal
   * Logline cannot read.
   */
  current: (terminal?: object) => Diagnosis | undefined;
  read?: (path: string) => string | undefined;
  /** Add text to the end of a file, in the file's own encoding. */
  append?: (path: string, text: string) => void;
  /** The editor's own CLI, such as `code` or `cursor`. */
  cli?: () => string;
}

/** The CLI of this editor: the name its product file gives it, else the one its name suggests. */
export function currentCli(appRoot = vscode.env.appRoot, appName = vscode.env.appName ?? ''): string {
  try {
    const { applicationName } = JSON.parse(readFileSync(join(appRoot, 'product.json'), 'utf8')) as {
      applicationName?: unknown;
    };
    // It goes into the user's profile as a command, so only a plain name is taken.
    if (typeof applicationName === 'string' && /^[\w-]+$/.test(applicationName)) return applicationName;
  } catch {
    /* an editor that keeps it elsewhere */
  }
  return editorCli(appName);
}

type Encoding = 'utf8' | 'utf16le' | 'utf16be';

/**
 * How a profile is saved: Windows PowerShell's `>`, `Out-File`, and `-Encoding Unicode` write UTF-16 with a byte
 * order mark, and anything else is read as UTF-8.
 */
function encodingOf(bytes: Uint8Array): Encoding {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf16be';
  return 'utf8';
}

function decode(bytes: Buffer, encoding: Encoding): string {
  if (encoding === 'utf8') return bytes.toString('utf8').replace(/^\uFEFF/, '');
  const body = Buffer.from(bytes.subarray(2, bytes.length - (bytes.length % 2)));
  return (encoding === 'utf16be' ? body.swap16() : body).toString('utf16le');
}

function encode(text: string, encoding: Encoding): Buffer {
  if (encoding === 'utf8') return Buffer.from(text, 'utf8');
  const bytes = Buffer.from(text, 'utf16le');
  return encoding === 'utf16be' ? bytes.swap16() : bytes;
}

/** A profile's text, read in the encoding it was saved in. */
export function readText(path: string): string | undefined {
  try {
    const bytes = readFileSync(path);
    return decode(bytes, encodingOf(bytes));
  } catch {
    return undefined;
  }
}

/** Add to the end of a profile in its own encoding, leaving what is there as it is; a new one is UTF-8. */
export function appendText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  let encoding: Encoding = 'utf8';
  try {
    encoding = encodingOf(readFileSync(path).subarray(0, 2));
  } catch {
    // No profile yet.
  }
  appendFileSync(path, encode(text, encoding));
}

/** Offer a new terminal, which is the one that picks up the fix. */
export async function offerTerminal(message: string): Promise<void> {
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
  append: (path: string, text: string) => void = appendText,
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
  const before = existing && !existing.endsWith('\n') ? '\n' : '';
  try {
    append(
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

/**
 * Fix what stops this terminal's shell integration, or the first unreadable one's, when Logline can; else run a
 * command through it.
 */
export async function fixShellIntegration(options: IntegrationFixOptions, terminal?: object): Promise<boolean> {
  const found = options.current(terminal);
  const remedy = found
    ? integrationRemedy(found.cause, false, profileAllowed(found.powershell, found.args))
    : undefined;
  if (remedy?.fix === 'setting') return turnOnShellIntegration();
  const profile = found?.powershell?.profiles.at(-1);
  if (remedy?.fix === 'profile' && profile)
    return loadFromProfile(profile, (options.cli ?? currentCli)(), options.read, options.append);
  await vscode.commands.executeCommand('logline.runCommand');
  return false;
}

/** The command behind the empty panel's and the notice's fix button; the notice passes the terminal it describes. */
export function registerIntegrationFix(options: IntegrationFixOptions, usage?: Usage): vscode.Disposable {
  return vscode.commands.registerCommand(
    'logline.fixShellIntegration',
    counted(usage, 'logline.fixShellIntegration', (terminal?: unknown) =>
      fixShellIntegration(options, typeof terminal === 'object' && terminal !== null ? terminal : undefined),
    ),
  );
}
