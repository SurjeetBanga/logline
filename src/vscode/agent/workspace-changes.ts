import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';

// Which writes to the workspace are edits to its code, for a fix that waits for the agent's changes. An agent such
// as Claude Code or Codex writes its edits to disk without the editor saving them, so Logline watches the disk too;
// but a build, an install, a test run, the app itself, the editor, or the agent's own settings write there as well.

/** Folders that only ever hold what a tool wrote, wherever they are. */
const ALWAYS_GENERATED = new Set(['node_modules', '__pycache__', 'bower_components', 'venv']);
/**
 * Folders a build or a run writes when they sit at the top of the workspace or of a package, such as `dist` beside
 * a `package.json`; deeper down, as in `src/logs/logger.ts`, the same name is code.
 */
const GENERATED_AT_ROOT = new Set(['out', 'dist', 'build', 'coverage', 'target', 'tmp', 'logs', 'test-results']);
/** The files that make a folder a package's root. */
const MANIFESTS = [
  'package.json',
  'Cargo.toml',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'pyproject.toml',
  'composer.json',
];
/** Files the app, the system, or an editor writes, not code: logs, databases, locks, and swap files. */
const DATA_FILE =
  /(?:\.(?:log|pid|lock|tmp|swp|db|sqlite3?|db-journal|db-wal|db-shm|sqlite3?-journal|sqlite3?-wal|sqlite3?-shm)|~)$/i;
const SYSTEM_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

/**
 * Whether a file, by its path in the workspace, is one a tool wrote rather than an edit to the code: in a hidden
 * folder, such as `.git` or `.claude`, in a dependency folder, in a build, coverage, or log folder at the top of the
 * workspace or of a package, or a log, database, or lock file.
 */
export function generatedPath(path: string, isPackageRoot: (folder: string) => boolean = () => false): boolean {
  const parts = path.split(/[\\/]/).filter(Boolean);
  const name = parts.at(-1) ?? '';
  if (SYSTEM_FILES.has(name) || DATA_FILE.test(name)) return true;
  const folders = parts.slice(0, -1);
  return folders.some(
    (part, index) =>
      part.startsWith('.') ||
      ALWAYS_GENERATED.has(part) ||
      (GENERATED_AT_ROOT.has(part) && (index === 0 || isPackageRoot(folders.slice(0, index).join('/')))),
  );
}

/** A file's place in the workspace: the folder it is in and its path there, or undefined outside the workspace. */
export function workspaceFile(path: string, roots: readonly string[]): { root: string; path: string } | undefined {
  for (const root of roots) {
    const inside = relative(root, path);
    if (inside && !inside.startsWith('..') && !isAbsolute(inside)) return { root, path: inside.replace(/\\/g, '/') };
  }
  return undefined;
}

/** Whether a folder of a workspace holds a package manifest. */
export function packageRoot(root: string): (folder: string) => boolean {
  return (folder) => MANIFESTS.some((manifest) => existsSync(join(root, folder, manifest)));
}

const GIT_TIMEOUT_MS = 3000;

/**
 * The paths, of those given in a workspace folder, that git ignores, such as a build's output or a database the app
 * writes. Without git, or outside a repository, none are.
 */
export function gitIgnored(root: string, paths: readonly string[]): Promise<Set<string>> {
  return new Promise((resolve) => {
    const ignored = new Set<string>();
    let output = '';
    let child: ReturnType<typeof spawn>;
    try {
      // The folder is named with -C, not as the working directory: on Windows a bare `git` is looked for in the
      // working directory first, and a repository could carry one. Nor does git run a monitor its config names.
      child = spawn('git', ['-C', root, '-c', 'core.fsmonitor=false', 'check-ignore', '-z', '--stdin'], {
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      });
    } catch {
      resolve(ignored);
      return;
    }
    const timer = setTimeout(() => child.kill(), GIT_TIMEOUT_MS);
    timer.unref?.();
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));
    child.on('error', () => undefined);
    child.on('close', (code) => {
      clearTimeout(timer);
      // 0: some are ignored; 1: none; anything else: no repository, or git failed.
      if (code === 0) for (const path of output.split('\0')) if (path) ignored.add(path);
      resolve(ignored);
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(paths.join('\0'));
  });
}

/** How long writes to disk are gathered before they are looked at together. */
export const DISK_BATCH_MS = 300;
/** At most this many paths wait in one batch: an install writes thousands, and none of them is an edit. */
const MAX_BATCH = 5000;

/**
 * Gathers the paths written to disk for a moment and hands them over together, so a build or an install that
 * writes thousands of files is looked at once, not once a file.
 */
export class DiskChanges {
  private readonly paths = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;
  private pending: Promise<void> = Promise.resolve();

  constructor(private readonly handle: (paths: string[]) => Promise<void> | void) {}

  add(path: string): void {
    if (this.paths.size < MAX_BATCH) this.paths.add(path);
    if (this.timer) return;
    this.timer = setTimeout(() => void this.flush(), DISK_BATCH_MS);
    this.timer.unref?.();
  }

  /** Hands over what was gathered; resolves once it and every batch before it were handled. */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const paths = [...this.paths];
    this.paths.clear();
    if (paths.length) this.pending = this.pending.then(() => this.handle(paths)).catch(() => undefined);
    return this.pending;
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.paths.clear();
  }
}
