// What the Logs panel says while capture is on but a terminal cannot be read because its shell integration did not
// start: without it, VS Code does not pass on a command's output, and an empty panel would only say to run the app.

/** The shell family of a terminal: Command Prompt has no shell integration, and PowerShell's often does not start. */
export type ShellFamily = 'posix' | 'powershell' | 'cmd';

/** VS Code's page on shell integration: what it is, and how to get it working. */
export const SHELL_INTEGRATION_DOCS = 'https://code.visualstudio.com/docs/terminal/shell-integration';

/** The terminal profile Logline contributes: PowerShell that brings up shell integration itself. */
export const READABLE_POWERSHELL_TITLE = 'PowerShell (Logline)';

/** VS Code's PowerShell shell integration script, under the editor's app root. */
export function powershellScriptPath(appRoot: string, join: (...parts: string[]) => string): string {
  return join(appRoot, 'out', 'vs', 'workbench', 'contrib', 'terminal', 'common', 'scripts', 'shellIntegration.ps1');
}

/**
 * The arguments that start PowerShell with VS Code's shell integration loaded by Logline. VS Code loads the same
 * script, but an execution policy that blocks scripts stops it without a word; `-ExecutionPolicy Bypass` applies to
 * this one process, so no policy is changed. A policy set by Group Policy still wins.
 */
export function readablePowershellArgs(scriptPath: string): string[] {
  return [
    '-NoExit',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    `try { . '${scriptPath.replace(/'/g, "''")}' } catch {}`,
  ];
}

/**
 * The PowerShell to start: the one whose terminal could not be read, else PowerShell 7 when it is on the path,
 * else Windows PowerShell, which every Windows has.
 */
export function pickPowershell(
  remembered: string | undefined,
  onPath: (name: string) => boolean,
  platform: NodeJS.Platform,
): string {
  if (remembered && /(^|[\\/])(pwsh|powershell)(\.exe)?$/i.test(remembered)) return remembered;
  const pwsh = platform === 'win32' ? 'pwsh.exe' : 'pwsh';
  return onPath(pwsh) || platform !== 'win32' ? pwsh : 'powershell.exe';
}

/** A line saying which terminals cannot be read, and a sentence on why and what to do instead. */
export function unreadableTerminalText(
  count: number,
  shell: ShellFamily,
  fixable = false,
): { title: string; detail: string } {
  const which =
    count > 1
      ? `${count} of your terminals`
      : shell === 'cmd'
        ? 'Command Prompt'
        : shell === 'powershell'
          ? 'your PowerShell terminal'
          : 'your terminal';
  const title = `Capture is on, but Logline can't read ${which}.`;
  if (shell === 'cmd')
    return {
      title,
      detail:
        "Command Prompt has no shell integration, so VS Code doesn't pass on its output. Run your app in PowerShell or Git Bash, or with Run Command.",
    };
  const cause =
    shell === 'powershell'
      ? "An execution policy that blocks scripts, or a custom prompt that replaces VS Code's, usually causes this."
      : 'A custom prompt or shell configuration can stop it from starting.';
  const remedy =
    shell === 'powershell' && fixable
      ? `Open ${READABLE_POWERSHELL_TITLE}, which loads shell integration for its own terminal and changes no setting, or run your app with Run Command.`
      : 'Run your app with Run Command to capture it anyway.';
  return {
    title,
    detail: `${count > 1 ? 'Their' : 'Its'} shell integration didn't start, so VS Code doesn't pass on ${count > 1 ? 'their' : 'its'} output. ${cause} ${remedy}`,
  };
}
