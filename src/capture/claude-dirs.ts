import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { listFolder } from './jsonl-tail';

/** Where Claude Code is told to keep its files: `CLAUDE_CONFIG_DIR`, from wherever it is set. */
export interface ClaudeDirSettings {
  /** This window's environment. */
  env?: NodeJS.ProcessEnv;
  /** The Claude Code extension's `claudeCode.environmentVariables`, which the CLI it starts runs with. */
  extensionEnv?: unknown;
  /** `logline.claudeConfigDirs`: folders named outright. */
  named?: unknown;
}

/** The Claude Code folders named in the environment or the settings, in that order, before any are looked for. */
export function namedClaudeDirs({ env = process.env, extensionEnv, named }: ClaudeDirSettings): string[] {
  const dirs = Array.isArray(named) ? named.filter((dir): dir is string => typeof dir === 'string') : [];
  if (env.CLAUDE_CONFIG_DIR) dirs.push(env.CLAUDE_CONFIG_DIR);
  if (Array.isArray(extensionEnv))
    for (const variable of extensionEnv)
      if (variable?.name === 'CLAUDE_CONFIG_DIR' && typeof variable.value === 'string') dirs.push(variable.value);
  return dirs.map((dir) => dir.trim()).filter(Boolean);
}

/** A copy kept aside, such as `~/.claude.bak` or `~/.claude-backup-2`, not an account: its sessions are old ones. */
const BACKUP = /[-_.](bak|backups?|old|orig|copy|tmp|temp|save|saved)([-_.]?\d+)?$/i;

/**
 * Every folder Claude Code keeps sessions in on this machine: those named, `~/.claude`, and any
 * `~/.claude-<name>` (or `.claude_<name>`, `.claude.<name>`) beside it, as kept for each account when
 * `CLAUDE_CONFIG_DIR` is set per account, other than a backup copy (which is still read when named). Only folders with a `projects` folder are listed, each once even
 * when reached through a link.
 */
export async function claudeConfigDirs(named: readonly string[] = [], home = homedir()): Promise<string[]> {
  const candidates = [...named.map((dir) => resolve(home, dir.replace(/^~(?=$|[\\/])/, home))), join(home, '.claude')];
  for (const name of (await listFolder(home)).sort())
    if (/^\.claude[-_.]./.test(name) && !BACKUP.test(name)) candidates.push(join(home, name));
  const dirs: string[] = [];
  const seen = new Set<string>();
  for (const dir of candidates) {
    try {
      const projects = join(dir, 'projects');
      if (!(await fs.stat(projects)).isDirectory()) continue;
      // Two folders sharing one `projects` folder through a link are read once. The folder is named with its links
      // resolved, so its session files keep their names whichever of the folders leading to it is listed first.
      const real = await fs.realpath(projects);
      if (seen.has(real)) continue;
      seen.add(real);
      dirs.push(await fs.realpath(dir));
    } catch {
      /* not there */
    }
  }
  return dirs;
}
