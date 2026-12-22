import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import type { BridgeWindow } from '../protocol/agent-bridge';
import { PIPE_VERSION, PIPE_VERSION_MISMATCH } from '../protocol/pipe';
import { discoverWindows, enclosingWindow } from '../protocol/windows';

/** A path as the file system has it, so a link, or macOS and Windows ignoring case, does not hide a match. */
function canonical(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

/** Text from outside this program, fit to print in a terminal: one line, and nothing the terminal would act on. */
export function plain(text: string, max = 300): string {
  return text.replace(/\s+/g, ' ').replace(/\p{C}/gu, '').slice(0, max);
}

/**
 * The window to send to: the one with the closest folder around `folder`, else around the current directory. Output
 * can hold secrets and belongs to its project, so a window with other folders is never used; one with no folder open
 * is, when it is the only window and no folder was asked for.
 */
export function findWindow(
  directory: string,
  cwd: string,
  folder?: string,
  alive?: (pid: number) => boolean,
): { window: BridgeWindow } | { error: string } {
  const windows = discoverWindows(directory, alive).map((window) => ({
    ...window,
    folders: window.folders.filter((path) => typeof path === 'string').map(canonical),
  }));
  if (!windows.length)
    return {
      error:
        'No editor window is taking piped logs. Open the project in an editor with Logline, or reload its window if it is open.',
    };
  const target = canonical(folder ?? cwd);
  const window =
    enclosingWindow(windows, target) ??
    (windows.length === 1 && !windows[0].folders.length && !folder ? windows[0] : undefined);
  if (!window) {
    const names = windows.map((one) => plain(String(one.name || one.folders[0] || one.pid), 60)).join(', ');
    return {
      error: `No window has ${plain(target)} open (${names}). Open it there, or name a window's folder with --folder.`,
    };
  }
  if (window.version !== PIPE_VERSION) return { error: PIPE_VERSION_MISMATCH };
  return { window };
}
