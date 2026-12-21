// Why a terminal's shell integration did not start, told apart from what the editor and the shell say about
// themselves, and what to do about each cause. Without shell integration VS Code does not pass on a terminal's
// output, and one sentence about every possible cause leaves the user to guess which fix is theirs.
import type { ShellFamily } from './shell-integration';

/** What stopped a terminal's shell integration, as far as Logline can tell. */
export const INTEGRATION_CAUSES = [
  'setting_off',
  'custom_args',
  'group_policy',
  'constrained_language',
  'execution_policy',
  'old_powershell',
  'no_support',
  'unknown',
] as const;
export type IntegrationCause = (typeof INTEGRATION_CAUSES)[number];

/** The fix Logline can make itself: turn the setting on, or load shell integration from the PowerShell profile. */
export type IntegrationFix = 'setting' | 'profile';

/** What PowerShell says about itself when started without a profile. */
export interface PowershellFacts {
  /** Major and minor version, such as `5.1` or `7.4`. */
  version?: string;
  languageMode?: string;
  /** The execution policy in effect, and those set by Group Policy for the machine and the user. */
  policy?: string;
  machinePolicy?: string;
  userPolicy?: string;
  /** The profile files PowerShell would run, existing or not; the last is the user's own for this host. */
  profiles: string[];
}

/** What is known about a terminal whose shell integration did not start. */
export interface IntegrationFacts {
  shell: ShellFamily;
  /** `terminal.integrated.shellIntegration.enabled` is false. */
  settingOff?: boolean;
  /** The arguments the shell was started with, when the editor says. */
  args?: readonly string[] | string;
  /** From the PowerShell probe; none when it could not run. */
  powershell?: PowershellFacts;
}

// VS Code adds its script only to PowerShell started with no arguments, or with only these: anything else, such as
// -NoProfile or -Command, is taken as a launch of the user's own, which it leaves alone.
const LOGIN_ARGS = ['-login', '-l'];
const IMPLIED_ARGS = ['-nol', '-nologo'];

/** Whether VS Code injects shell integration into PowerShell started with these arguments. */
export function injectableArgs(args: readonly string[] | string | undefined): boolean {
  if (args === undefined) return true;
  const list = (typeof args === 'string' ? [args] : [...args]).map((arg) => arg.toLowerCase());
  if (list.length === 0) return true;
  if (list.length === 1) return LOGIN_ARGS.includes(list[0]) || IMPLIED_ARGS.includes(list[0]);
  if (list.length === 2)
    return list.some((arg) => LOGIN_ARGS.includes(arg)) && list.some((arg) => IMPLIED_ARGS.includes(arg));
  return false;
}

/**
 * What PowerShell is asked, started with `-NoProfile -NonInteractive -Command`: plain `key=value` lines, which work
 * in Constrained Language mode too, and no script file, which an execution policy would stop.
 */
export const POWERSHELL_PROBE = [
  '"version=$($PSVersionTable.PSVersion.Major).$($PSVersionTable.PSVersion.Minor)"',
  '"mode=$($ExecutionContext.SessionState.LanguageMode)"',
  '"policy=$(Get-ExecutionPolicy)"',
  '"machine=$(Get-ExecutionPolicy -Scope MachinePolicy)"',
  '"user=$(Get-ExecutionPolicy -Scope UserPolicy)"',
  '"profile=$($PROFILE.AllUsersAllHosts)"',
  '"profile=$($PROFILE.AllUsersCurrentHost)"',
  '"profile=$($PROFILE.CurrentUserAllHosts)"',
  '"profile=$($PROFILE.CurrentUserCurrentHost)"',
].join('; ');

/** The probe's answer, or nothing when it said nothing Logline understands. */
export function parseProbe(output: string): PowershellFacts | undefined {
  const facts: PowershellFacts = { profiles: [] };
  let known = false;
  for (const line of output.split(/\r?\n/)) {
    const match = /^(version|mode|policy|machine|user|profile)=(.*)$/.exec(line.trim());
    if (!match) continue;
    const [, key, raw] = match;
    const value = raw.trim();
    if (!value) continue;
    known = true;
    if (key === 'version') facts.version = value;
    else if (key === 'mode') facts.languageMode = value;
    else if (key === 'policy') facts.policy = value;
    else if (key === 'machine') facts.machinePolicy = value;
    else if (key === 'user') facts.userPolicy = value;
    else facts.profiles.push(value);
  }
  return known ? facts : undefined;
}

/** Whether PowerShell started with these arguments runs the user's profile. */
export function runsProfile(args: readonly string[] | string | undefined): boolean {
  const list = typeof args === 'string' ? [args] : [...(args ?? [])];
  return !list.some((arg) => /^-(nop|noprofile|noprof|noprofi|noprofil)$/i.test(arg));
}

/**
 * The line that loads VS Code's shell integration from a PowerShell profile, as VS Code documents for a shell it
 * does not set up itself. The editor's CLI says where the script is, as its folder changes with each update, and the
 * script returns at once when it is loaded already.
 */
