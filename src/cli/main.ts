import { basename, resolve } from 'node:path';
import { pipesDirectory } from '../protocol/pipe';
import { readArguments, USAGE } from './arguments';
import { findWindow, plain } from './find-window';
import { Pipe } from './pipe';

// Filled in from package.json when the build bundles this file into out/pipe.js.
declare const LOGLINE_VERSION: string;

const say = (text: string) => process.stderr.write(`logline: ${text}\n`);

/** The window, or why there is none; whatever goes wrong here, the input is still passed through. */
function choose(cwd: string, folder?: string): ReturnType<typeof findWindow> {
  try {
    return findWindow(pipesDirectory(), cwd, folder);
  } catch (error) {
    return { error: `Could not look for a window (${plain(String(error))})` };
  }
}

/** The current folder; one that was deleted has none. */
function currentFolder(): string {
  try {
    return process.cwd();
  } catch {
    return process.env.PWD || '/';
  }
}

async function main(): Promise<number> {
  // Nobody is left to read a notice once its terminal closed.
  process.stderr.on('error', () => undefined);
  const options = readArguments(process.argv.slice(2));
  if ('error' in options) {
    say(`${options.error} See logline --help.`);
    return 2;
  }
  if (options.help || options.version) {
    const text = options.help ? USAGE : `${LOGLINE_VERSION}\n`;
    return new Promise((done) => process.stdout.write(text, () => done(0)));
  }
  if (process.stdin.isTTY) {
    say('Nothing is piped in. Try: npm run dev 2>&1 | logline --name api');
    return 2;
  }
  const cwd = currentFolder();
  const pipe = new Pipe({
    input: process.stdin,
    output: process.stdout,
    say,
    window: choose(cwd, options.folder),
    name: options.name ?? basename(resolve(cwd, options.folder ?? '')),
    cwd,
  });
  process.on('SIGINT', () => pipe.interrupt());
  process.on('SIGTERM', () => pipe.terminate(143));
  process.on('SIGHUP', () => pipe.terminate(129));
  return pipe.done;
}

void main().then((code) => process.exit(code));
