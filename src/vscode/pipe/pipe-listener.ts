import { createServer, type Server, type Socket } from 'node:net';
import type { PipeCapture, PipeRun } from '../../capture/pipe-capture';
import {
  MAX_PIPE_LINE_BYTES,
  PIPE_VERSION,
  PIPE_VERSION_MISMATCH,
  PipeFrames,
  pipesDirectory,
  type PipeHello,
  type PipeReply,
} from '../../protocol/pipe';
import { WindowDiscovery } from '../window-discovery';

export interface PipeLimits {
  /** Connections at once, those that have not said who they are included; more are closed unanswered. */
  connections: number;
  /** Runs at once, and runs started in a minute. */
  runs: number;
  runsPerMinute: number;
  /** How long a connection has to send its first line. */
  helloMs: number;
  /** What all runs together may send in a second. Past it they are read more slowly, never cut short here. */
  linesPerSecond: number;
  bytesPerSecond: number;
}

export const PIPE_LIMITS: PipeLimits = {
  connections: 64,
  runs: 32,
  runsPerMinute: 120,
  helloMs: 5000,
  linesPerSecond: 100_000,
  bytesPerSecond: 32 * 1024 * 1024,
};

/** How much of a second's allowance may be used at once. */
const BURST_MS = 1000;
/** How long a connection that was refused or stopped has to go away by itself. */
const LEAVE_MS = 2000;

/** Spreads work over time: says how long to wait before taking more. */
export class Pace {
  /** When what was taken so far is paid for. */
  private paid = 0;
  constructor(
    private readonly limits: Pick<PipeLimits, 'linesPerSecond' | 'bytesPerSecond'>,
    private readonly now: () => number = Date.now,
  ) {}

  take(lines: number, bytes: number): number {
    const now = this.now();
    const cost = Math.max(lines / this.limits.linesPerSecond, bytes / this.limits.bytesPerSecond) * 1000;
    this.paid = Math.max(this.paid, now - BURST_MS) + cost;
    return Math.max(0, this.paid - now);
  }
}

export interface PipeListenerOptions {
  capture: Pick<PipeCapture, 'open'>;
  folders(): string[];
  name(): string;
  directory?: string;
  pid?: number;
  limits?: Partial<PipeLimits>;
}

/**
 * Takes what the `logline` command sends to this window. It is a listener of its own rather than a request on the
 * agent bridge, so that a program able to add logs can do only that: this port runs no tool and returns no log, its
 * token is not the bridge's, and turning either one off leaves the other alone.
 */
export class PipeListener {
  private server?: Server;
  private starting?: Promise<void>;
  private readonly sockets = new Set<Socket>();
  private readonly discovery: WindowDiscovery;
  private readonly limits: PipeLimits;
  private readonly pace: Pace;
  private running = 0;
  private started: number[] = [];

  constructor(private readonly options: PipeListenerOptions) {
    this.limits = { ...PIPE_LIMITS, ...options.limits };
    this.pace = new Pace(this.limits);
    this.discovery = new WindowDiscovery(options.directory ?? pipesDirectory(), PIPE_VERSION, options, options.pid);
  }

  get listening(): boolean {
    return Boolean(this.server);
  }

  start(): Promise<void> {
    if (this.server) return Promise.resolve();
    return (this.starting ??= this.listen().finally(() => {
      this.starting = undefined;
    }));
  }

  private async listen(): Promise<void> {
    const server = createServer((socket) => this.accept(socket));
    server.maxConnections = this.limits.connections;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    server.unref();
    this.server = server;
    const address = server.address();
    this.discovery.open(typeof address === 'object' && address ? address.port : 0);
  }

  /** Write the discovery file again, for example after workspace folders change. */
  publish(): void {
    if (this.server) this.discovery.publish();
  }

  async stop(): Promise<void> {
    await this.starting?.catch(() => undefined);
    const server = this.server;
    this.server = undefined;
    this.discovery.close();
    if (!server) return;
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    for (const socket of this.sockets) socket.destroy();
    await closed;
  }

  private accept(socket: Socket): void {
    this.sockets.add(socket);
    let hello = Buffer.alloc(0);
    let run: PipeRun | undefined;
    let frames: PipeFrames | undefined;
    let lines = 0;
    let over = false;
    let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => socket.destroy(), this.limits.helloMs);
    const say = (reply: PipeReply) => void socket.write(`${JSON.stringify(reply)}\n`);
    /** Say one last thing. What still arrives is thrown away, and a program that stays is cut off. */
    const leave = (reply?: PipeReply) => {
      over = true;
      clearTimeout(timer);
      timer = setTimeout(() => socket.destroy(), LEAVE_MS);
      socket.resume();
      if (reply) say(reply);
      socket.end();
    };
    const take = (chunk: Buffer) => {
      lines = 0;
      if (!frames!.write(chunk)) {
        run!.end('lost');
        leave({ error: 'The window could not read what was sent.' });
      }
      if (over) return;
      const wait = this.pace.take(lines, chunk.length);
      if (wait < 1) return;
      socket.pause();
      // So a command whose input ended knows its last lines are being read, not that this window froze.
      if (!socket.writableLength) say({ busy: true });
      clearTimeout(timer);
      timer = setTimeout(() => socket.resume(), wait);
    };
    socket.on('data', (chunk) => {
      if (over) return;
      if (run) return take(chunk);
      hello = Buffer.concat([hello, chunk]);
      const end = hello.indexOf(10);
      if (end < 0 ? hello.length > MAX_PIPE_LINE_BYTES : end > MAX_PIPE_LINE_BYTES) return void socket.destroy();
      if (end < 0) return;
      clearTimeout(timer);
      const source = this.read(hello.subarray(0, end).toString('utf8'));
      if ('error' in source) return leave(source);
      const opened = (run = this.options.capture.open(source, () => leave({ stopped: true })));
      this.running++;
      frames = new PipeFrames({
        data: (output) => void (lines += opened.write(output)),
        dropped: (count) => opened.dropped(count),
        end: (how) => {
          opened.end(how);
          leave();
        },
      });
      say({ ok: true });
      if (hello.length > end + 1) take(hello.subarray(end + 1));
      hello = Buffer.alloc(0);
    });
    // A command that was killed closes its connection without a last frame.
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      clearTimeout(timer);
      this.sockets.delete(socket);
      if (!run) return;
      this.running--;
      run.end('lost');
    });
  }

  /** Who is asking to send, or why it may not. */
  private read(line: string): { name: string; cwd?: string } | { error: string } {
    let hello: Partial<Record<keyof PipeHello, unknown>> | null;
    try {
      hello = JSON.parse(line) as typeof hello;
    } catch {
      hello = null;
    }
    if (!hello || typeof hello !== 'object' || hello.pipe === undefined)
      return { error: 'This port only takes logs from the logline command.' };
    if (!this.discovery.accepts(hello.token)) return { error: 'The window did not accept the token. Try again.' };
    if (hello.pipe !== PIPE_VERSION) return { error: PIPE_VERSION_MISMATCH };
    const now = Date.now();
    this.started = this.started.filter((at) => now - at < 60_000);
    if (this.running >= this.limits.runs || this.started.length >= this.limits.runsPerMinute)
      return { error: 'The window is already taking as many piped commands as it can.' };
    this.started.push(now);
    return {
      name: typeof hello.name === 'string' ? hello.name : '',
      ...(typeof hello.cwd === 'string' ? { cwd: hello.cwd } : {}),
    };
  }
}
