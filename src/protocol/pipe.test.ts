import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  MAX_PIPE_FRAME_BYTES,
  PIPE_DATA,
  PIPE_DROPPED,
  PIPE_END,
  PipeFrames,
  pipeHeader,
  pipesToLogline,
} from './pipe';
import { discoverWindows, enclosingWindow } from './windows';

function reader() {
  const seen: unknown[] = [];
  let data = '';
  const frames = new PipeFrames({
    data: (chunk) => (data += chunk.toString('latin1')),
    dropped: (lines) => seen.push(lines),
    end: (how) => seen.push(how),
  });
  return { frames, seen, data: () => data };
}

test('frames are read the same however the stream is cut', () => {
  // A length of 10 puts a newline byte in the header.
  const stream = Buffer.concat([
    pipeHeader(PIPE_DATA, 10),
    Buffer.from('one\ntwo\nth'),
    pipeHeader(PIPE_DATA, 0),
    pipeHeader(PIPE_DROPPED, 5_000_000_000),
    pipeHeader(PIPE_DATA, 4),
    Buffer.from([0, 255, 10, 1]),
    pipeHeader(PIPE_END, 1),
    Buffer.from('ignored'),
  ]);
  for (const size of [1, 2, 3, 7, stream.length]) {
    const { frames, seen, data } = reader();
    for (let at = 0; at < stream.length; at += size)
      assert.equal(frames.write(Buffer.from(stream.subarray(at, at + size))), true);
    assert.equal(data(), 'one\ntwo\nth\u0000\u00ff\n\u0001');
    assert.deepEqual(seen, [0xffffffff, 'interrupted']);
  }
});

test('what is not a frame is refused, and nothing after it is read', () => {
  for (const header of [pipeHeader(9, 0), pipeHeader(PIPE_END, 7), pipeHeader(PIPE_DATA, MAX_PIPE_FRAME_BYTES + 1)]) {
    const { frames, seen, data } = reader();
    assert.equal(frames.write(header), false);
    assert.equal(frames.write(pipeHeader(PIPE_END, 0)), true);
    assert.deepEqual([seen, data()], [[], '']);
  }
});

test('discovery keeps windows of any version that run, and skips files that name none', () => {
  const directory = mkdtempSync(join(tmpdir(), 'logline-windows-'));
  const window = { version: 1, pid: 1, port: 2, token: 't', folders: ['/a'], name: 'a' };
  const files: Record<string, unknown> = {
    'a.json': window,
    'newer.json': { ...window, version: 9 },
    'dead.json': { ...window, pid: 2 },
    'text.json': 'x',
    'null.json': null,
    'a.txt': window,
  };
  for (const [name, value] of Object.entries(files)) writeFileSync(join(directory, name), JSON.stringify(value));
  const found = discoverWindows(directory, (pid) => pid === 1);
  assert.deepEqual(new Set(found.map((one) => one.version)), new Set([1, 9]));
  assert.equal(found.length, 2);
  assert.deepEqual(discoverWindows(join(directory, 'missing')), []);
});

test('the closest folder wins, with Windows paths compared without case', () => {
  const outer = { folders: ['/work'] };
  const inner = { folders: ['/other', '/work/api'] };
  assert.equal(enclosingWindow([outer, inner], '/work/api/src', 'linux'), inner);
  assert.equal(enclosingWindow([outer, inner], '/work/apis', 'linux'), outer);
  assert.equal(enclosingWindow([inner], '/work', 'linux'), undefined);
  const drive = { folders: ['c:\\Work'] };
  assert.equal(enclosingWindow([drive], 'C:\\work\\api', 'win32'), drive);
});

test('a command line is known to go through logline only when all of it does', () => {
  for (const line of [
    'npm run dev 2>&1 | logline --name api',
    'npm run dev |& logline',
    'npm run dev 2>&1|logline | grep error',
    'npm run dev 2>&1 | grep -v health 2>/dev/null | logline',
    'npm start *>&1 | ~/.logline/bin/logline',
    'npm start 2>&1 | C:\\Users\\a\\.logline\\bin\\logline.cmd --name api',
  ])
    assert.ok(pipesToLogline(line), line);
  for (const line of [
    'npm run dev',
    // Its errors stay on the terminal.
    'npm run dev | logline --name api',
    'npm run dev | cat 2>&1 | logline',
    'npm run dev 2>&1 | grep -v health | logline',
    'logline --help',
    'npm run build && npm start 2>&1 | logline',
    'npm run build; npm start 2>&1 | logline',
    'npm start || echo failed 2>&1 | logline',
    'npm start 2>&1 | logline-viewer',
    'echo "logline"',
  ])
    assert.equal(pipesToLogline(line), false, line);
});
