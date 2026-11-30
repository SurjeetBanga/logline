// What the Logs panel says while capture is on but a terminal cannot be read because its shell integration did not
// start: without it, VS Code does not pass on a command's output, and an empty panel would only say to run the app.

/** The shell family of a terminal: Command Prompt has no shell integration, and PowerShell's often does not start. */
export type ShellFamily = 'posix' | 'powershell' | 'cmd';

/** VS Code's page on shell integration: what it is, and how to get it working. */
export const SHELL_INTEGRATION_DOCS = 'https://code.visualstudio.com/docs/terminal/shell-integration';

/** A line saying which terminals cannot be read, and a sentence on why and what to do instead. */
export function unreadableTerminalText(count: number, shell: ShellFamily): { title: string; detail: string } {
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
  return {
    title,
    detail: `${count > 1 ? 'Their' : 'Its'} shell integration didn't start, so VS Code doesn't pass on ${count > 1 ? 'their' : 'its'} output. ${cause} Run your app with Run Command to capture it anyway.`,
  };
}
