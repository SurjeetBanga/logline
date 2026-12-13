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

test('a search can open Analyze on its result, with the next snapshot, once', async (t) => {
  const controller = setup(t);
  await controller.showQuery('level:error', 'analysis');
  const first = controller.snapshot({ type: 'snapshot', limit: 50 } as any);
  assert.deepEqual([first.applyQuery, first.openView], ['level:error', 'analysis']);
  assert.equal(controller.snapshot({ type: 'snapshot', limit: 50 } as any).openView, undefined, 'once');
  await controller.showQuery('level:warn');
  assert.equal(controller.snapshot({ type: 'snapshot', limit: 50 } as any).openView, undefined, 'only when asked');
});

test('a search and a source can carry the name the search box shows them by', async (t) => {
  const controller = setup(t);
  const snapshot = () => controller.snapshot({ type: 'snapshot', limit: 50 } as any);
  await controller.showQuery('id:9', undefined, 'Error: boom');
  const first = snapshot();
  assert.deepEqual([first.applyQuery, first.applyName], ['id:9', 'Error: boom']);
  await controller.showQuery('id:9');
  assert.equal(snapshot().applyName, undefined);
  await controller.showSource('dev', undefined, 'id:9', 'Error: boom');
  const named = snapshot();
  assert.deepEqual([named.applySource, named.applyQuery, named.applyName], ['dev', 'id:9', 'Error: boom']);
  await controller.showSource('dev');
  assert.equal(snapshot().applyName, undefined);
});

test('a request for one Logs view is left for it, and one for none is taken by the first', async (t) => {
  const controller = setup(t);
  const shown: string[] = [];
  let target: 'panel' | 'side' | 'editor' = 'side';
  controller.surfaces = { target: () => target, show: async (id: any) => void shown.push(id) } as any;
  const snapshot = (surface?: 'panel' | 'side' | 'editor') =>
    controller.snapshot({ type: 'snapshot', limit: 50 } as any, surface);

  await controller.applySearch('s1');
  assert.deepEqual(shown, ['side']);
  assert.equal(snapshot('panel').applySearch, undefined, 'the panel’s snapshot leaves it');
  assert.equal(snapshot('editor').applySearch, undefined);
  assert.equal(snapshot('side').applySearch, 's1', 'the side bar takes it');
  assert.equal(snapshot('side').applySearch, undefined, 'once');

  target = 'editor';
  await controller.applySearch('s2');
  assert.equal(snapshot().applySearch, 's2', 'a snapshot of no named view takes it');
  await controller.applySearch('s3');
  assert.equal(snapshot('editor').applySearch, 's3');
});

test('the Connection form is shown in the Logs view that requests go to', async () => {
  const { PanelRequests } = withVscode(
    fake.vscode,
    () => require('./panel-requests') as typeof import('./panel-requests'),
  );
  const shown: string[] = [];
  const sent: unknown[] = [];
  const requests = new PanelRequests({
    notifications: { send: (message: unknown) => void sent.push(message) },
    surfaces: { target: () => 'editor', show: async (id: any) => void shown.push(id) },
  } as any);
  const open = { session: 1, title: 'Add' };
  await requests.showConnectionForm(open, true);
  assert.deepEqual(shown, ['editor']);
  assert.deepEqual(sent, [{ type: 'update' }]);
  assert.equal(requests.take('panel').openConnectionForm, undefined);
  assert.equal(requests.take('editor').openConnectionForm, open);
  await requests.showConnectionForm(open, false);
  assert.deepEqual(shown, ['editor'], 'without focus nothing is shown');
  assert.equal(requests.take('panel').openConnectionForm, open, 'nothing named a view');
});

test('the Share panel opens in the panel with the next snapshot, once', async (t) => {
  const controller = setup(t);
  await controller.requests.openShare();
  assert.equal(controller.snapshot({ type: 'snapshot', limit: 50 } as any).openShare, true);
  assert.equal(controller.snapshot({ type: 'snapshot', limit: 50 } as any).openShare, undefined);
});
