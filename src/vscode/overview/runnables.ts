import * as vscode from 'vscode';
import {
  composeServices,
  launchNames,
  packageManager,
  packageScriptEntries,
  RUNNABLES_MAX,
  runnableId,
  scriptCommand,
  taskCommands,
  type Runnable,
} from '../../core/runnables';
import { resolveCwd } from '../../core/server-config';
import { normalizeServers } from '../../core/settings';

// What the workspace can run, read from its folders' package.json, compose file, launch configurations, tasks, and
// saved servers, and read again when one of them changes. Only each folder's own files are read: nothing is
// searched for below it.

const COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'];
const LOCKFILES = ['pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock'];
/** The files whose change means the list may have changed. */
const WATCHED = `{package.json,${[...COMPOSE_FILES, ...LOCKFILES].join(',')}}`;
/** How long the list waits after a change before it reads the files again. */
const REFRESH_DELAY_MS = 300;

const decoder = new TextDecoder();

async function readText(uri: vscode.Uri): Promise<string | undefined> {
  try {
    return decoder.decode(await vscode.workspace.fs.readFile(uri));
  } catch {
    return undefined;
  }
}

async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

/** What one workspace folder can run. */
export async function folderRunnables(folder: vscode.WorkspaceFolder, prefix: string): Promise<Runnable[]> {
  const cwd = folder.uri.fsPath;
  const found: Runnable[] = [];
  const pkg = await readText(vscode.Uri.joinPath(folder.uri, 'package.json'));
  if (pkg !== undefined) {
    const present = await Promise.all(LOCKFILES.map((name) => exists(vscode.Uri.joinPath(folder.uri, name))));
    const manager = packageManager(LOCKFILES.filter((_, index) => present[index]));
    for (const { name, script } of packageScriptEntries(pkg))
      found.push({
        id: runnableId('npm', folder.name, name),
        name,
        origin: 'npm',
        file: `${prefix}package.json`,
        command: scriptCommand(manager, name),
        detail: script,
        cwd,
      });
  }
  const launch = vscode.workspace.getConfiguration('launch', folder.uri);
  for (const name of launchNames(launch.get('configurations'), launch.get('compounds')))
    found.push({ id: `debug:${name}`, name, origin: 'launch', file: `${prefix}launch.json`, cwd });
  for (const task of taskCommands(vscode.workspace.getConfiguration('tasks', folder.uri).get('tasks')))
    found.push({
      id: runnableId('task', folder.name, task.label),
      name: task.label,
      origin: 'task',
      file: `${prefix}tasks.json`,
      command: task.command,
      detail: task.command,
      cwd: resolveCwd(task.cwd, cwd),
    });
  for (const file of COMPOSE_FILES) {
    const text = await readText(vscode.Uri.joinPath(folder.uri, file));
    if (text === undefined) continue;
    for (const service of composeServices(text))
      found.push({
        id: runnableId('compose', folder.name, service),
        name: service,
        origin: 'compose',
        file: `${prefix}${file}`,
        command: `docker compose -f ${file} up ${service}`,
        cwd,
      });
    break;
  }
  return found;
}

/** The saved servers of `logline.servers`, which run in the first folder. */
export function serverRunnables(value: unknown, workspaceCwd: string | undefined): Runnable[] {
  return normalizeServers(value).map((server) => ({
    id: server.id,
    name: server.label,
    origin: 'server',
    file: 'Settings',
    command: server.command,
    detail: server.command,
    cwd: resolveCwd(server.cwd, workspaceCwd),
    ...(server.env ? { env: server.env } : {}),
  }));
}

/** What the workspace can run, kept up to date while the window is open. */
export class WorkspaceRunnables implements vscode.Disposable {
  private list: Runnable[] = [];
  private readonly listeners = new Set<() => void>();
  private readonly disposables: vscode.Disposable[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private reading = 0;
  private started = false;

  /** What was found when the files were last read. They are first read when asked, not as the window opens. */
  get(): readonly Runnable[] {
    if (!this.started) this.start();
    return this.list;
  }

  private start(): void {
    this.started = true;
    const later = () => this.schedule();
    const watcher = vscode.workspace.createFileSystemWatcher(`**/${WATCHED}`);
    this.disposables.push(
      watcher,
      watcher.onDidCreate(later),
      watcher.onDidChange(later),
      watcher.onDidDelete(later),
      vscode.workspace.onDidChangeWorkspaceFolders(later),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (['launch', 'tasks', 'logline.servers'].some((section) => event.affectsConfiguration(section))) later();
      }),
    );
    void this.refresh();
  }

  find(id: string): Runnable | undefined {
    return this.list.find((item) => item.id === id);
  }

  onChange(listener: () => void): vscode.Disposable {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), REFRESH_DELAY_MS);
  }

  async refresh(): Promise<void> {
    const reading = ++this.reading;
    const folders = vscode.workspace.workspaceFolders ?? [];
    const several = folders.length > 1;
    const found = [
      ...serverRunnables(vscode.workspace.getConfiguration('logline').get('servers'), folders[0]?.uri.fsPath),
      ...(await Promise.all(folders.map((folder) => folderRunnables(folder, several ? `${folder.name}/` : '')))).flat(),
    ];
    // A later read started while this one waited on the disk: its list is the newer one.
    if (reading !== this.reading) return;
    const seen = new Set<string>();
    const next = found.filter((item) => !seen.has(item.id) && seen.add(item.id)).slice(0, RUNNABLES_MAX);
    if (JSON.stringify(next) === JSON.stringify(this.list)) return;
    this.list = next;
    for (const listener of this.listeners) listener();
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    for (const disposable of this.disposables) disposable.dispose();
    this.listeners.clear();
  }
}
