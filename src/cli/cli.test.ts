import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { before, test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { PipeCapture } from '../capture/pipe-capture';
import { Ingestion } from '../capture/ingestion';
import { RuntimeState } from '../capture/runtime-state';
import { SessionRegistry } from '../capture/session-registry';
import { LogStore } from '../core/log-store';
import type { BridgeWindow } from '../protocol/agent-bridge';
import { PipeFrames, pipesDirectory, type PipeEnd } from '../protocol/pipe';
import { AgentBridge } from '../vscode/agent/agent-bridge';
import { PipeListener } from '../vscode/pipe/pipe-listener';
import { readArguments } from './arguments';
import { findWindow, plain } from './find-window';
import { Pipe } from './pipe';
import { WindowLink, type LinkLimits } from './window-link';

const LIMITS: LinkLimits = { queueBytes: 16 * 1024 * 1024, connectMs: 2000, stallMs: 1000, finishMs: 3000 };
let program: string;

before(async () => {
  // The program as `npm run compile` bundles it, so what is tested is what is installed.
  const root = resolve(__dirname, '..', '..');
  const { pipeOptions } = (await import(pathToFileURL(join(root, 'scripts', 'pipe-bundle.mjs')).href)) as {
    pipeOptions(version: string): object;
  };
  const { build } = (await import('esbuild')) as { build(options: object): Promise<unknown> };
  program = join(mkdtempSync(join(tmpdir(), 'logline-cli-')), 'pipe.js');
  await build({ ...pipeOptions('1.2.3'), absWorkingDir: root, outfile: program, logLevel: 'error' });
});

/** A window that takes piped logs: the real listener and capture, in a home folder of the test's own. */
async function editor(t: TestContext, folder?: string) {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'logline-home-')));
  const project = folder ?? join(home, 'api');
  mkdirSync(join(project, 'src'), { recursive: true });
  const store = new LogStore(200_000, 200 * 1024 * 1024);
  const registry = new SessionRegistry();
  const capture = new PipeCapture(
    { get: (_key, fallback) => fallback },
    registry,
    new Ingestion(store, () => undefined),
    new RuntimeState(() => undefined),
  );
  const listener = new PipeListener({
    capture,
    folders: () => [project],
    name: () => 'api',
    directory: pipesDirectory(home),
  });
  await listener.start();
  t.after(() => listener.stop());
  const records = () => [...registry.records.values()];
  return { home, project, store, capture, listener, records };
}

function start(home: string, cwd: string, args: string[] = []) {
  const child = spawn(process.execPath, [program, ...args], {
    cwd,
    env: { ...process.env, HOME: home, USERPROFILE: home },
  });
  const out: Buffer[] = [];
  let err = '';
  child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
  child.stderr.on('data', (chunk) => (err += String(chunk)));
  child.stdin.on('error', () => undefined);
  const exit = new Promise<number | null>((done) => child.on('close', (code) => done(code)));
  return { child, exit, out: () => Buffer.concat(out), err: () => err };
}
async function until(condition: () => boolean, what = 'the condition') {
  for (let i = 0; i < 1000 && !condition(); i++) await new Promise((done) => setTimeout(done, 10));
  assert.ok(condition(), `waited too long for ${what}`);
}
/** Bytes that are not text, with every value there is. */
const binary = Buffer.from(Array.from({ length: 1024 }, (_, i) => (i * 7) % 256));

test('the bundled program sends its input to the window that has the folder open, and prints it unchanged', async (t) => {
  const { home, project, store, records } = await editor(t);
  const { child, exit, out, err } = start(home, join(project, 'src'), ['--name', 'api']);
  const first = '\u001b[32mready\u001b[0m\n{"level":"error","msg":"boom"}\r\n';
  child.stdin.write(first);
  // Shown as it is written, not when the program ends.
  await until(() => store.total === 2, 'the first lines');
  assert.deepEqual([out().toString(), records()[0].status], [first, 'running']);
  const rest = Buffer.concat([Buffer.from('Error: no\n    at f (/a.js:1:1)\n'), binary, Buffer.from('\ntail')]);
  child.stdin.end(rest);
  assert.equal(await exit, 0);
  assert.deepEqual(out(), Buffer.concat([Buffer.from(first), rest]));
  assert.equal(err(), '');
  const [run] = records();
  assert.deepEqual(
    [run.serverId, run.server, run.exitReason, run.captureComplete, run.cwd],
    ['pipe:api', 'api', 'output ended', true, join(project, 'src')],
  );
  const messages = store.all().map((event) => event.message);
  assert.deepEqual(messages.slice(0, 3), ['ready', 'boom', 'Error: no']);
  assert.equal(messages.at(-1), 'tail');
});