export function profileLine(cli: string): string {
  return `if ($env:TERM_PROGRAM -eq 'vscode') { try { . "$(${cli} --locate-shell-integration-path pwsh)" } catch {} }`;
}

/** The CLI an editor's name suggests, which knows where its shell integration script is. */
export function editorCli(appName: string): string {
  if (/insiders/i.test(appName)) return 'code-insiders';
  if (/cursor/i.test(appName)) return 'cursor';
  if (/windsurf/i.test(appName)) return 'windsurf';
  if (/kiro/i.test(appName)) return 'kiro';
  if (/vscodium/i.test(appName)) return 'codium';
  return 'code';
}

// Policies under which no unsigned script runs, VS Code's shell integration script included.
const BLOCKING = ['restricted', 'allsigned'];
const blocks = (policy: string | undefined) => BLOCKING.includes((policy ?? '').toLowerCase());

/** Whether PowerShell can run the user's profile: an execution policy that blocks scripts blocks it too. */
export function profileAllowed(facts: PowershellFacts | undefined, args?: readonly string[] | string): boolean {
  if (!runsProfile(args)) return false;
  // A terminal that sets a policy of its own, as many developer profiles do, runs it whatever the default is.
  const list = (typeof args === 'string' ? args.split(/\s+/) : [...(args ?? [])]).map((arg) => arg.toLowerCase());
  const at = list.findIndex((arg) => /^-(ex|exec|executionpolicy|ep)$/.test(arg));
  return !blocks(at >= 0 && list[at + 1] ? list[at + 1] : facts?.policy);
}

/** Whether a version such as `5.0` is older than 5.1, the oldest PowerShell VS Code's script supports. */
function older(version: string | undefined): boolean {
  const match = /^(\d+)\.(\d+)/.exec(version ?? '');
  if (!match) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major < 5 || (major === 5 && minor < 1);
}

/** The likeliest cause, the most certain first: a cause found stops the search. */
export function integrationCause(facts: IntegrationFacts): IntegrationCause {
  if (facts.settingOff) return 'setting_off';
  if (facts.shell === 'cmd') return 'no_support';
  if (facts.shell !== 'powershell') return 'unknown';
  const custom = !injectableArgs(facts.args);
  const ps = facts.powershell;
  if (!ps) return custom ? 'custom_args' : 'unknown';
  // What no terminal can get around comes first: under it, a fix for the arguments would not run either.
  if (older(ps.version)) return 'old_powershell';
  if (ps.languageMode && ps.languageMode.toLowerCase() !== 'fulllanguage') return 'constrained_language';
  if (blocks(ps.machinePolicy) || blocks(ps.userPolicy)) return 'group_policy';
  if (custom) return 'custom_args';
  if (blocks(ps.policy)) return 'execution_policy';
  return 'unknown';
}

/** What to offer for a cause, the lead first: a fix Logline makes, the readable PowerShell, or Run Command. */
export function integrationRemedy(
  cause: IntegrationCause | undefined,
  /** Whether PowerShell (Logline) can be opened here. */
  fixable: boolean,
  /** Whether the terminal's PowerShell runs the user's profile, which can then load shell integration. */
  profileRuns = true,
): { fix?: IntegrationFix; powershell: boolean } {
  if (cause === 'setting_off') return { fix: 'setting', powershell: false };
  if (cause === 'custom_args') return { ...(profileRuns ? { fix: 'profile' as const } : {}), powershell: fixable };
  // Neither Group Policy, Constrained Language mode, nor an old PowerShell lets a script run in any terminal.
  if (
    cause === 'group_policy' ||
    cause === 'constrained_language' ||
    cause === 'old_powershell' ||
    cause === 'no_support'
  )
    return { powershell: false };
  return { powershell: fixable };
}

/** The label of the button for a fix Logline makes. */
export function fixLabel(fix: IntegrationFix): string {
  return fix === 'setting' ? 'Turn On Shell Integration' : 'Add to PowerShell Profile…';
}

/** Why, in a sentence or two, for a cause found; none for a cause Logline could not tell. */
export function causeText(cause: IntegrationCause | undefined, version?: string): string | undefined {
  switch (cause) {
    case 'setting_off':
      return 'Shell integration is turned off in your settings (terminal.integrated.shellIntegration.enabled). Turn it on, then open a new terminal.';
    case 'custom_args':
      return 'Its terminal starts PowerShell with arguments of its own, and VS Code adds shell integration only to a PowerShell started plainly.';
    case 'group_policy':
      return "A Group Policy execution policy blocks scripts, VS Code's shell integration script among them, and no terminal can override it. Run your app with Run Command, which needs no shell integration.";
    case 'constrained_language':
      return "PowerShell runs in Constrained Language mode here, which your organization sets, and it stops VS Code's shell integration script. Run your app with Run Command, which needs no shell integration.";
    case 'execution_policy':
      return "PowerShell's execution policy blocks scripts, VS Code's shell integration script among them.";
    case 'old_powershell':
      return `VS Code's shell integration needs PowerShell 5.1 or later${version ? `, and this is PowerShell ${version}` : ''}. Install PowerShell 7, or run your app with Run Command.`;
    default:
      return undefined;
  }
}
