import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { PipeRunEnd } from '../../capture/pipe-capture';
import type { BridgeWindow } from '../../protocol/agent-bridge';
import { PIPE_DATA, PIPE_DROPPED, PIPE_END, pipeHeader } from '../../protocol/pipe';
import { AgentBridge } from '../agent/agent-bridge';
import { Pace, PipeListener, type PipeLimits } from './pipe-listener';

interface FakeRun {
  source: { name: string; cwd?: string };
  text: string;
  dropped: number;
  ended?: PipeRunEnd;
  stop(): void;
}

async function listen(t: TestContext, limits?: Partial<PipeLimits>) {
  const runs: FakeRun[] = [];
  const directory = join(mkdtempSync(join(tmpdir(), 'logline-pipe-')), 'pipes');
  const listener = new PipeListener({
    capture: {
      open: (source, stopped) => {
        const run: FakeRun = { source, text: '', dropped: 0, stop: stopped };
        runs.push(run);
        return {
          id: String(runs.length),
          write: (chunk) => {
            run.text += chunk.toString();
            return chunk.toString().split('\n').length - 1;
          },
          dropped: (lines) => void (run.dropped += lines),
          end: (how) => void (run.ended ??= how),
        };
      },
    },
    folders: () => ['/work/api'],
    name: () => 'api',
    directory,
    limits,
  });
  await listener.start();
  t.after(() => listener.stop());
  const file = join(directory, `${process.pid}.json`);
  return { listener, runs, directory, file, window: JSON.parse(readFileSync(file, 'utf8')) as BridgeWindow };
}