test('a large file arrives whole, without --name under the folder’s name', async (t) => {
  const { home, project, store, records } = await editor(t);
  const { child, exit, out, err } = start(home, project);
  const text = Array.from({ length: 40_000 }, (_, i) => `line ${i} ${'x'.repeat(60)}\n`).join('');
  child.stdin.end(text);
  assert.equal(await exit, 0);
  assert.equal(out().toString(), text);
  assert.equal(err(), '');
  assert.equal(records()[0].server, 'api');
  assert.equal(store.total, 40_000);
  assert.equal(store.all().at(-1)?.message?.slice(0, 10), 'line 39999');
});

test('with no window, or one with other folders, it says so once and passes everything through', async (t) => {
  const empty = mkdtempSync(join(tmpdir(), 'logline-empty-'));
  const { home, records, project } = await editor(t);
  for (const [from, reason] of [
    [empty, /No editor window is taking piped logs/],
    [home, /No window has .* open \(api\)\..*--folder/],
  ] as const) {
    const { child, exit, out, err } = start(from, empty);
    child.stdin.write(binary);
    child.stdin.end(binary);
    assert.equal(await exit, 0);
    assert.deepEqual(out(), Buffer.concat([binary, binary]));
    assert.match(err(), reason);
    assert.match(err(), /still printed here\.\n$/);
    assert.equal(err().trim().split('\n').length, 1);
  }
  assert.equal(records().length, 0);
  // Named, the window is found from anywhere.
  const { child, exit, err } = start(home, empty, ['--folder', project]);
  child.stdin.end('x\n');
  assert.equal(await exit, 0);
  assert.deepEqual([err(), records()[0].server], ['', 'api']);
});

test('a window that closes midway, or stops the run, is said once while the input goes on', async (t) => {
  const { home, project, listener, capture, records } = await editor(t);
  const stopped = start(home, project, ['--name', 'one']);
  const closed = start(home, project, ['--name', 'two']);
  for (const { child } of [stopped, closed]) child.stdin.write('before\n');
  await until(() => records().filter((run) => run.events === 1).length === 2, 'both runs');
  capture.stopServer('pipe:one');
  await until(() => stopped.err() !== '', 'the notice');
  await listener.stop();
  await until(() => closed.err() !== '', 'the notice');
  for (const { child, exit, out } of [stopped, closed]) {
    child.stdin.write('after\n');
    child.stdin.end(binary);
    assert.equal(await exit, 0);
    assert.deepEqual(out(), Buffer.concat([Buffer.from('before\nafter\n'), binary]));
  }
  assert.equal(
    stopped.err(),
    'logline: Not sending to the Logs panel: It was stopped in the Logs panel. The output is still printed here.\n',
  );
  assert.equal(
    closed.err(),
    'logline: Not sending to the Logs panel: Its window closed. The output is still printed here.\n',
  );
});

