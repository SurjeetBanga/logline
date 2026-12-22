import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { isAlive, type BridgeWindow } from '../protocol/agent-bridge';

/**
 * How programs outside the editor find a listener of this window: a file, readable only by the user, with its
 * port, a random token, and the window's folders. Each listener has its own directory and token, so what one
 * program is told gives it nothing on another listener.
 */
export class WindowDiscovery {
  private readonly token = randomBytes(32).toString('hex');
  private port = 0;
  private file?: string;

  constructor(
    private readonly directory: string,
    private readonly version: number,
    private readonly window: { folders(): string[]; name(): string },
    private readonly pid = process.pid,
  ) {}

  /** Say where this window listens, and clear away windows that closed without doing so. */
  open(port: number): void {
    this.port = port;
    this.removeStale();
    this.publish();
  }

  /** Write the file again, for example after workspace folders change. */
  publish(): void {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    chmodSync(this.directory, 0o700);
    const window: BridgeWindow = {
      version: this.version,
      pid: this.pid,
      port: this.port,
      token: this.token,
      folders: this.window.folders(),
      name: this.window.name(),
    };
    this.file = join(this.directory, `${this.pid}.json`);
    writeFileSync(this.file, JSON.stringify(window), { mode: 0o600 });
    chmodSync(this.file, 0o600);
  }

  close(): void {
    if (!this.file) return;
    try {
      unlinkSync(this.file);
    } catch {
      /* already gone */
    }
    this.file = undefined;
  }

  /** Whether a program gave this listener's token. */
  accepts(token: unknown): boolean {
    if (typeof token !== 'string') return false;
    const given = Buffer.from(token),
      expected = Buffer.from(this.token);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  private removeStale(): void {
    let names: string[];
    try {
      names = readdirSync(this.directory);
    } catch {
      return;
    }
    for (const name of names) {
      if (!name.endsWith('.json') || name === `${this.pid}.json`) continue;
      const file = join(this.directory, name);
      try {
        const { pid } = JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown };
        if (typeof pid === 'number' && isAlive(pid)) continue;
      } catch {
        /* unreadable files are stale too */
      }
      try {
        unlinkSync(file);
      } catch {
        /* another window removed it */
      }
    }
  }
}

/**
 * Keep a file of Logline's at a path outside the versioned extension folder, writing it only when it changed. It is
 * replaced whole, as a program may be starting from it.
 */
export function installFile(target: string, text: string, mode = 0o644): void {
  try {
    if (readFileSync(target, 'utf8') === text) return;
  } catch {
    /* not installed yet */
  }
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const next = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(next, text, { mode });
    renameSync(next, target);
  } catch (error) {
    rmSync(next, { force: true });
    throw error;
  }
}
