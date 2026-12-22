import { basename, posix, win32 } from 'node:path';

/** What a launcher says when the editor it runs under is gone, such as after it moved. */
const MOVED =
  'logline: Not sending to the Logs panel: the editor that installed this command moved. Run Logline: Set Up the Command-Line Pipe in it again. The output is still printed here.';

/** A value inside single quotes for a POSIX shell. */
const quoted = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * The launcher for POSIX shells, Git Bash among them. NODE_OPTIONS is meant for the project's own programs and could
 * load its code, or a debugger, into this one. Without its runtime it is still a pipe: `cat` passes the output on.
 */
export function posixLauncher(runtime: string, script: string): string {
  const path = (value: string) => quoted(/^[a-z]:\\/i.test(value) ? value.replace(/\\/g, '/') : value);
  return `#!/bin/sh
# Installed and kept up to date by Logline: Set Up the Command-Line Pipe.
runtime=${path(runtime)}
script=${path(script)}
if [ ! -x "$runtime" ] || [ ! -r "$script" ]; then
  echo ${quoted(MOVED)} >&2
  exec cat
fi
unset NODE_OPTIONS
ELECTRON_RUN_AS_NODE=1
export ELECTRON_RUN_AS_NODE
exec "$runtime" "$script" "$@"
`;
}

/** A path in a batch file, by the variables that hold the user's folders: cmd reads the file in its own code page. */
function batchPath(path: string, env: NodeJS.ProcessEnv): string {
  for (const name of ['LOCALAPPDATA', 'USERPROFILE']) {
    const folder = env[name];
    if (folder && path.toLowerCase().startsWith(`${folder.toLowerCase()}\\`))
      return `%${name}%${path.slice(folder.length).replace(/%/g, '%%')}`;
  }
  return path.replace(/%/g, '%%');
}

/**
 * The launcher for Command Prompt and PowerShell. cmd reads a batch file as it runs it, so the line that starts the
 * program also ends the file: nothing is read after it, should the file have been replaced in the meantime.
 */
export function cmdLauncher(runtime: string, script: string, env: NodeJS.ProcessEnv = process.env): string {
  return [
    '@echo off',
    'rem Installed and kept up to date by Logline: Set Up the Command-Line Pipe.',
    'setlocal DisableDelayedExpansion',
    `set "LOGLINE_RUNTIME=${batchPath(runtime, env)}"`,
    `set "LOGLINE_SCRIPT=${batchPath(script, env)}"`,
    'set "NODE_OPTIONS="',
    'set "ELECTRON_RUN_AS_NODE=1"',
    'if not exist "%LOGLINE_RUNTIME%" goto moved',
    'if not exist "%LOGLINE_SCRIPT%" goto moved',
    '"%LOGLINE_RUNTIME%" "%LOGLINE_SCRIPT%" %* & exit /b',
    ':moved',
    `>&2 echo ${MOVED}`,
    '"%SystemRoot%\\System32\\findstr.exe" "^" & exit /b',
    '',
  ].join('\r\n');
}

/** How a shell finds the command: the line to add, and the file it reads at start, when Logline knows it. */
export interface PathSetup {
  line: string;
  /** Undefined for a shell without one, or whose file is not known. */
  profile?: string;
  /** What else to say when there is no file to add the line to. */
  note?: string;
}

/** Whether a profile already names the folder of launchers. */
export function mentionsPipe(profile: string | undefined): boolean {
  return /\.logline[\\/]+bin/.test(profile ?? '');
}

export interface ShellFacts {
  shell: string | undefined;
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  exists(path: string): boolean;
  /** The user's PowerShell profile, asked of PowerShell, when it would run. */
  powershellProfile?: string;
}

/**
 * The line that puts the launchers' folder at the end of a shell's PATH, so nothing there is hidden by it. It names
 * the home folder by its variable, so no path of the user's has to be quoted.
 */
export function pathSetup({ shell, platform, home, env, exists, powershellProfile }: ShellFacts): PathSetup {
  const windows = platform === 'win32';
  const name = (windows ? win32.basename(shell ?? 'powershell.exe') : basename(shell ?? 'sh'))
    .toLowerCase()
    .replace(/\.exe$/, '');
  const join = windows ? win32.join : posix.join;
  const line = 'export PATH="$PATH:$HOME/.logline/bin"';
  switch (name) {
    case 'pwsh':
    case 'powershell':
      return {
        line: windows ? '$env:Path += ";$HOME\\.logline\\bin"' : '$env:PATH += ":$HOME/.logline/bin"',
        ...(powershellProfile
          ? { profile: powershellProfile }
          : { note: 'Add it to your PowerShell profile ($PROFILE) to keep it for new terminals.' }),
      };
    case 'cmd':
      return {
        line: 'set "PATH=%PATH%;%USERPROFILE%\\.logline\\bin"',
        note: 'It lasts for one Command Prompt. To keep it, add %USERPROFILE%\\.logline\\bin to Path in the environment variables of your Windows account.',
      };
    case 'zsh':
      // An editor started from its own terminal inherits ZDOTDIR as VS Code sets it for shell integration.
      return { line, profile: join(env.USER_ZDOTDIR || env.ZDOTDIR || home, '.zshrc') };
    case 'bash': {
      // Terminals on macOS start login shells, which read the first of these there is and not .bashrc.
      const files = platform === 'darwin' ? ['.bash_profile', '.bash_login', '.profile'] : ['.bashrc'];
      return { line, profile: join(home, files.find((file) => exists(join(home, file))) ?? files[0]) };
    }
    case 'fish':
      return {
        line: 'set -gx PATH $PATH $HOME/.logline/bin',
        profile: join(env.XDG_CONFIG_HOME || join(home, '.config'), 'fish', 'config.fish'),
      };
    case 'sh':
    case 'dash':
    case 'ksh':
      return { line, profile: join(home, '.profile') };
    default:
      return { line, note: `Add it, in the form ${name} uses, to the file ${name} reads when it starts.` };
  }
}