test(
  'Ctrl+C lets the piped program finish what it says; a second one, or SIGTERM, ends at once',
  {
    skip: process.platform === 'win32' && 'Windows has no signals to send to another process',
  },
  async (t) => {
    const { home, project, records, store } = await editor(t);
    const begin = async (name: string) => {
      const run = start(home, project, ['--name', name]);
      run.child.stdin.write('up\n');
      await until(() => records().some((record) => record.server === name && record.events === 1), name);
      return { ...run, record: () => records().find((record) => record.server === name)! };
    };
    const polite = await begin('polite');
    polite.child.kill('SIGINT');
    await new Promise((done) => setTimeout(done, 50));
    polite.child.stdin.end('shutting down\n');
    assert.equal(await polite.exit, 130);
    assert.equal(polite.out().toString(), 'up\nshutting down\n');
    assert.equal(polite.record().exitReason, 'interrupted');
    assert.equal(store.all().at(-1)?.message, 'shutting down');

    const twice = await begin('twice');
    twice.child.kill('SIGINT');
    await new Promise((done) => setTimeout(done, 50));
    twice.child.kill('SIGINT');
    assert.equal(await twice.exit, 130);
    assert.equal(twice.record().exitReason, 'interrupted');

    const told = await begin('told');
    told.child.kill('SIGTERM');
    assert.equal(await told.exit, 143);

    const killed = await begin('killed');
    killed.child.kill('SIGKILL');
    await until(() => killed.record().status === 'exited', 'the lost run');
    assert.equal(killed.record().exitReason, 'connection lost');
    assert.deepEqual([polite.err(), twice.err(), told.err()], ['', '', '']);
  },
);

test('when the program reading its output closes, it ends quietly', async (t) => {
  const { home, project, records } = await editor(t);
  const { child, exit, err } = start(home, project);
  child.stdin.write('one\n');
  await until(() => records()[0]?.events === 1, 'the first line');
  child.stdout.destroy();
  const feed = setInterval(() => child.stdin.write('more\n'), 5);
  t.after(() => clearInterval(feed));
  assert.equal(await exit, 0);
  assert.equal(err(), '');
  await until(() => records()[0].status === 'exited', 'the end');
  assert.equal(records()[0].exitReason, 'its reader closed');
});

test('help, version, and a wrong option answer without a window', () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [program, ...args], { input: 'x', encoding: 'utf8' });
  assert.match(run('--help').stdout, /^Usage: .*logline/);
  assert.equal(run('--version').stdout, '1.2.3\n');
  const wrong = run('--nam', 'x');
  assert.equal(wrong.status, 2);
  assert.match(wrong.stderr, /^logline: Unknown option '--nam'.* See logline --help\.\n$/);
});

test('options are read in both forms, and a missing value is an error', () => {
  assert.deepEqual(
    { ...readArguments(['--name', 'api', '--folder=/w']) },
    {
      name: 'api',
      folder: '/w',
      help: false,
      version: false,
    },
  );
  for (const argv of [['--name'], ['--folder', ''], ['stray'], ['--name', '--folder']])
    assert.ok('error' in readArguments(argv), argv.join(' '));
});

test('the window is the one whose folder is closest, seen through links, of this version', () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'logline-find-')));
  const directory = join(root, 'pipes');
  for (const folder of [directory, join(root, 'mono', 'api'), join(root, 'else')])
    mkdirSync(folder, { recursive: true });
  if (process.platform !== 'win32') symlinkSync(join(root, 'mono'), join(root, 'link'));
  const write = (pid: number, folders: unknown[], more: object = {}) =>
    writeFileSync(
      join(directory, `${pid}.json`),
      JSON.stringify({ version: 1, pid, port: 1, token: 't', folders, name: `w${pid}\u001b[31m`, ...more }),
    );
  const find = (cwd: string, folder?: string) => {
    const found = findWindow(directory, cwd, folder, () => true);
    return 'window' in found ? found.window.pid : found.error;
  };
  write(1, []);
  assert.equal(find(root), 1, 'the only window, with no folder open');
  assert.match(String(find(root, root)), /No window has/, 'but not when a folder was asked for');
  write(2, [join(root, process.platform === 'win32' ? 'mono' : 'link')]);
  write(3, [join(root, 'mono', 'api'), 7]);
  assert.equal(find(join(root, 'mono')), 2);
  assert.equal(find(join(root, 'mono', 'api')), 3);
  assert.equal(find(root, join(root, 'mono', 'api')), 3);
  assert.doesNotMatch(String(find(join(root, 'else'))), /\u001b/, 'names are printed as plain text');
  write(3, [join(root, 'mono', 'api')], { version: 2 });
  assert.match(String(find(join(root, 'mono', 'api'))), /another version of Logline/);
  assert.equal(plain('a\u0007\nb'), 'a b');
});

