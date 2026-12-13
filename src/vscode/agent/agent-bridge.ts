import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { dirname, join } from 'node:path';
import {
  agentLabel,
  agentsDirectory,
  BRIDGE_VERSION,
  isAlive,
  MAX_BRIDGE_REQUEST_BYTES,
  mcpScriptPath,
  type BridgeHello,
  type BridgeToolsListed,
  type BridgeRequest,
  type BridgeWindow,
} from '../../protocol/agent-bridge';

export interface AgentBridgeOptions {
  /** Run a Logline tool and return its bounded JSON text; `client` is the name the MCP client gave. */
  run(tool: string, input: unknown, token: BridgeCancellation, client?: string): Promise<string>;
  folders(): string[];
  name(): string;
  /** Called when a client calls for the first time in a while, so the panel can show it. */
  onClient?(client: string): void;
  /** Called when an MCP server an agent started says whether it found this window, or found none. */
  onHello?(hello: BridgeHello): void;
  /** Called when an MCP server an agent started says the agent asked for the tools. */
  onToolsListed?(listed: BridgeToolsListed): void;
  /** The current sharing grant; agents are shown as readers only of the grant they called under. */
  grant?(): string | undefined;
  directory?: string;
  pid?: number;
}

const RECENT_MS = 10 * 60 * 1000;

/** A bridge call's cancellation: requested when the agent's connection closes, and said at once. */
export class BridgeCancellation {
  isCancellationRequested = false;
  private readonly listeners = new Set<() => unknown>();

  onCancellationRequested(listener: () => unknown): { dispose(): void } {
    if (!this.isCancellationRequested) this.listeners.add(listener);
    return { dispose: () => void this.listeners.delete(listener) };
  }

  cancel(): void {
    if (this.isCancellationRequested) return;
    this.isCancellationRequested = true;
    for (const listener of this.listeners) listener();
    this.listeners.clear();
  }
}

/**
 * Lets MCP clients such as Claude Code and Codex call the same read-only
 * Logline tools as Copilot. What they can read is still decided by Share
 * with agent; the bridge only carries calls from this user's processes.
 */
export class AgentBridge {
  private server?: Server;
  private starting?: Promise<void>;
  private file?: string;
  private port = 0;
  private readonly token = randomBytes(32).toString('hex');
  private readonly clients = new Map<string, { seen: number; grant?: string }>();
  private share?: { grant: string; since: number };
  private readonly directory: string;
  private readonly pid: number;

  constructor(private readonly options: AgentBridgeOptions) {
    this.directory = options.directory ?? agentsDirectory();
    this.pid = options.pid ?? process.pid;
  }

  get running(): boolean {
    return Boolean(this.server);
  }

  /** Start listening; overlapping calls, such as quick setting toggles, share one listener. */
  start(): Promise<void> {
    if (this.server) return Promise.resolve();
    return (this.starting ??= this.listen().finally(() => {
      this.starting = undefined;
    }));
  }

  private async listen(): Promise<void> {
    const server = createServer((socket) => this.accept(socket));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    server.unref?.();
    this.server = server;
    const address = server.address();
    this.port = typeof address === 'object' && address ? address.port : 0;
    this.removeStale();
    this.publish();
  }

  /** Rewrite the discovery file, for example after workspace folders change. */
  publish(): void {
    if (!this.server) return;
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    chmodSync(this.directory, 0o700);
    const window: BridgeWindow = {
      version: BRIDGE_VERSION,
      pid: this.pid,
      port: this.port,
      token: this.token,
      folders: this.options.folders(),
      name: this.options.name(),
    };
    this.file = join(this.directory, `${this.pid}.json`);
    writeFileSync(this.file, JSON.stringify(window), { mode: 0o600 });
    chmodSync(this.file, 0o600);
  }

