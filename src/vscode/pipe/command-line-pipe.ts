import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { PipeCapture } from '../../capture/pipe-capture';
import { profileAllowed } from '../../core/integration-cause';
import { pipeBinDirectory, pipeScriptPath, pipesDirectory, pipesToLogline } from '../../protocol/pipe';
import { enclosingWindow } from '../../protocol/windows';
import type { TerminalCapture } from '../terminal-capture';
import { IntegrationDiagnosis } from '../integration-diagnosis';
import { appendText, offerTerminal, readText } from '../integration-fix';
import { counted, type Usage } from '../usage';
import { installFile } from '../window-discovery';
import { cmdLauncher, mentionsPipe, pathSetup, posixLauncher, type PathSetup } from './launchers';
import { PipeListener } from './pipe-listener';

const ADD = 'Add to Profile';
const COPY = 'Copy Line';
const COPY_EXAMPLE = 'Copy Example';
export const PIPE_EXAMPLE = 'npm run dev 2>&1 | logline --name api';

export interface CommandLinePipeOptions {
  capture: Pick<PipeCapture, 'open'>;
  /** The program in the extension's folder. */
  source: string;
  home?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** The editor's runtime, which runs the program so that Node.js need not be installed. */
  runtime?: string;
  /** Asks a PowerShell where its profile is. */
  diagnosis?: Pick<IntegrationDiagnosis, 'probe'>;
  failed?(): void;
}

/**
 * The `logline` command. Nothing is installed, and no window listens, until **Set Up the Command-Line Pipe** is run;
 * its launchers being there is what turns the pipe on, and deleting them turns it off.
 */
export class CommandLinePipe {
  readonly listener: PipeListener;
  private readonly home: string;
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly launcher: string;

