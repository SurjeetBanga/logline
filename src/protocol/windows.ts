import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import { isAlive, type BridgeWindow } from './agent-bridge';

/**
 * The windows named by the discovery files in a directory whose process still runs, of any version: a program
 * says so when the only window it could use speaks another version.
 */
export function discoverWindows(directory: string, alive: (pid: number) => boolean = isAlive): BridgeWindow[] {
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    return [];
  }
  const windows: BridgeWindow[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      const window = JSON.parse(readFileSync(join(directory, name), 'utf8')) as BridgeWindow;
      if (
        Number.isSafeInteger(window.version) &&
        Number.isSafeInteger(window.port) &&
        typeof window.token === 'string' &&
        Array.isArray(window.folders) &&
        alive(window.pid)
      )
        windows.push(window);
    } catch {
      /* a window may be writing its file */
    }
  }
  return windows;
}

/** An absolute path as the file system has it, so a link, or macOS and Windows ignoring case, does not hide a match. */
export function canonical(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

/** The window with the closest folder that is, or contains, an absolute path. */
export function enclosingWindow<T extends { folders: string[] }>(
  windows: readonly T[],
  target: string,
  platform: NodeJS.Platform = process.platform,
): T | undefined {
  const paths = platform === 'win32' ? win32 : posix;
  // Windows paths ignore case, and VS Code writes drive letters in lower case (`c:\`) where a shell has `C:\`.
  const key = (path: string) => (platform === 'win32' ? paths.resolve(path).toLowerCase() : paths.resolve(path));
  const targetKey = key(target);
  const contains = (folder: string) => {
    const root = key(folder);
    return targetKey === root || targetKey.startsWith(root.endsWith(paths.sep) ? root : root + paths.sep);
  };
  let best: { window: T; length: number } | undefined;
  for (const window of windows)
    for (const folder of window.folders) {
      if (contains(folder) && (!best || folder.length > best.length)) best = { window, length: folder.length };
    }
  return best?.window;
}
