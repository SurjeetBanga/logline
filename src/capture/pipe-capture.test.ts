import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LogStore } from '../core/log-store';
import type { Settings } from '../core/settings';
import { Ingestion } from './ingestion';
import { PipeCapture, pipeName, pipeSourceId } from './pipe-capture';
import { RuntimeState } from './runtime-state';
import { SessionRegistry } from './session-registry';

function setup(settings: Record<string, unknown> = {}) {
  const config: Settings = { get: <T>(key: string, fallback: T) => (settings[key] as T) ?? fallback };
  const store = new LogStore(1000, 1024 * 1024);
  const registry = new SessionRegistry();
  const disk: string[] = [];
  const state = new RuntimeState(() => undefined);
  const capture = new PipeCapture(config, registry, new Ingestion(store, (raw) => disk.push(raw)), state);
  const record = (id: string) => registry.records.get(id)!;
  return { capture, store, registry, disk, state, record };
}
const text = (value: string) => Buffer.from(value);

test('piped output is read as any other capture: ANSI, JSON, joined traces, and containers', () => {
  const { capture, store, record, disk } = setup();
  const run = capture.open({ name: 'api', cwd: '/work/api' }, () => undefined);
  assert.equal(capture.active, 1);
  assert.equal(run.write(text('\u001b[32mlisten')), 0, 'a line is taken once it is whole');
  assert.equal(run.write(text('ing\u001b[0m\n{"level":"warn","msg":"slow"}\n')), 2);
  run.write(text('TypeError: x is not a function\n    at a (/srv/a.js:1:2)\n    at b (/srv/b.js:3:4)\n'));
  run.write(text('db-1  | ready\nlast words, no newline'));
  run.end('ended');
  const events = store.all();
  assert.deepEqual(
    events.map((event) => [event.server, event.message]),
    [
      ['api', 'listening'],
      ['api', 'slow'],
      ['api', 'TypeError: x is not a function'],
      ['db', 'ready'],
      ['api', 'last words, no newline'],
    ],
  );
  assert.equal(events[1].isJson, true);
  assert.equal(events[1].level, 'warn');
  assert.match(events[2].raw!, /at b \(\/srv\/b\.js:3:4\)$/);
  assert.equal(events[2].level, 'error', 'the level comes from the text, as standard error is mixed in');
  assert.deepEqual([...new Set(events.map((event) => event.stream))], ['pipe']);
  assert.equal(events[3].serverId, 'pipe:api::db');
  assert.equal(disk.length, 5);

  const done = record(run.id);
  assert.deepEqual(
    [done.serverId, done.server, done.status, done.exitReason, done.cwd, done.events],
    ['pipe:api', 'api', 'exited', 'output ended', '/work/api', 5],
  );
  assert.deepEqual([done.captureStatus, done.captureComplete, done.exitCode], ['complete', true, undefined]);
  assert.equal(done.command, undefined, 'a run carries nothing Logline could run again');
  assert.equal(done.owned, false);
  assert.equal(capture.active, 0);
  assert.equal(run.write(text('late\n')), 0);
  run.dropped(3);
  run.end('lost');
  assert.equal(done.exitReason, 'output ended', 'a run ends once');
});

test('dropped lines are counted in the run, and what surrounds them is not glued together', () => {
  const { capture, store, record } = setup();
  const run = capture.open({ name: 'noisy' }, () => undefined);
  run.write(text('one\nhalf a li'));
  run.dropped(1200);
  run.dropped(0);
  run.write(text('two\n'));
  run.dropped(1);
  run.end('interrupted');
  assert.deepEqual(
    store.all().map((event) => [event.message, event.truncated]),
    [
      ['one', false],
      ['half a li', true],
      ['two', false],
    ],
  );
  const done = record(run.id);
  assert.equal(done.exitReason, `interrupted, ${(1201).toLocaleString()} lines left out`);
  assert.match(done.captureReason!, /could not keep up/);
  assert.deepEqual([done.captureStatus, done.captureComplete], ['interrupted', false]);
});

test('a line longer than the limit is cut, whatever arrives', () => {
  const { capture, store } = setup({ maxLineLength: 1024 });
  const run = capture.open({ name: 'x' }, () => undefined);
  for (let i = 0; i < 100; i++) run.write(text('a'.repeat(1000)));
  assert.equal(run.write(text('\nnext\n')), 2);
  run.end('ended');
  const [long, next] = store.all();
  assert.deepEqual([long.raw?.length, long.truncated, next.message], [1024, true, 'next']);
});

test('stopping one, a source, or all tells the connection; shutdown keeps the last partial line', () => {
  const { capture, record, store } = setup();
  const stopped: string[] = [];
  const open = (name: string) => capture.open({ name }, () => stopped.push(name));
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(open);
  capture.stopSessionById(a.id);
  capture.stopServer('pipe:b');
  assert.deepEqual(stopped, ['a', 'b']);
  assert.equal(record(a.id).exitReason, 'stopped in Logline');
  capture.stop();
  assert.deepEqual(stopped, ['a', 'b', 'c', 'd']);
  assert.equal(capture.active, 0);
  for (const run of [b, c, d]) assert.equal(record(run.id).status, 'exited');
  const last = open('e');
  last.write(text('unfinished'));
  capture.dispose();
  assert.equal(record(last.id).exitReason, 'window closed');
  assert.equal(store.all().at(-1)?.message, 'unfinished');
});

test('a name is shown as plain text, and cannot pass for a container of another source', () => {
  assert.equal(pipeName('  api\n server\t1 '), 'api server 1');
  assert.equal(pipeName('\u001b[31mred\u001b[0m\u0007\u202e'), 'red');
  assert.equal(pipeName('\u0000 \n'), 'Command line');
  assert.equal(Array.from(pipeName('🙂'.repeat(500))).length, 80);
  assert.equal(pipeSourceId('api::db:::x'), 'pipe:api:db:x');
  const { capture, record } = setup();
  const run = capture.open({ name: 'x', cwd: `/w\n${'y'.repeat(5000)}` }, () => undefined);
  assert.equal(record(run.id).cwd?.length, 1000);
  assert.doesNotMatch(record(run.id).cwd!, /\n/);
});

test('finished runs are forgotten past the registry’s limit', () => {
  const { capture, registry } = setup();
  for (let i = 0; i < 150; i++) capture.open({ name: `n${i}` }, () => undefined).end('ended');
  assert.equal(registry.records.size, 100);
});
