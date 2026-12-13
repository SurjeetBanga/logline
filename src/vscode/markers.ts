import * as path from 'node:path';
import * as vscode from 'vscode';
import type { SessionRegistry } from '../capture/session-registry';
import { Markers } from '../core/markers';
import type { Settings } from '../core/settings';
import type { SessionSummary } from '../core/types';

/** The kinds of source whose new run, after an earlier one of the same source, is a restart. */
const RESTARTABLE = new Set(['process', 'task', 'debug']);

/** Whether a saved file is workspace code: under a folder, and outside `node_modules` and dot-folders. */
export function markableFile(relative: string): boolean {
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return false;
  return !relative
    .split(/[\\/]/)
    .slice(0, -1)
    .some((part) => part === 'node_modules' || part.startsWith('.'));
}

/**
 * The window's markers: dividers the Logs panel draws between rows. Besides the ones added by hand, one is added
 * when a workspace file is saved (`logline.markers.onSave`) and when a run starts again, both only while capturing.
 */
export class PanelMarkers extends Markers {
  private readonly listener?: vscode.Disposable;
  constructor(
    private readonly config: Settings,
    private readonly registry: SessionRegistry,
    /** Whether terminal capture is on. */
    private readonly terminalsOn: () => boolean,
    changed: () => void,
  ) {
    super(changed);
    const previous = registry.records.onStart;
    registry.records.onStart = (record) => {
      previous?.(record);
      this.runStarted(record);
    };
    if (typeof vscode.workspace?.onDidSaveTextDocument === 'function')
      this.listener = vscode.workspace.onDidSaveTextDocument((document) => this.saved(document));
  }
  /** Whether the window captures: terminals are on, or a source is running. */
  private capturing(): boolean {
    return this.terminalsOn() || [...this.registry.records.values()].some((record) => record.status === 'running');
  }
  private saved(document: vscode.TextDocument): void {
    if (document.uri.scheme !== 'file' || !this.config.get('markers.onSave', true) || !this.capturing()) return;
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const relative = path.relative(folder.uri.fsPath, document.uri.fsPath);
      if (!markableFile(relative)) continue;
      this.add(`Saved ${path.basename(relative)}`, 'save');
      return;
    }
  }
  private runStarted(record: SessionSummary): void {
    if (!RESTARTABLE.has(record.sourceKind ?? '')) return;
    for (const other of this.registry.records.values())
      if (other !== record && other.serverId === record.serverId) {
        this.add(`Run restarted · ${record.server}`, `restart:${record.serverId}`);
        return;
      }
  }
  dispose(): void {
    this.listener?.dispose();
  }
}
