// What a workspace can run, found in the files that already say so: package.json scripts, launch
// configurations, tasks, compose services, and saved servers. Pure: the editor reads the files and passes
// their text in.

/** Where a runnable was found, which is also how it is started. */
export type RunnableOrigin = 'npm' | 'launch' | 'task' | 'compose' | 'server';

export const RUNNABLE_ORIGINS: readonly RunnableOrigin[] = ['npm', 'launch', 'task', 'compose', 'server'];

/** Something the workspace can run with its logs captured. */
export interface Runnable {
  /**
   * The id its runs are captured under, so a run of it shows as its source and is matched to it again: `debug:`
   * and the configuration's name for a launch configuration, the server's own id for a saved server.
   */
  id: string;
  /** What it is called where it was found: a script's or service's name, a configuration's or task's label. */
  name: string;
  origin: RunnableOrigin;
  /** The file it was found in, such as `package.json`, or `web/package.json` in a second folder. */
  file: string;
  /** The command it runs, when it is one: none for a launch configuration. */
  command?: string;
  /** What it does, as its file says, such as a script's own command line, `vite --port 5173`. */
  detail?: string;
  /** The folder it runs in. */
  cwd?: string;
  env?: Record<string, string>;
}

/** The most runnables listed; a workspace with more lists the first of each file. */
export const RUNNABLES_MAX = 40;

export type PackageManager = 'npm' | 'yarn' | 'pnpm' | 'bun';

/** The package manager a folder uses, from the lockfile beside its package.json. */
export function packageManager(files: readonly string[]): PackageManager {
  const has = (name: string) => files.includes(name);
  if (has('pnpm-lock.yaml')) return 'pnpm';
  if (has('yarn.lock')) return 'yarn';
  if (has('bun.lockb') || has('bun.lock')) return 'bun';
  return 'npm';
}

/** How a package manager runs a script. */
export function scriptCommand(manager: PackageManager, script: string): string {
  const name = /^[\w:.@/-]+$/.test(script) ? script : JSON.stringify(script);
  return manager === 'npm' || manager === 'bun' ? `${manager} run ${name}` : `${manager} ${name}`;
}

/** Scripts that only run around another, such as `predev`, and are never what someone starts. */
const LIFECYCLE = /^(pre|post)|^(prepare|prepublishOnly|install|uninstall)$/;

/** The scripts of a package.json with what each runs, in its order; none when it cannot be read. */
export function packageScriptEntries(text: string): { name: string; script: string }[] {
  try {
    const scripts = (JSON.parse(text) as { scripts?: unknown }).scripts;
    if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) return [];
    return Object.entries(scripts).flatMap(([name, value]) =>
      typeof value === 'string' && value.trim() !== '' && !LIFECYCLE.test(name) ? [{ name, script: value.trim() }] : [],
    );
  } catch {
    return [];
  }
}

/** The names of the scripts of a package.json, in its order. */
export function packageScripts(text: string): string[] {
  return packageScriptEntries(text).map((entry) => entry.name);
}

/**
 * The services of a compose file, in its order. Only the top-level `services:` block is read, by indentation, so
 * no YAML parser is needed: a service is a key one level in.
 */
export function composeServices(text: string): string[] {
  const services: string[] = [];
  let inside = false;
  let indent = -1;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(#|$)/.test(line)) continue;
    const depth = line.length - line.trimStart().length;
    if (depth === 0) {
      inside = /^services\s*:\s*(#.*)?$/.test(line);
      indent = -1;
      continue;
    }
    if (!inside) continue;
    if (indent < 0) indent = depth;
    if (depth !== indent) continue;
    const key = /^\s*["']?([\w.-]+)["']?\s*:/.exec(line);
    if (key) services.push(key[1]);
  }
  return services;
}

/** What a launch configuration or task needs to be listed. */
export interface NamedConfig {
  name?: unknown;
  label?: unknown;
  type?: unknown;
  command?: unknown;
  args?: unknown;
  dependsOn?: unknown;
  options?: unknown;
}

/** The names of the launch configurations that can be started on their own, compounds included. */
export function launchNames(configurations: unknown, compounds?: unknown): string[] {
  const names = (list: unknown) =>
    Array.isArray(list)
      ? list.flatMap((item: NamedConfig) => (typeof item?.name === 'string' && item.name.trim() ? [item.name] : []))
      : [];
  return [...new Set([...names(compounds), ...names(configurations)])];
}

/** A task Logline can run as a command: a shell or process task with a command of its own and nothing before it. */
export interface TaskCommand {
  label: string;
  command: string;
  cwd?: string;
}

const quote = (arg: string) => (/^[\w./:=@%+-]+$/.test(arg) ? arg : JSON.stringify(arg));

export function taskCommands(tasks: unknown): TaskCommand[] {
  if (!Array.isArray(tasks)) return [];
  return tasks.flatMap((task: NamedConfig) => {
    if (task?.type !== 'shell' && task?.type !== 'process') return [];
    if (typeof task.label !== 'string' || typeof task.command !== 'string' || task.dependsOn !== undefined) return [];
    const args = Array.isArray(task.args) ? task.args.filter((arg): arg is string => typeof arg === 'string') : [];
    const cwd = (task.options as { cwd?: unknown } | undefined)?.cwd;
    return [
      {
        label: task.label,
        command: [task.command, ...args.map(quote)].join(' '),
        ...(typeof cwd === 'string' ? { cwd } : {}),
      },
    ];
  });
}

/** The scripts people start an app with, best first. */
const STARTERS = ['dev', 'start', 'serve', 'develop', 'watch', 'start:dev', 'dev:server'];

/**
 * The runnable to offer first: a saved server, then a script that starts an app, then a launch configuration, then
 * whatever comes first.
 */
export function preferredRunnable(list: readonly Runnable[]): Runnable | undefined {
  const server = list.find((item) => item.origin === 'server');
  if (server) return server;
  for (const name of STARTERS) {
    const script = list.find((item) => item.origin === 'npm' && item.name === name);
    if (script) return script;
  }
  return list.find((item) => item.origin === 'launch') ?? list[0];
}

/** A runnable's id, from where it was found; launch configurations and saved servers bring their own. */
export function runnableId(origin: 'npm' | 'task' | 'compose', folder: string, name: string): string {
  return `run:${origin}:${folder}:${name}`;
}
