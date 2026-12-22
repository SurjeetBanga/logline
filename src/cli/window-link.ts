import { connect, type Socket } from 'node:net';
import type { BridgeWindow } from '../protocol/agent-bridge';
import {
  MAX_PIPE_LINE_BYTES,
  PIPE_DATA,
  PIPE_DROPPED,
  PIPE_END,
  PIPE_ENDS,
  PIPE_VERSION,
  pipeHeader,
  type PipeEnd,
} from '../protocol/pipe';
import { plain } from './find-window';

const NEWLINE = 10;
/** What a queued chunk costs besides its bytes, so many tiny ones are bounded too. */
const CHUNK_COST = 256;

export interface LinkLimits {
  /** Output held for a window that is behind; more is dropped. */
  queueBytes: number;
  /** How long the window gets to answer the first line. */
  connectMs: number;
  /** How long, once the input ended, a window that takes nothing more is waited for. */
  stallMs: number;
  /** How long sending what is left may take in all. */
  finishMs: number;
}

export const LINK_LIMITS: LinkLimits = {
  queueBytes: 16 * 1024 * 1024,
  connectMs: 5000,
  stallMs: 2000,
  finishMs: 10_000,
};

export function countLines(chunk: Buffer): number {
  let lines = 0;
  for (let at = chunk.indexOf(NEWLINE); at >= 0; at = chunk.indexOf(NEWLINE, at + 1)) lines++;
  return lines;
}

/** One frame to send: its header, and the output it carries. */
interface Frame {
  header: Buffer;
  output?: Buffer;
}

const cost = (frame: Frame) => (frame.output?.length ?? 0) + CHUNK_COST;

/**
 * The connection to a window. It never holds up its caller: output waits in a bounded queue, and once that is full,
 * whole lines are dropped and counted until half of it is free again.
 */
export class WindowLink {
  private readonly socket: Socket;
  private state: 'connecting' | 'open' | 'lost' | 'done' = 'connecting';
  private queue: Frame[] = [];
  /** Handed to the socket and not yet taken by the system. */
  private readonly sending = new Set<Frame>();
  private held = 0;
  private blocked = false;
  private reply = '';
  private dropping = false;
  /** Whether what was read so far ends at the end of a line. */
  private atLineStart = true;
  private untold = 0;
  private total = 0;
  private finishing?: { done: () => void; stall: ReturnType<typeof setTimeout>; all: ReturnType<typeof setTimeout> };
  private readonly answer: ReturnType<typeof setTimeout>;

  constructor(
    window: BridgeWindow,
    source: { name: string; cwd: string },
    /** Called once, when the window cannot or will not take more. */
    private readonly onLost: (reason: string) => void,
    private readonly limits: LinkLimits = LINK_LIMITS,
  ) {
    this.answer = setTimeout(() => this.lose('The window did not answer'), limits.connectMs);
    this.socket = connect({ host: '127.0.0.1', port: window.port });
    this.socket.setNoDelay(true);
    this.socket.on('connect', () => {
      this.socket.write(`${JSON.stringify({ pipe: PIPE_VERSION, token: window.token, ...source })}\n`);
    });
    this.socket.on('data', (chunk) => this.read(chunk));
    this.socket.on('drain', () => {
      this.blocked = false;
      this.pump();
    });
    this.socket.on('error', () => this.closed('Could not connect to the window'));
    this.socket.on('close', () => this.closed());
  }

  /** Lines that did not reach the window because it was behind. */
  get dropped(): number {
    return this.total;
  }

  write(chunk: Buffer): void {
    if (this.state === 'lost' || this.state === 'done' || !chunk.length) return;
    if (this.dropping) {
      if (this.held > this.limits.queueBytes / 2) return this.drop(chunk);
      if (!this.atLineStart) {
        // Resume with a whole line: the rest of the one being dropped goes with it.
        const end = chunk.indexOf(NEWLINE);
        if (end < 0) return;
        this.drop(chunk.subarray(0, end + 1));
        chunk = chunk.subarray(end + 1);
      }
      this.dropping = false;
      this.tellDropped();
      if (!chunk.length) return;
    } else if (this.held + chunk.length + CHUNK_COST > this.limits.queueBytes) {
      this.dropping = true;
      return this.drop(chunk);
    }
    this.atLineStart = chunk[chunk.length - 1] === NEWLINE;
    this.send({ header: pipeHeader(PIPE_DATA, chunk.length), output: chunk });
    this.pump();
  }

