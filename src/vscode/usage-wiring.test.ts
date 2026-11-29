import assert from 'node:assert/strict';
import test from 'node:test';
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
  assert.deepEqual(kinds, ['terminal', 'compose', 'command', 'otlp', 'connection', 'debug']);
});