/** A client that writes what it is told and collects what it hears until the window closes the connection. */
function client(port: number, first?: string | Uint8Array) {
  const socket = connect({ host: '127.0.0.1', port });
  let heard = '';
  socket.on('data', (chunk) => (heard += chunk.toString()));
  socket.on('error', () => undefined);
  if (first) socket.write(first);
  const closed = new Promise<string>((resolve) => socket.on('close', () => resolve(heard)));
  return { socket, closed, heard: () => heard };
}
async function until(condition: () => boolean) {
  for (let i = 0; i < 400 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(condition(), 'timed out');
}
const hello = (window: BridgeWindow, extra: object = {}) =>
  `${JSON.stringify({ pipe: 1, token: window.token, name: 'api', cwd: '/work/api', ...extra })}\n`;
const data = (text: string) => Buffer.concat([pipeHeader(PIPE_DATA, Buffer.byteLength(text)), Buffer.from(text)]);

test('a connection with the token is a run: its output, what was dropped, and how it ended', async (t) => {
  const { window, runs, file, directory, listener } = await listen(t);
  assert.deepEqual([window.version, window.folders, window.name], [1, ['/work/api'], 'api']);
  if (process.platform !== 'win32') {
    assert.equal(statSync(file).mode & 0o777, 0o600, 'only the user can read the token');
    assert.equal(statSync(directory).mode & 0o777, 0o700);
  }
  // Everything in one write: the frames after the first line are not lost.
  const { closed } = client(
    window.port,
    Buffer.concat([
      Buffer.from(hello(window)),
      data('one\ntwo\n'),
      pipeHeader(PIPE_DROPPED, 7),
      data('three'),
      pipeHeader(PIPE_END, 0),
    ]),
  );
  assert.equal(await closed, '{"ok":true}\n', 'it is told nothing but that it may send');
  assert.deepEqual(
    runs.map(({ stop: _stop, ...run }) => run),
    [{ source: { name: 'api', cwd: '/work/api' }, text: 'one\ntwo\nthree', dropped: 7, ended: 'ended' }],
  );
  await listener.stop();
  assert.deepEqual(readdirSync(directory), [], 'a closed window removes its file');
  assert.equal(listener.listening, false);
});

test('anything else is refused with a reason and opens no run', async (t) => {
  const { window, runs } = await listen(t);
  const refused = async (line: string) =>
    (JSON.parse(await client(window.port, line).closed) as { error: string }).error;
  assert.match(await refused('GET / HTTP/1.1\r\n\r\n'), /only takes logs/);
  assert.match(await refused('null\n'), /only takes logs/);
  assert.match(await refused(hello({ ...window, token: 'f'.repeat(64) })), /did not accept the token/);
  assert.match(await refused(`${JSON.stringify({ pipe: 1, name: 'x' })}\n`), /did not accept the token/);
  assert.match(await refused(hello(window, { pipe: 2 })), /another version of Logline/);
  assert.equal(await client(window.port, 'x'.repeat(40_000)).closed, '', 'a first line without an end is cut off');
  assert.equal(runs.length, 0);
});

test('the pipe and the agent bridge do not take each other’s token, and neither does the other’s work', async (t) => {
  const { window, runs } = await listen(t);
  const directory = join(mkdtempSync(join(tmpdir(), 'logline-agents-')), 'agents');
  const calls: string[] = [];
  const bridge = new AgentBridge({
    run: async (tool) => (calls.push(tool), '{}'),
    folders: () => ['/work/api'],
    name: () => 'api',
    directory,
  });
  await bridge.start();
  t.after(() => bridge.stop());
  const agents = JSON.parse(readFileSync(join(directory, `${process.pid}.json`), 'utf8')) as BridgeWindow;
  assert.notEqual(agents.token, window.token);
  const call = (token: string) => `${JSON.stringify({ token, tool: 'logline_search_logs', input: {} })}\n`;
  assert.match(await client(agents.port, call(window.token)).closed, /did not accept the token/);
  assert.match(await client(window.port, call(window.token)).closed, /only takes logs/, 'no tool runs on this port');
  assert.match(await client(window.port, hello({ ...window, token: agents.token })).closed, /did not accept the token/);
  // A pipe sent to the bridge, even with the bridge's own token, is not taken for logs or for a tool.
  assert.match(await client(agents.port, hello(agents)).closed, /named no tool/);
  assert.deepEqual([calls, runs], [[], []]);
});

test('a killed command, one that breaks the protocol, and a silent connection all end', async (t) => {
  const { window, runs } = await listen(t, { helloMs: 60 });
  const killed = client(window.port, Buffer.concat([Buffer.from(hello(window)), data('half')]));
  await until(() => runs[0]?.text === 'half');
  killed.socket.destroy();
  await until(() => runs[0].ended === 'lost');

  const broken = client(window.port, Buffer.concat([Buffer.from(hello(window)), Buffer.from('not a frame')]));
  assert.match(await broken.closed, /could not read what was sent/);
  assert.equal(runs[1].ended, 'lost');

  assert.equal(await client(window.port).closed, '', 'a connection that says nothing is closed');
});

test('stopping a run says so to its command, whose later output is thrown away', async (t) => {
  const { window, runs } = await listen(t);
  const { socket, closed, heard } = client(window.port, hello(window));
  await until(() => heard().includes('ok'));
  runs[0].stop();
  socket.write(data('later\n'));
  assert.equal(await closed, '{"ok":true}\n{"stopped":true}\n');
  assert.equal(runs[0].text, '');
});

test('connections, runs at once, and runs a minute are limited', async (t) => {
  const { window, runs } = await listen(t, { runs: 1, connections: 2 });
  const first = client(window.port, hello(window));
  await until(() => first.heard().includes('ok'));
  assert.match(await client(window.port, hello(window)).closed, /as many piped commands as it can/);
  const second = client(window.port);
  await until(() => second.socket.readyState === 'open');
  assert.equal(await client(window.port, hello(window)).closed, '', 'one connection too many is not even read');
  second.socket.destroy();
  first.socket.destroy();
  await until(() => runs[0].ended === 'lost');

  const busy = await listen(t, { runsPerMinute: 2 });
  const finish = Buffer.concat([Buffer.from(hello(busy.window)), pipeHeader(PIPE_END, 0)]);
  for (let i = 0; i < 2; i++) assert.match(await client(busy.window.port, finish).closed, /ok/);
  assert.match(await client(busy.window.port, finish).closed, /as many piped commands/);
  assert.equal(busy.runs.length, 2);
});

test('output faster than the pace is read more slowly, and none of it is lost', async (t) => {
  let now = 10_000;
  const pace = new Pace({ linesPerSecond: 100, bytesPerSecond: 1000 }, () => now);
  assert.equal(pace.take(100, 0), 0, 'a second’s worth may come at once');
  assert.equal(pace.take(50, 0), 500);
  now += 500;
  assert.equal(pace.take(0, 1000), 1000, 'bytes count as well as lines');
  now += 60_000;
  assert.equal(pace.take(1, 1), 0, 'and time that passed is not saved up beyond that second');

  const { window, runs } = await listen(t, { linesPerSecond: 50_000 });
  const lines = 'x\n'.repeat(100_000);
  const started = Date.now();
  const { closed } = client(
    window.port,
    Buffer.concat([Buffer.from(hello(window)), data(lines), pipeHeader(PIPE_END, 0)]),
  );
  assert.match(await closed, /^\{"ok":true\}\n(\{"busy":true\}\n)+$/, 'the command is told it is waited for');
  assert.equal(runs[0].text.length, lines.length);
  assert.ok(Date.now() - started >= 100, 'it waited');
});
