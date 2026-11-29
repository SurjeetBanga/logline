import assert from 'node:assert/strict';
import test from 'node:test';
import { fakeContext, fakeVscode } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

const fake = fakeVscode();
const { LogsController } = withVscode(
  fake.vscode,
  () => require('../logs-controller') as typeof import('../logs-controller'),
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

test('secrets in output that no statement accounts for are found once, and found again after a clear', async (t) => {
  const controller = setup(t);
  // Built at runtime: secret-shaped literals are refused by push protection.
  const token = ['Bearer', 'x'.repeat(24)].join(' ');
  controller.store.add({ level: 'info', id: 1, serverId: 'api', message: `calling upstream with ${token}` });
  const first = controller.unclaimedSensitive();
  assert.equal(first.more, false);
  assert.equal(first.findings.length, 1);
  assert.doesNotMatch(JSON.stringify(first.findings), /x{24}/, 'only a masked preview is kept');
  assert.equal(controller.unclaimedSensitive().version, first.version, 'nothing new, nothing rescanned');

  controller.clear();
  assert.equal(controller.unclaimedSensitive().findings.length, 0);
  controller.store.add({ level: 'info', id: 2, serverId: 'api', message: `retry with ${token}` });
  assert.equal(controller.unclaimedSensitive().findings.length, 1);
});