  /**
   * Send what is left and say why the output ended. Resolves once the window has it all, with false when it stopped
   * taking it first.
   */
  finish(how: PipeEnd, limits: Pick<LinkLimits, 'stallMs' | 'finishMs'> = this.limits): Promise<boolean> {
    if (this.state === 'lost' || this.state === 'done') return Promise.resolve(true);
    // A last line without a newline is a line too.
    if (this.dropping && !this.atLineStart) this.count(1);
    this.tellDropped();
    this.send({ header: pipeHeader(PIPE_END, PIPE_ENDS.indexOf(how)) });
    this.pump();
    return new Promise((resolve) => {
      const giveUp = () => {
        for (const { output } of [...this.sending, ...this.queue]) if (output) this.count(countLines(output));
        resolve(false);
        this.close('done');
      };
      this.finishing = {
        done: () => resolve(true),
        stall: setTimeout(giveUp, limits.stallMs),
        all: setTimeout(giveUp, limits.finishMs),
      };
    });
  }

  private drop(chunk: Buffer): void {
    this.count(countLines(chunk));
    this.atLineStart = chunk[chunk.length - 1] === NEWLINE;
  }

  private count(lines: number): void {
    this.untold += lines;
    this.total += lines;
  }

  private tellDropped(): void {
    if (this.untold) this.send({ header: pipeHeader(PIPE_DROPPED, this.untold) });
    this.untold = 0;
  }

  private send(frame: Frame): void {
    this.queue.push(frame);
    this.held += cost(frame);
  }

  private pump(): void {
    if (this.state !== 'open' || this.blocked) return;
    let next = 0;
    this.socket.cork();
    while (next < this.queue.length && !this.blocked) {
      const frame = this.queue[next++];
      this.sending.add(frame);
      const sent = () => {
        this.sending.delete(frame);
        this.held -= cost(frame);
        this.finishing?.stall.refresh();
      };
      if (frame.output) this.socket.write(frame.header);
      this.blocked = !this.socket.write(frame.output ?? frame.header, sent);
    }
    this.socket.uncork();
    this.queue = next < this.queue.length ? this.queue.slice(next) : [];
  }

  private read(chunk: Buffer): void {
    if (this.state === 'lost' || this.state === 'done') return;
    this.reply += chunk.toString('latin1');
    for (let end = this.reply.indexOf('\n'); end >= 0; end = this.reply.indexOf('\n')) {
      const line = Buffer.from(this.reply.slice(0, end), 'latin1').toString('utf8');
      this.reply = this.reply.slice(end + 1);
      this.answered(line);
    }
    if (this.reply.length > MAX_PIPE_LINE_BYTES) this.lose('The window sent an unreadable reply');
  }

  private answered(line: string): void {
    if (this.state !== 'connecting' && this.state !== 'open') return;
    let reply: { ok?: unknown; error?: unknown; busy?: unknown; stopped?: unknown } | undefined;
    try {
      reply = JSON.parse(line) as typeof reply;
    } catch {
      /* said below */
    }
    if (reply?.stopped === true) this.lose('It was stopped in the Logs panel');
    else if (typeof reply?.error === 'string') this.lose(plain(reply.error));
    else if (reply?.busy === true && this.state === 'open') this.finishing?.stall.refresh();
    else if (reply?.ok === true && this.state === 'connecting') {
      clearTimeout(this.answer);
      this.state = 'open';
      this.finishing?.stall.refresh();
      this.pump();
    } else this.lose('The window sent an unreadable reply');
  }

  private closed(unopened = 'The window closed the connection'): void {
    // Once everything was sent, the window closing the connection says it has it all.
    if (this.finishing && this.state === 'open' && !this.queue.length && !this.sending.size) this.close('done');
    else this.lose(this.state === 'connecting' ? unopened : 'Its window closed');
  }

  private lose(reason: string): void {
    if (this.state === 'lost' || this.state === 'done') return;
    this.close('lost');
    this.onLost(reason);
  }

  private close(state: 'lost' | 'done'): void {
    this.state = state;
    clearTimeout(this.answer);
    this.queue = [];
    this.sending.clear();
    this.held = 0;
    this.socket.destroy();
    if (!this.finishing) return;
    clearTimeout(this.finishing.stall);
    clearTimeout(this.finishing.all);
    this.finishing.done();
  }
}
