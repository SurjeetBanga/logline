import { homedir } from 'node:os';
import { join } from 'node:path';
import { loglineHome } from './agent-bridge';

/**
 * How the `logline` command sends a program's output to the Logs panel. A window that takes piped logs listens on
 * 127.0.0.1 and writes a discovery file like the agent bridge's, but in a folder of its own, with a port and a token
 * of its own: the token here only adds logs, and the bridge's only runs the agent tools.
 *
 * The command sends one JSON line (`PipeHello`) and waits for one back (`PipeReply`). Then it sends frames: a type
 * byte and a 32-bit number, which for output is the length of the bytes that follow. After that the window says only
 * `{"busy":true}` when it reads more slowly than output arrives, and `{"stopped":true}` when its user stops the run,
 * and it closes the connection once it has taken the last frame.
 */
export const PIPE_VERSION = 1;
/** What either side says when the other speaks another version. */
export const PIPE_VERSION_MISMATCH =
  'The window runs another version of Logline than this command. Update Logline in every editor, reload the window, and run Logline: Set Up the Command-Line Pipe again.';

/** The command's first line. */
export interface PipeHello {
  /** The version of this protocol the command speaks. */
  pipe: number;
  token: string;
  /** What to call the source. */
  name: string;
  /** Where the command runs. */
  cwd: string;
}

/** What a window says back: that it takes the output, why it does not, that it is behind, or that its user stopped the run. */
export type PipeReply = { ok: true } | { error: string } | { busy: true } | { stopped: true };

/** Largest first line a window reads, and largest line the command reads back. */
export const MAX_PIPE_LINE_BYTES = 16 * 1024;

/** Discovery files of the windows that take piped logs. */
export function pipesDirectory(home = homedir()): string {
  return join(loglineHome(home), 'pipes');
}
/** The command's program, run by the launchers under the editor's own runtime. */
export function pipeScriptPath(home = homedir()): string {
  return join(loglineHome(home), 'pipe.js');
}
/** The folder of launchers a user adds to PATH. */
export function pipeBinDirectory(home = homedir()): string {
  return join(loglineHome(home), 'bin');
}

const LOGLINE_COMMAND = /^\s*(?:[^\s|]*[\\/])?logline(?:\.cmd)?(?=\s|$)/i;
/** Errors sent somewhere of their own, such as `2>&1`, `&>file`, or PowerShell's `*>&1`. */
const ERRORS_SENT = /(?:^|\s)[2&*]>/;

/**
 * Whether all that a command line prints goes through the `logline` command. A line of several commands does not:
 * the others print what the pipe never sees. Nor does a pipeline whose errors stay on the terminal, as they do
 * unless each command before `logline` sends them on with `2>&1` or `|&`.
 */
export function pipesToLogline(commandLine: string): boolean {
  if (/;|&&|\|\||[\r\n]/.test(commandLine)) return false;
  const [first, ...rest] = commandLine.split('|');
  let errorsSent = ERRORS_SENT.test(first);
  for (const part of rest) {
    const both = part.startsWith('&');
    if (!errorsSent && !both) return false;
    const command = both ? part.slice(1) : part;
    if (LOGLINE_COMMAND.test(command)) return true;
    errorsSent = ERRORS_SENT.test(command);
  }
  return false;
}

/** Frame types: output, how many lines were dropped at this point, and the end, whose number says why. */
export const PIPE_DATA = 1;
export const PIPE_DROPPED = 2;
export const PIPE_END = 3;
const HEADER_BYTES = 5;
/** Largest output frame; a read from a pipe is far smaller. */
export const MAX_PIPE_FRAME_BYTES = 8 * 1024 * 1024;

/** Why the command stopped sending, by the number in its last frame. */
export const PIPE_ENDS = ['ended', 'interrupted', 'output_closed'] as const;
export type PipeEnd = (typeof PIPE_ENDS)[number];

/** A frame's header, which is the whole frame unless it is output. */
export function pipeHeader(type: number, value: number): Buffer {
  const header = Buffer.allocUnsafe(HEADER_BYTES);
  header[0] = type;
  header.writeUInt32BE(Math.min(value, 0xffffffff), 1);
  return header;
}

export interface PipeFrameHandler {
  data(chunk: Buffer): void;
  dropped(lines: number): void;
  end(how: PipeEnd): void;
}

/** Reads frames from chunks cut anywhere, passing output on as it comes rather than holding a frame. */
export class PipeFrames {
  private readonly header = Buffer.alloc(HEADER_BYTES);
  private filled = 0;
  private left = 0;
  private done = false;

  constructor(private readonly handler: PipeFrameHandler) {}

  /** False when what arrived is not a frame; nothing after it can be read. */
  write(chunk: Buffer): boolean {
    let at = 0;
    while (at < chunk.length && !this.done) {
      if (this.left) {
        const size = Math.min(this.left, chunk.length - at);
        this.left -= size;
        this.handler.data(chunk.subarray(at, at + size));
        at += size;
        continue;
      }
      const size = Math.min(HEADER_BYTES - this.filled, chunk.length - at);
      chunk.copy(this.header, this.filled, at, at + size);
      this.filled += size;
      at += size;
      if (this.filled < HEADER_BYTES) break;
      this.filled = 0;
      const value = this.header.readUInt32BE(1);
      if (this.header[0] === PIPE_DATA && value <= MAX_PIPE_FRAME_BYTES) this.left = value;
      else if (this.header[0] === PIPE_DROPPED) this.handler.dropped(value);
      else if (this.header[0] === PIPE_END && value < PIPE_ENDS.length) {
        this.done = true;
        this.handler.end(PIPE_ENDS[value]);
      } else {
        this.done = true;
        return false;
      }
    }
    return true;
  }
}
