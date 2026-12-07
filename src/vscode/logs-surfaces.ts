import * as vscode from 'vscode';

/** Where Show Logs opens the Logs: `logline.preferredLocation`. */
export type LogsLocation = 'panel' | 'secondarySideBar' | 'editor';
/** A Logs view: the one in the panel, the one in the secondary side bar, or the editor tab. */
export type SurfaceId = 'panel' | 'side' | 'editor';

export const PANEL_VIEW = 'logline.logs';
export const SIDE_VIEW = 'logline.logsSide';
/** Set while the Logs view belongs in the secondary side bar, which hides the panel's. */
export const SIDE_CONTEXT = 'logline.logsInSideBar';

/** VS Code 1.104 is the first to put an extension's views in the secondary side bar. */
export function supportsSecondarySideBar(version: string = vscode.version ?? ''): boolean {
  const [major = 0, minor = 0] = version.split('.').map((part) => Number.parseInt(part, 10));
  return major > 1 || (major === 1 && minor >= 104);
}

export interface LogsSurface {
  readonly id: SurfaceId;
  readonly visible: boolean;
  reveal(): void | Thenable<void>;
}

export interface SurfaceOptions {
  location(): LogsLocation;
  /** Whether this VS Code can show the Logs in the secondary side bar. */
  sideBar: boolean;
  /** Open the Logs in an editor tab. */
  openEditor(): void | Promise<void>;
}

/**
 * The open Logs views. A request from the editor, such as a search to apply, goes to the one that was shown last,
 * while it is open, and otherwise to where `logline.preferredLocation` says.
 */
export class LogsSurfaces {
  private readonly surfaces = new Map<SurfaceId, LogsSurface>();
  private last?: SurfaceId;

  constructor(private readonly options: SurfaceOptions) {}

  add(surface: LogsSurface): vscode.Disposable {
    this.surfaces.set(surface.id, surface);
    return {
      dispose: () => {
        if (this.surfaces.get(surface.id) !== surface) return;
        this.surfaces.delete(surface.id);
        if (this.last === surface.id) this.last = undefined;
      },
    };
  }

  /** A Logs view came into view. */
  shown(id: SurfaceId): void {
    if (this.surfaces.has(id)) this.last = id;
  }

  /** Whether any Logs view is on screen. */
  get visible(): boolean {
    for (const surface of this.surfaces.values()) if (surface.visible) return true;
    return false;
  }

  /** Where the location setting puts the Logs. */
  preferred(): SurfaceId {
    const location = this.options.location();
    if (location === 'editor') return 'editor';
    return location === 'secondarySideBar' && this.options.sideBar ? 'side' : 'panel';
  }

  /** The Logs view the next request goes to. */
  target(): SurfaceId {
    return this.last && this.surfaces.has(this.last) ? this.last : this.preferred();
  }

  /** Bring a Logs view into view: the one requests go to, unless another is named. */
  async show(id: SurfaceId = this.target()): Promise<SurfaceId> {
    const surface = this.surfaces.get(id);
    if (surface) await surface.reveal();
    else if (id === 'editor') await this.options.openEditor();
    else await vscode.commands.executeCommand(`${id === 'side' ? SIDE_VIEW : PANEL_VIEW}.focus`);
    this.last = id;
    return id;
  }
}
