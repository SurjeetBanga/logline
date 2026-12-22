import type { Readable, Writable } from 'node:stream';
import type { BridgeWindow } from '../protocol/agent-bridge';
import type { PipeEnd } from '../protocol/pipe';
import { LINK_LIMITS, WindowLink, type LinkLimits } from './window-link';

export interface PipeOptions {
  input: Readable;
  output: Writable;
  /** Say something to the user, away from the output. */
  say(text: string): void;
  /** The window to send to, or why there is none. */
  window: { window: BridgeWindow } | { error: string };
  name: string;
  cwd: string;
  limits?: LinkLimits;
}

/** How long a signal that ends this program waits for what is on its way to the window. */
const HURRY = { stallMs: 200, finishMs: 500 };

/**
 * Copies input to output byte for byte, and a copy of it to a window. Only the output can hold the input up, as it
 * would in any pipeline; what happens to the window never does.
 */
export class Pipe {
  /** Resolves with the exit code once everything was printed, and sent as far as the window takes it. */
  readonly done: Promise<number>;
  private resolve!: (code: number) => void;
  private readonly link?: WindowLink;
  private ending = false;
  private interrupts = 0;

  constructor(private readonly options: PipeOptions) {
    this.done = new Promise((resolve) => (this.resolve = resolve));
    const { input, output, window, name, cwd } = options;
    if ('error' in window) this.lost(window.error);
    else
      this.link = new WindowLink(
        window.window,
        { name, cwd },
        (reason) => this.lost(reason),
        options.limits ?? LINK_LIMITS,
      );
    input.on('data', (chunk: Buffer) => {
      if (this.ending) return;
      if (!output.write(chunk)) {
        input.pause();
        output.once('drain', () => input.resume());
      }
      this.link?.write(chunk);
    });
    input.on('end', () => void this.end('ended'));
    // A terminal or a device that goes away reads as an error; there is no more input either way.
    input.on('error', () => void this.end('ended'));
    output.on('error', (error: NodeJS.ErrnoException) => {
      // The program reading the output, such as `head`, has all it wants: stop, so the one writing it can.
      if (error.code !== 'EPIPE') options.say(`Could not write the output: ${error.message}`);
      void this.end('output_closed', error.code === 'EPIPE' ? 0 : 1);
    });
  }

  /**
   * Ctrl+C reaches every program of the pipeline. The one writing the input still has its last lines to say, so the
   * first only notes that it was interrupted, and the end of the input ends this program; a second one does at once.
   */
  interrupt(): void {
    if (++this.interrupts > 1 || this.ending) void this.end('interrupted', 130, true);
  }

  /** A signal that asks this program to end, such as its terminal closing. */
  terminate(code: number): void {
    void this.end('interrupted', code, true);
  }

  private lost(reason: string): void {
    this.options.say(`Not sending to the Logs panel: ${reason.replace(/\.$/, '')}. The output is still printed here.`);
  }

  private async end(how: PipeEnd, code?: number, hurry = false): Promise<void> {
    if (this.ending) {
      // Asked again while waiting for the window: stop waiting.
      if (hurry) this.resolve(code ?? 0);
      return;
    }
    this.ending = true;
    const { input, output, say } = this.options;
    if (how !== 'ended') input.destroy();
    const interrupted = this.interrupts > 0;
    const printed = how === 'output_closed' || hurry ? Promise.resolve() : flushed(output);
    const sent = (await this.link?.finish(interrupted ? 'interrupted' : how, hurry ? HURRY : undefined)) ?? true;
    const dropped = this.link?.dropped ?? 0;
    if (dropped)
      say(
        `${dropped.toLocaleString()} line${dropped === 1 ? '' : 's'} did not reach the Logs panel, because the window could not keep up.`,
      );
    else if (!sent) say('The window stopped answering, so the last lines may be missing from the Logs panel.');
    await printed;
    this.resolve(code ?? (interrupted ? 130 : 0));
  }
}

/** Resolves once everything written was taken, or can no longer be. */
function flushed(output: Writable): Promise<void> {
  return new Promise((resolve) => {
    output.once('error', () => resolve());
    output.write('', () => resolve());
  });
}
