import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import * as vscode from 'vscode';
import {
  pickPowershell,
  powershellScriptPath,
  READABLE_POWERSHELL_TITLE,
  readablePowershellArgs,
} from '../core/shell-integration';
import type { NudgeStep } from '../core/usage-events';
import { counted, type Usage } from './usage';

/** The id of the terminal profile in package.json. */
export const READABLE_POWERSHELL_PROFILE = 'logline.powershell';
/** The PowerShell whose terminal could not be read, so the profile starts the same one. */
const REMEMBERED_KEY = 'logline.readablePowershell.shell';
/** Set once the offer to use the profile for new terminals was answered. */
export const DEFAULT_OFFER_KEY = 'logline.readablePowershell.defaultOffered';
/** How long a terminal Logline opened gets to bring up shell integration before the offer is dropped. */
export const READY_WAIT_MS = 15_000;

const USE_FOR_NEW = 'Use for New Terminals';
const NO_THANKS = 'No Thanks';

export interface ReadablePowershellOptions {
  global: Pick<vscode.Memento, 'get' | 'update'>;
  platform?: NodeJS.Platform;
  exists?: (path: string) => boolean;
  env?: NodeJS.ProcessEnv;
  /** How the offer to use the profile for new terminals was answered. */
  record?: (step: NudgeStep) => void;
}

/**
 * PowerShell that Logline can read: it loads VS Code's own shell integration script under an execution policy
 * for that process only. A policy that blocks scripts is the usual reason a PowerShell terminal cannot be read,
 * and VS Code says nothing when it stops the script. Offered as a terminal profile, from the empty Logs panel, and
 * from the notice about a terminal Logline cannot read.
 */
export class ReadablePowershell {
  private readonly platform: NodeJS.Platform;
  private readonly exists: (path: string) => boolean;
  private readonly env: NodeJS.ProcessEnv;

  constructor(private readonly options: ReadablePowershellOptions) {
    this.platform = options.platform ?? process.platform;
    this.exists = options.exists ?? existsSync;
    this.env = options.env ?? process.env;
  }

  /** VS Code's script, when this editor ships it where VS Code does. */
  private scriptPath(): string | undefined {
    const appRoot = vscode.env.appRoot;
    if (!appRoot) return undefined;
    const path = powershellScriptPath(appRoot, join);
    return this.exists(path) ? path : undefined;
  }

  /** Whether the profile can start: only Windows has PowerShell everywhere, and the editor must ship the script. */
  available(): boolean {
    return this.platform === 'win32' && this.scriptPath() !== undefined;
  }

  /** A PowerShell terminal could not be read: start the same PowerShell. */
  remember(shell: string | undefined): void {
    if (!shell || !/(pwsh|powershell)(\.exe)?$/i.test(shell)) return;
    if (this.options.global.get<string>(REMEMBERED_KEY) === shell) return;
    void Promise.resolve(this.options.global.update(REMEMBERED_KEY, shell)).catch(() => undefined);
  }

  /** What the terminal starts with, or nothing when the profile cannot start here. */
  terminalOptions(): vscode.TerminalOptions | undefined {
    const script = this.available() ? this.scriptPath() : undefined;
    if (!script) return undefined;
    const onPath = (name: string) =>
      (this.env.PATH ?? this.env.Path ?? '')
        .split(delimiter)
        .some((dir) => dir.length > 0 && this.exists(join(dir, name)));
    return {
      name: 'PowerShell',
      shellPath: pickPowershell(this.options.global.get<string>(REMEMBERED_KEY), onPath, this.platform),
      shellArgs: readablePowershellArgs(script),
      iconPath: new vscode.ThemeIcon('terminal-powershell'),
    };
  }

  /** The profile in the terminal's profile list. */
  register(): vscode.Disposable {
    return vscode.window.registerTerminalProfileProvider(READABLE_POWERSHELL_PROFILE, {
      provideTerminalProfile: () => {
        const options = this.terminalOptions();
        if (!options)
          throw new Error(
            `${READABLE_POWERSHELL_TITLE} needs Windows and an editor that ships VS Code's shell integration script.`,
          );
        return new vscode.TerminalProfile(options);
      },
    });
  }

  /** Open a terminal with the profile, and once it can be read, offer it for new terminals. */
  async open(): Promise<boolean> {
    const options = this.terminalOptions();
    if (!options) {
      void vscode.window.showWarningMessage(
        `${READABLE_POWERSHELL_TITLE} needs Windows and an editor that ships VS Code's shell integration script. Run your app with Logline: Run Command instead.`,
      );
      return false;
    }
    const terminal = vscode.window.createTerminal(options);
    terminal.show();
    if (await this.ready(terminal)) await this.offerDefault();
    return true;
  }

  /** Whether the terminal brought up shell integration, the sign that Logline can read it. */
  private ready(terminal: vscode.Terminal): Promise<boolean> {
    if (terminal.shellIntegration) return Promise.resolve(true);
    const changed = vscode.window.onDidChangeTerminalShellIntegration;
    if (!changed) return Promise.resolve(false);
    return new Promise((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer);
        listener.dispose();
        resolve(ok);
      };
      const listener = changed((event) => event.terminal === terminal && done(true));
      const timer = setTimeout(() => done(false), READY_WAIT_MS);
      timer.unref?.();
    });
  }

  /** Offer, once, to start new terminals with the profile, unless they already do. */
  private async offerDefault(): Promise<void> {
    const { global, record } = this.options;
    if (this.platform !== 'win32' || global.get<boolean>(DEFAULT_OFFER_KEY, false)) return;
    const settings = vscode.workspace.getConfiguration('terminal.integrated');
    if (settings.get<string>('defaultProfile.windows') === READABLE_POWERSHELL_TITLE) return;
    await global.update(DEFAULT_OFFER_KEY, true);
    record?.('shown');
    const answer = await vscode.window.showInformationMessage(
      `Logline can read this terminal. Use ${READABLE_POWERSHELL_TITLE} for new terminals too? It sets your default terminal profile, which you can change back in Settings.`,
      USE_FOR_NEW,
      NO_THANKS,
    );
    if (answer !== USE_FOR_NEW) {
      record?.(answer === NO_THANKS ? 'never' : 'dismissed');
      return;
    }
    record?.('accepted');
    await settings.update('defaultProfile.windows', READABLE_POWERSHELL_TITLE, vscode.ConfigurationTarget.Global);
  }
}

/** The profile, and the command that opens a terminal with it. */
export function registerReadablePowershell(powershell: ReadablePowershell, usage?: Usage): vscode.Disposable[] {
  return [
    powershell.register(),
    vscode.commands.registerCommand(
      'logline.openReadablePowershell',
      counted(usage, 'logline.openReadablePowershell', () => powershell.open()),
    ),
  ];
}