/** A stand-in for a window, to say what the real one would not. */
async function fakeWindow(t: TestContext, onSocket: (socket: Socket) => void): Promise<BridgeWindow> {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    onSocket(socket);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  return { version: 1, pid: process.pid, port, token: 't', folders: [], name: 'fake' };
}

test('a window that refuses, answers nonsense, or never answers fails clearly and never hangs', async (t) => {
  const lost = async (onSocket: (socket: Socket) => void, limits: Partial<LinkLimits> = {}) => {
    const window = await fakeWindow(t, onSocket);
    return new Promise<string>(
      (done) => new WindowLink(window, { name: 'x', cwd: '/' }, done, { ...LIMITS, ...limits }),
    );
  };
  assert.equal(await lost((socket) => socket.end('{"error":"Not\\u001b[31m now."}\n')), 'Not[31m now.');
  assert.match(await lost((socket) => socket.write('HTTP/1.1 400\r\n')), /unreadable reply/);
  assert.match(await lost((socket) => socket.write('{"welcome":2}\n')), /unreadable reply/);
  assert.match(await lost((socket) => socket.write('x'.repeat(40_000))), /unreadable reply/);
  assert.match(await lost((socket) => socket.destroy()), /closed the connection|could not connect/i);
  assert.match(await lost(() => undefined, { connectMs: 40 }), /did not answer/);
  const gone = await new Promise<string>(
    (done) => new WindowLink({ port: 1 } as BridgeWindow, { name: 'x', cwd: '/' }, done, LIMITS),
  );
  assert.match(gone, /Could not connect/);

  // The agent bridge, whose older versions know nothing of pipes, answers too.
  const directory = join(mkdtempSync(join(tmpdir(), 'logline-agents-')), 'agents');
  const bridge = new AgentBridge({ run: async () => '{}', folders: () => [], name: () => 'x', directory });
  await bridge.start();
  t.after(() => bridge.stop());
  const agents = JSON.parse(readFileSync(join(directory, `${process.pid}.json`), 'utf8')) as BridgeWindow;
  assert.match(
    await new Promise((done) => new WindowLink(agents, { name: 'x', cwd: '/' }, done, LIMITS)),
    /named no tool/,
  );
});

test('a window that stops reading holds nothing up: whole lines are dropped, counted, and told', async (t) => {
  let resume: (() => void) | undefined;
  const seen: { text: string; dropped: number; ended?: PipeEnd } = { text: '', dropped: 0 };
  const window = await fakeWindow(t, (socket) => {
    socket.write('{"ok":true}\n');
    socket.pause();
    let greeted = false;
    const frames = new PipeFrames({
      data: (chunk) => (seen.text += chunk.toString()),
      dropped: (lines) => {
        seen.dropped += lines;
        seen.text += '|';
      },
      end: (how) => {
        seen.ended = how;
        socket.end();
      },
    });
    socket.on('data', (chunk) => {
      const from = greeted ? 0 : chunk.indexOf(10) + 1;
      greeted = true;
      frames.write(chunk.subarray(from));
    });
    socket.pause();
    resume = () => socket.resume();
  });
  const input = new PassThrough();
  let printed = 0;
  const output = new Writable({
    write(chunk: Buffer, _encoding, done) {
      printed += chunk.length;
      done();
    },
  });
  const said: string[] = [];
  const pipe = new Pipe({
    input,
    output,
    say: (text) => said.push(text),
    window: { window },
    name: 'x',
    cwd: '/',
    limits: { ...LIMITS, queueBytes: 256 * 1024, stallMs: 2000 },
  });
  await until(() => resume !== undefined, 'the connection');
  // Lines of 100 bytes in chunks that cut them, far more than the queue and the system's buffers hold.
  const total = 200_000;
  const text = Array.from({ length: total }, (_, i) => String(i).padStart(99, '.') + '\n').join('');
  const started = Date.now();
  for (let at = 0; at < text.length; at += 65_537) {
    input.write(text.slice(at, at + 65_537));
    await new Promise((done) => setImmediate(done));
  }
  await until(() => printed === text.length, 'the output');
  assert.ok(Date.now() - started < 5000, 'the output did not wait for the window');
  resume!();
  await until(() => seen.text.length > 0);
  await new Promise((done) => setTimeout(done, 100));
  input.end('the last line\nand one more');
  assert.equal(await pipe.done, 0);
  assert.equal(seen.ended, 'ended');
  assert.match(seen.text, /\|the last line\nand one more$/, 'it goes on at the start of a line');
  const [head] = seen.text.split('|');
  const whole = head.split('\n').length - 1;
  assert.ok(whole > 0 && whole < total);
  assert.equal(seen.dropped, total - whole, 'each line is either sent or counted');
  assert.ok(text.startsWith(head));
  assert.deepEqual(said, [
    `${seen.dropped.toLocaleString()} lines did not reach the Logs panel, because the window could not keep up.`,
  ]);
});

