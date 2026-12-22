import { execFile } from 'node:child_process';
import * as vscode from 'vscode';
import {
  type IntegrationCause,
  integrationCause,
  parseProbe,
  POWERSHELL_PROBE,
  type PowershellFacts,
} from '../core/integration-cause';
import type { ShellFamily } from '../core/shell-integration';
import { shellKind } from './agent/agent-setup';

/** How long PowerShell gets to answer the probe; a slow profile is not loaded, so this is ample. */
export const PROBE_TIMEOUT_MS = 8000;

/** The parts of a terminal the diagnosis reads. */
export interface DiagnosedTerminal {
  state?: { shell?: string };
  creationOptions?: { shellPath?: string; shellArgs?: readonly string[] | string };
}

/** A terminal's cause, and what it was found from. */
export interface Diagnosis {
  cause: IntegrationCause;
  shell: ShellFamily;
  /** The PowerShell that was asked, when one was. */
  shellPath?: string;
  /** The arguments its terminal started it with. */
  args?: readonly string[] | string;
  powershell?: PowershellFacts;
}

export interface DiagnosisOptions {
  platform?: NodeJS.Platform;
  /** Start a program and resolve what it wrote, or reject. */
  run?: (file: string, args: string[], timeoutMs: number) => Promise<string>;
  /** Whether shell integration is turned off in settings. */
  settingOff?: () => boolean;
  /** The shell new terminals start, for a terminal that does not say. */
  defaultShell?: () => string | undefined;
}

function runProgram(file: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 }, (error, stdout) =>
      error && !stdout ? reject(error) : resolve(String(stdout)),
    );
  });
}

/**
 * Tells why a terminal could not be read. PowerShell is asked about its version, language mode, execution policies,
 * and profile paths, without its profile so that nothing of the user's runs. Each PowerShell is asked once a window.
 */
export class IntegrationDiagnosis {
  private readonly platform: NodeJS.Platform;
  private readonly run: NonNullable<DiagnosisOptions['run']>;
  private readonly probes = new Map<string, Promise<PowershellFacts | undefined>>();
  private readonly found = new WeakMap<object, Diagnosis>();
  // Each cause is counted once a session for each kind of shell.
  private readonly counted = new Set<string>();

  constructor(private readonly options: DiagnosisOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.run = options.run ?? runProgram;
  }

  /** Whether a cause is new this session for its kind of shell, and so worth counting. */
  firstOf(found: Diagnosis, variant: string | undefined): boolean {
    const key = `${found.shell}:${variant ?? ''}:${found.cause}`;
    if (this.counted.has(key)) return false;
    this.counted.add(key);
    return true;
  }

  /** The cause found for a terminal, once it is. */
  of(terminal: object): Diagnosis | undefined {
    return this.found.get(terminal);
  }

  /** Find, once, why a terminal's shell integration did not start. */
  async diagnose(terminal: DiagnosedTerminal): Promise<Diagnosis> {
    const known = this.found.get(terminal);
    if (known) return known;
    const shellPath = terminalShell(terminal, this.options.defaultShell?.());
    const shell = shellKind(shellPath, this.platform) as ShellFamily;
    const settingOff = this.options.settingOff?.() ?? settingIsOff();
    const powershell =
      shell === 'powershell' && this.platform === 'win32' && !settingOff ? await this.probe(shellPath) : undefined;
    const diagnosis: Diagnosis = {
      cause: integrationCause({
        shell,
        settingOff,
        args: terminal.creationOptions?.shellArgs,
        powershell,
      }),
      shell,
      ...(shellPath ? { shellPath } : {}),
      ...(terminal.creationOptions?.shellArgs !== undefined ? { args: terminal.creationOptions.shellArgs } : {}),
      ...(powershell ? { powershell } : {}),
    };
    this.found.set(terminal, diagnosis);
    return diagnosis;
  }

  /** What a PowerShell says about itself, or nothing when it does not answer. */
  probe(shellPath: string | undefined): Promise<PowershellFacts | undefined> {
    const program = shellPath || 'powershell.exe';
    let probe = this.probes.get(program.toLowerCase());
    if (!probe) {
      probe = this.run(program, ['-NoProfile', '-NonInteractive', '-Command', POWERSHELL_PROBE], PROBE_TIMEOUT_MS)
        .then(parseProbe)
        .catch(() => undefined);
      this.probes.set(program.toLowerCase(), probe);
    }
    return probe;
  }
}

/** Whether `terminal.integrated.shellIntegration.enabled` is false. */
export function settingIsOff(): boolean {
  return (
    vscode.workspace.getConfiguration?.('terminal.integrated')?.get?.<boolean>('shellIntegration.enabled') === false
  );
}

const POWERSHELL = /(^|[\\/])(pwsh|powershell)(\.exe)?$/i;

/**
 * The program a terminal runs: the shell VS Code detected in it, except that VS Code names Windows PowerShell and
 * PowerShell 7 alike `pwsh`, so for PowerShell the executable the terminal started, else the default shell, says which.
 */
export function terminalShell(terminal: DiagnosedTerminal, defaultShell: string | undefined): string | undefined {
  const kind = terminal.state?.shell;
  const named = terminal.creationOptions?.shellPath;
  if (kind && !POWERSHELL.test(kind)) return kind;
  if (named && (!kind || POWERSHELL.test(named))) return named;
  if (kind && defaultShell && POWERSHELL.test(defaultShell)) return defaultShell;
  return kind ?? named ?? defaultShell;
}
