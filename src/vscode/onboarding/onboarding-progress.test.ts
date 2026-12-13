import assert from 'node:assert/strict';
import test from 'node:test';
import { FakeMemento, fakeContext, fakeVscode } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

const fake = fakeVscode();
const { LogsController } = withVscode(
  fake.vscode,
  () => require('../logs-controller') as typeof import('../logs-controller'),
);

test('the guide’s steps stay done once done, and Show me reaches the panel with the next snapshot', async (t) => {
  const saved = new Map<string, unknown>();
  const controller = new LogsController(fakeContext({ globalState: new FakeMemento(saved) }));
  t.after(() => controller.dispose());
  assert.deepEqual(controller.guideProgress(), { captured: false, searched: false, shared: false });
  controller.store.add({ level: 'info', id: 1, serverId: 'api', sessionId: 'a', message: 'one' });
  controller.snapshot({ type: 'snapshot', query: 'level:error' });
  controller.agentAccess.shareAll();
  assert.deepEqual(controller.guideProgress(), { captured: true, searched: true, shared: true });
  controller.clear();
  assert.deepEqual(
    controller.guideProgress(),
    { captured: true, searched: true, shared: true },
    'clearing logs or stopping sharing does not undo a step',
  );

  await controller.reveal('connectionRun', 'sourceRail');
  assert.deepEqual(controller.snapshot({ type: 'snapshot' }).reveal, {
    target: 'connectionRun',
    fallback: 'sourceRail',
  });
  assert.equal(controller.snapshot({ type: 'snapshot' }).reveal, undefined, 'applied once');
});

test('only a fresh install is welcomed, once, and a tour request reaches the panel with the next snapshot', async (t) => {
  const make = (saved: Map<string, unknown>) => {
    const controller = new LogsController(fakeContext({ globalState: new FakeMemento(saved) }));
    t.after(() => controller.dispose());
    return controller;
  };
  const fresh = new Map<string, unknown>();
  const first = make(fresh);
  assert.equal(first.firstRun(), true);
  first.welcomed();
  assert.equal(first.firstRun(), true, 'a panel rebuilt in the window that welcomed carries the first run on');
  assert.equal(make(fresh).firstRun(), false, 'a later window is not welcomed');
  assert.equal(
    make(new Map<string, unknown>([['logline.guide.lastSeenVersion', '1.15.0']])).firstRun(),
    false,
    'an upgrade is not welcomed',
  );
  assert.equal(
    make(
      new Map<string, unknown>([
        ['logline.usage.id', 'id'],
        ['logline.usage.state', {}],
        ['logline.rating', {}],
        ['logline.feedbackPrompt', {}],
        ['logline.update', {}],
      ]),
    ).firstRun(),
    true,
    'what Logline stores by itself on a start does not hide the welcome',
  );

  await first.startTour();
  assert.equal(first.snapshot({ type: 'snapshot' }).startTour, true);
  assert.equal(first.snapshot({ type: 'snapshot' }).startTour, undefined, 'applied once');
});
