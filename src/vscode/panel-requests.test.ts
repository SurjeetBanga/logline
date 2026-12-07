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

test('Suggest a feature and Vote on what’s next open in the panel with the next snapshot, saying whether they can be sent', async (t) => {
  const controller = setup(t);
  controller.usage = { enabled: false, record() {} } as any;
  await controller.openFeedback('vote');
  assert.deepEqual(controller.snapshot({ type: 'snapshot', limit: 50 } as any).openFeedback, {
    mode: 'vote',
    sendable: false,
  });
  assert.equal(controller.snapshot({ type: 'snapshot', limit: 50 } as any).openFeedback, undefined, 'once');
  controller.usage = { enabled: true, record() {} } as any;
  await controller.openFeedback('suggest');
  assert.deepEqual(controller.snapshot({ type: 'snapshot', limit: 50 } as any).openFeedback, {
    mode: 'suggest',
    sendable: true,
  });
});

test('About Logline opens in the panel with the next snapshot, once', async (t) => {
  const controller = setup(t);
  const info = { version: '1.20.0', editor: 'Visual Studio Code 1.99.0', system: 'Darwin arm64 25.0.0' };
  await controller.openAbout(info);
  assert.deepEqual(controller.snapshot({ type: 'snapshot', limit: 50 } as any).openAbout, info);
  assert.equal(
    controller.snapshot({ type: 'snapshot', limit: 50 } as any).openAbout,
    undefined,
    'a later snapshot does not open it again',
  );
});

test('a saved search chosen in the overview opens in the panel with the next snapshot, once', async (t) => {
  const controller = setup(t);
  await controller.applySearch('s1');
  assert.equal(controller.snapshot({ type: 'snapshot', limit: 50 } as any).applySearch, 's1');
  assert.equal(controller.snapshot({ type: 'snapshot', limit: 50 } as any).applySearch, undefined, 'once');
});
