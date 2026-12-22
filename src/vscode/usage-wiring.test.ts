import assert from 'node:assert/strict';
import test from 'node:test';
import { compileParsers } from '../core/text-parsers';
import { fakeContext, fakeVscode } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

const fake = fakeVscode();
const { LogsController } = withVscode(
  fake.vscode,
  () => require('./logs-controller') as typeof import('./logs-controller'),
);

function setup(t: { after(fn: () => Promise<void>): void }) {
  fake.messages.clear();
  fake.settings.clear();
  // Terminal capture is on by default on this machine; these windows start with it turned off.
  fake.settings.set('logline.captureTerminals', false);
  fake.prompts.clear();
  const controller = new LogsController(fakeContext());
  t.after(() => controller.dispose());
  return controller;
}

test('each new run reports its kind of capture once, by kind only', (t) => {
  const controller = setup(t);
  const kinds: string[] = [];
  controller.usage = { capture: (kind: string) => kinds.push(kind) } as any;
  const run = (id: string, serverId: string, sourceKind?: string) =>
    controller.registry.records.set(id, { id, serverId, sourceKind, status: 'running', startedAt: 0 } as any);
  run('1', 'terminal:zsh', 'terminal');
  run('1', 'terminal:zsh', 'terminal');
  run('2', 'compose:/repo/compose.yaml', 'process');
  run('3', 'custom');
  run('4', 'otel:api', 'otel');
  run('5', 'conn:prod', 'remote');
  run('6', 'debug:1', 'debug');
  run('7', 'docker:api', 'process');
  run('8', 'k8s:dev/default/pod/api-1', 'process');
  run('9', 'pipe:my-app', 'process');
  assert.deepEqual(kinds, [
    'terminal',
    'compose',
    'command',
    'otlp',
    'connection',
    'debug',
    'docker',
    'kubernetes',
    'pipe',
  ]);
});

test('the summary says what read plain-text lines, never by a rule’s own name', (t) => {
  const controller = setup(t);
  const { parsers } = compileParsers([{ name: 'acme-billing', pattern: '^BILL (?<amount>\\d+)$' }]);
  controller.ingestion.setParsers(parsers);
  const capture = (line: string, extra = {}) =>
    controller.ingestion.accept(line, 'stdout', { serverId: 'api', server: 'api', sessionId: 'run', ...extra });
  capture('BILL 12');
  capture('127.0.0.1 - - [10/Oct/2026:13:55:36 +0000] "GET /orders HTTP/1.1" 500 2326');
  capture('level=info msg="cart loaded" items=2');
  capture('just some words');
  capture('more words');
  capture('{"level":"info","msg":"cart loaded"}');
  capture('dropped by a source that keeps only JSON', { jsonOnly: true });
  controller.ingestion.commit(controller.ingestion.create('a line Logline wrote itself', 'task'));
  const summary = controller.usageSummary();
  assert.deepEqual(summary.lineFormats!(), { rule: 1, access: 1, logfmt: 1, none: 2 });
  assert.deepEqual(summary.otlpProtocols!(), []);
  assert.equal(typeof summary.sourceMapsUsed!(), 'number');
});

test('saving a session for a teammate is counted, and nothing about it', (t) => {
  const controller = setup(t);
  const recorded: unknown[][] = [];
  controller.usage = { record: (...event: unknown[]) => recorded.push(event) } as any;
  controller.transfer.session!.saved!();
  assert.deepEqual(recorded, [['exported_session']]);
  controller.usage = undefined;
  assert.equal(controller.transfer.session!.saved, undefined);
});