  constructor(private readonly options: CommandLinePipeOptions) {
    this.home = options.home ?? homedir();
    this.platform = options.platform ?? process.platform;
    this.env = options.env ?? process.env;
    this.launcher = join(pipeBinDirectory(this.home), 'logline');
    this.listener = new PipeListener({
      capture: options.capture,
      folders: () => (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
      name: () => vscode.workspace.name ?? 'VS Code',
      directory: pipesDirectory(this.home),
    });
  }

  /**
   * Whether a terminal's command sends its output here itself. Only when that is certain: read twice is better than
   * not at all, as when the command names another window's folder or runs outside this one's.
   */
  takes(commandLine: string, cwd: string | undefined): boolean {
    if (!this.listener.listening || !cwd || !pipesToLogline(commandLine) || commandLine.includes('--folder'))
      return false;
    const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
    return enclosingWindow([{ folders }], cwd, this.platform) !== undefined;
  }

  /** Listen while the command is installed, keeping it up to date with this version and this editor. */
  async sync(): Promise<void> {
    try {
      if (!existsSync(this.launcher)) return await this.listener.stop();
      if (this.listener.listening) return;
      this.install();
      await this.listener.start();
    } catch (error) {
      this.options.failed?.();
      console.warn(`Logline could not start the command-line pipe: ${(error as Error).message}`);
    }
  }

  private install(): void {
    const runtime = this.options.runtime ?? process.execPath;
    const script = pipeScriptPath(this.home);
    installFile(script, readFileSync(this.options.source, 'utf8'));
    if (this.platform === 'win32') installFile(`${this.launcher}.cmd`, cmdLauncher(runtime, script, this.env));
    // Last, as the other windows start listening once it is there.
    installFile(this.launcher, posixLauncher(runtime, script), 0o755);
  }

  /** Install the command, then offer the line that puts it on PATH; a profile changes only once that is confirmed. */
  async setUp(): Promise<void> {
    try {
      this.install();
      await this.listener.start();
    } catch (error) {
      this.options.failed?.();
      void vscode.window.showErrorMessage(`Logline could not install the logline command: ${(error as Error).message}`);
      return;
    }
    const setup = await this.pathSetup();
    const existing = setup.profile && readText(setup.profile);
    if (mentionsPipe(this.env.PATH ?? this.env.Path) || mentionsPipe(existing)) {
      const choice = await vscode.window.showInformationMessage(
        `The logline command is ready. In a new terminal, in a folder this window has open: ${PIPE_EXAMPLE}`,
        COPY_EXAMPLE,
      );
      if (choice === COPY_EXAMPLE) await vscode.env.clipboard.writeText(PIPE_EXAMPLE);
      return;
    }
    const { line, profile, note } = setup;
    const change = profile
      ? `This adds a line to the end of ${profile}, so new terminals find it:\n\n${line}\n\nNothing else in the file changes.`
      : `This line lets a terminal find it:\n\n${line}\n\n${note}`;
    const choice = await vscode.window.showInformationMessage(
      'Add the logline command to your PATH?',
      {
        modal: true,
        detail: `The command is installed in ${pipeBinDirectory(this.home)}. ${change}\n\nThen pipe any command into it, in a folder this window has open:\n\n${PIPE_EXAMPLE}`,
      },
      ...(profile ? [ADD, COPY] : [COPY]),
    );
    if (choice === COPY) {
      await vscode.env.clipboard.writeText(line);
      void vscode.window.showInformationMessage(
        profile ? `Copied. Add it to the end of ${profile}, then open a new terminal.` : `Copied. ${note}`,
      );
    } else if (choice === ADD && profile) await this.addToProfile(profile, line, existing);
  }

  private async addToProfile(profile: string, line: string, existing: string | undefined): Promise<void> {
    try {
      appendText(
        profile,
        `${existing && !existing.endsWith('\n') ? '\n' : ''}\n# Added by Logline: the logline command, which sends output to the Logs panel.\n${line}\n`,
      );
    } catch (error) {
      await vscode.env.clipboard.writeText(line);
      void vscode.window.showWarningMessage(
        `Logline could not change ${profile}: ${(error as Error).message}. The line was copied; add it to the end of the file yourself.`,
      );
      return;
    }
    await offerTerminal(`Added to ${profile}. Open a new terminal and run: ${PIPE_EXAMPLE}`);
  }

  private async pathSetup(): Promise<PathSetup> {
    const shell = vscode.env.shell || undefined;
    const powershell = /(^|[\\/])(pwsh|powershell)(\.exe)?$/i.test(shell ?? (this.platform === 'win32' ? 'pwsh' : ''));
    const facts = powershell
      ? await (this.options.diagnosis ?? new IntegrationDiagnosis({ platform: this.platform })).probe(shell)
      : undefined;
    return pathSetup({
      shell,
      platform: this.platform,
      home: this.home,
      env: this.env,
      exists: existsSync,
      // A profile an execution policy blocks would only print an error in each new terminal.
      ...(facts && profileAllowed(facts) ? { powershellProfile: facts.profiles.at(-1) } : {}),
    });
  }
}

/** The pipe of this window, and the command that sets it up. */
export function registerCommandLinePipe(
  capture: PipeCapture,
  source: string,
  usage?: Usage,
  terminals?: Pick<TerminalCapture, 'elsewhere'>,
): vscode.Disposable[] {
  const pipe = new CommandLinePipe({
    capture,
    source,
    failed: () => usage?.record('error', { area: 'capture', code: 'start_failed' }),
  });
  if (terminals) terminals.elsewhere = (commandLine, cwd) => pipe.takes(commandLine, cwd);
  void pipe.sync();
  return [
    { dispose: () => void pipe.listener.stop() },
    vscode.commands.registerCommand(
      'logline.setUpPipe',
      counted(usage, 'logline.setUpPipe', () => pipe.setUp()),
    ),
    vscode.workspace.onDidChangeWorkspaceFolders?.(() => pipe.listener.publish()) ?? { dispose() {} },
    // Set up, or removed, in another window: this one follows once it is used.
    vscode.window.onDidChangeWindowState?.((state) => void (state.focused && pipe.sync())) ?? { dispose() {} },
  ];
}
