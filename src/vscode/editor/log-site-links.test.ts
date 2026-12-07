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

test('Investigate on an open event hands its error, its search, and its source to the investigator', async (t) => {
  const controller = setup(t);
  const asked: { target: Record<string, unknown>; from: unknown }[] = [];
  controller.investigator = {
    investigate: async (target: Record<string, unknown>, _agent: unknown, from: unknown) => {
      asked.push({ target, from });
      return undefined;
    },
    schedule() {},
  } as unknown as NonNullable<typeof controller.investigator>;
  controller.store.add({
    level: 'error',
    id: 1,
    serverId: 'api',
    message: 'payment 4812 failed: card declined\n    at charge (src/payments.ts:42:7)',
  });
  await controller.investigateEvent(1);
  assert.equal(asked.length, 1);
  const [{ target, from }] = asked;
  assert.equal(from, 'inspector');
  assert.equal(target.eventId, 1);
  assert.equal(target.serverId, 'api');
  assert.equal(target.message, 'payment 4812 failed: card declined', 'the first line names the error');
  assert.match(String(target.query), /payment/);
  assert.doesNotMatch(String(target.query), /4812/, 'ids are masked so later occurrences match');
  assert.equal(target.ci, undefined);

  await controller.investigateEvent(1, 'level:error service:api', 'analyze');
  assert.equal(asked[1].target.query, 'level:error service:api', 'a group from Analyze brings its own search');
  assert.equal(asked[1].from, 'analyze');

  await controller.investigateEvent(99);
  assert.equal(asked.length, 2, 'an event no longer retained is not handed over');
});

test('Investigate on a test that failed in CI names the test, where it is written, and the run', async (t) => {
  const controller = setup(t);
  const asked: Record<string, unknown>[] = [];
  controller.investigator = {
    investigate: async (target: Record<string, unknown>) => void asked.push(target),
    schedule() {},
  } as unknown as NonNullable<typeof controller.investigator>;
  controller.store.add({
    level: 'error',
    id: 1,
    serverId: 'conn:ci',
    message: 'Test failed: cart adds items',
    fields: {
      kind: 'test-failure',
      test: 'cart adds items',
      file: 'src/cart.test.ts',
      line: 12,
      run: 4812,
      job: 'build',
    },
  });
  await controller.investigateEvent(1);
  assert.equal(asked[0].query, 'kind:test-failure test:"cart adds items"');
  assert.equal(asked[0].location, 'src/cart.test.ts:12');
  assert.equal(asked[0].ci, 'CI #4812 · build');
});

test('Break here and Break on matching logs say so in a host without debugging', async (t) => {
  const controller = setup(t);
  controller.store.add({ level: 'error', id: 1, serverId: 'api', message: 'boom' });
  await controller.breakOnEvent(1);
  await controller.breakOnQuery('level:error', []);
  assert.deepEqual(fake.messages.info.filter((message) => /Log breakpoints need/.test(message)).length, 2);
});