  async stop(): Promise<void> {
    await this.starting?.catch(() => undefined);
    const server = this.server;
    this.server = undefined;
    if (this.file) {
      try {
        unlinkSync(this.file);
      } catch {
        /* already gone */
      }
      this.file = undefined;
    }
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** Agents that called in the last ten minutes, by friendly name, the latest first. */
  recentClients(now = Date.now()): string[] {
    return this.recentReads(now).map((read) => read.agent);
  }

  /** Agents that called in the last ten minutes, by friendly name, with when each last did, the latest first. */
  recentReads(now = Date.now()): { agent: string; at: number }[] {
    const grant = this.options.grant?.();
    return [...this.clients]
      .filter(
        ([, client]) =>
          now - client.seen < RECENT_MS && (!this.options.grant || (grant !== undefined && client.grant === grant)),
      )
      .sort(([a, first], [b, second]) => second.seen - first.seen || a.localeCompare(b))
      .map(([agent, client]) => ({ agent, at: client.seen }));
  }

  /** An agent outside the bridge, such as Copilot, read shared logs. */
  read(label: string): void {
    this.clients.set(label, { seen: Date.now(), grant: this.options.grant?.() });
  }

  /**
   * While logs are shared: since when, as first seen here, and whether an agent has read them since, however long
   * ago, so a share nobody reads can be told apart from one read a while back.
   */
  shareReads(now = Date.now()): { sharedAt?: number; read: boolean } {
    const grant = this.options.grant?.();
    if (grant !== this.share?.grant) this.share = grant === undefined ? undefined : { grant, since: now };
    if (!this.share) return { read: false };
    return { sharedAt: this.share.since, read: [...this.clients.values()].some((client) => client.grant === grant) };
  }

  private accept(socket: Socket): void {
    const cancellation = new BridgeCancellation();
    let buffer = Buffer.alloc(0);
    let handled = false;
    socket.setNoDelay?.(true);
    // A connection that never sends its request is dropped; the call itself may take longer.
    socket.setTimeout(30_000, () => {
      if (!handled) socket.destroy();
    });
    socket.on('close', () => cancellation.cancel());
    socket.on('error', () => socket.destroy());
    socket.on('data', (chunk) => {
      if (handled) return;
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf(10);
      if (end < 0) {
        if (buffer.length > MAX_BRIDGE_REQUEST_BYTES) socket.destroy();
        return;
      }
      handled = true;
      socket.setTimeout(0);
      if (end > MAX_BRIDGE_REQUEST_BYTES) {
        socket.destroy();
        return;
      }
      void this.handle(buffer.subarray(0, end).toString('utf8'), socket, cancellation);
    });
  }

  private async handle(line: string, socket: Socket, cancellation: BridgeCancellation): Promise<void> {
    const reply = (value: object) => {
      if (!socket.destroyed) socket.end(`${JSON.stringify(value)}\n`);
    };
    let request: Partial<BridgeRequest> & { hello?: unknown; listed?: unknown };
    try {
      request = JSON.parse(line) as Partial<BridgeRequest> & { hello?: unknown; listed?: unknown };
    } catch {
      reply({ error: 'The request was not valid JSON.' });
      return;
    }
    if (!this.authorized(request.token)) {
      reply({
        error: 'This Logline window did not accept the token. Restart the agent so it reads the current window.',
      });
      return;
    }
    if (request.hello !== undefined) {
      const hello = readHello(request.hello);
      if (hello) this.options.onHello?.(hello);
      reply(hello ? { text: '{}' } : { error: 'The greeting was not understood.' });
      return;
    }
    if (request.listed !== undefined) {
      const listed = readToolsListed(request.listed);
      if (listed) this.options.onToolsListed?.(listed);
      reply(listed ? { text: '{}' } : { error: 'The notice was not understood.' });
      return;
    }
    if (typeof request.tool !== 'string') {
      reply({ error: 'The request named no tool.' });
      return;
    }
    let text: string;
    try {
      const client = typeof request.client === 'string' ? request.client : undefined;
      text = await this.options.run(request.tool, request.input, cancellation, client);
    } catch (error) {
      reply({ error: error instanceof Error ? error.message : String(error) });
      return;
    }
    // Only a call that returned logs makes an agent a reader of this grant.
    if (typeof request.client === 'string' && request.client && !refused(text)) {
      const label = agentLabel(request.client);
      const previous = this.clients.get(label);
      const grant = this.options.grant?.();
      this.clients.set(label, { seen: Date.now(), grant });
      if (!previous || Date.now() - previous.seen >= RECENT_MS || previous.grant !== grant)
        this.options.onClient?.(request.client);
    }
    reply({ text });
  }

  private authorized(token: unknown): boolean {
    if (typeof token !== 'string') return false;
    const given = Buffer.from(token),
      expected = Buffer.from(this.token);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  /** Discovery files of windows that closed without cleaning up. */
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
 * Keep the MCP server script at a path that survives extension updates, so
 * agent configurations do not point into a versioned extension folder.
 */
export function installMcpScript(source: string, target = mcpScriptPath()): void {
  const script = readFileSync(source, 'utf8');
  try {
    if (readFileSync(target, 'utf8') === script) return;
  } catch {
    /* not installed yet */
  }
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  writeFileSync(target, script, { mode: 0o644 });
}

/** Whether a tool's answer refused the call, such as with nothing shared. */
export function refused(text: string): boolean {
  try {
    return Boolean((JSON.parse(text) as { error?: unknown }).error);
  } catch {
    return false;
  }
}

/** A greeting from an MCP server, keeping only what it should say, or undefined when it says something else. */
function readHello(value: unknown): BridgeHello | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { client, matched, reason, folder } = value as Record<string, unknown>;
  if (typeof matched !== 'boolean' || (reason !== 'ok' && reason !== 'other_folder' && reason !== 'unexpanded'))
    return undefined;
  return {
    matched,
    reason,
    ...(typeof client === 'string' && client ? { client: client.slice(0, 200) } : {}),
    ...(typeof folder === 'string' && folder ? { folder: folder.slice(0, 1000) } : {}),
  };
}

/** That an MCP server's agent asked for the tools, keeping only the client's name, or undefined for anything else. */
function readToolsListed(value: unknown): BridgeToolsListed | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { client } = value as Record<string, unknown>;
  return typeof client === 'string' && client ? { client: client.slice(0, 200) } : {};
}