test('a window that freezes is not waited for once the input ends', async (t) => {
  const window = await fakeWindow(t, (socket) => {
    socket.write('{"ok":true}\n');
    socket.pause();
  });
  const run = async (text: string) => {
    const input = new PassThrough();
    const said: string[] = [];
    const pipe = new Pipe({
      input,
      output: new PassThrough().resume(),
      say: (line) => said.push(line),
      window: { window },
      name: 'x',
      cwd: '/',
      limits: { ...LIMITS, stallMs: 100 },
    });
    // In pieces, as a pipe gives it: Windows takes one write of any size whole, and then nothing was left unsent.
    for (let at = 0; at < text.length; at += 65_536) input.write(text.slice(at, at + 65_536));
    input.end();
    assert.equal(await pipe.done, 0);
    return said.join();
  };
  assert.match(await run('one\n'), /stopped answering/);
  assert.match(await run('x\n'.repeat(4_000_000)), /lines did not reach the Logs panel/);
});

test('a window that says it is still reading is waited for', async (t) => {
  const window = await fakeWindow(t, (socket) => {
    socket.write('{"ok":true}\n');
    socket.resume();
    const busy = setInterval(() => socket.write('{"busy":true}\n'), 20);
    setTimeout(() => {
      clearInterval(busy);
      socket.end();
    }, 500);
  });
  const link = new WindowLink(window, { name: 'x', cwd: '/' }, assert.fail, { ...LIMITS, stallMs: 200 });
  link.write(Buffer.from('one\n'));
  assert.equal(await link.finish('ended'), true);
  assert.equal(link.dropped, 0);
});

test('output that cannot be written is an error, unless its reader closed', async () => {
  const run = async (code: string) => {
    const input = new PassThrough();
    const said: string[] = [];
    const output = new Writable({
      write: (_chunk, _encoding, done) => done(Object.assign(new Error('disk full'), { code })),
    });
    const pipe = new Pipe({
      input,
      output,
      say: (line) => said.push(line),
      window: { error: 'none' },
      name: 'x',
      cwd: '/',
    });
    input.write('x');
    return [await pipe.done, said.length];
  };
  assert.deepEqual(await run('ENOSPC'), [1, 2]);
  assert.deepEqual(await run('EPIPE'), [0, 1]);
});

test('a reader that is slow holds the input back rather than filling memory', async () => {
  const input = new PassThrough();
  let release!: () => void;
  const output = new Writable({ highWaterMark: 10, write: (_chunk, _encoding, done) => void (release = done) });
  const pipe = new Pipe({ input, output, say: () => undefined, window: { error: 'none' }, name: 'x', cwd: '/' });
  input.write('x'.repeat(20));
  await new Promise((done) => setImmediate(done));
  assert.equal(input.isPaused(), true);
  release();
  output._write = (_chunk, _encoding, done) => done();
  await new Promise((done) => setImmediate(done));
  assert.equal(input.isPaused(), false);
  input.end();
  assert.equal(await pipe.done, 0);
});
