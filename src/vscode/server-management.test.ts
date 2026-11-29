import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeVscode } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

const fake = fakeVscode();
let picks: number[] = [];
let inputs: string[] = [];
fake.prompts.pick = (items) => items[picks.shift()!];
fake.prompts.input = () => inputs.shift();
const { manageServers } = withVscode(fake.vscode, () => require('./servers') as typeof import('./servers'));

/** The servers saved for this workspace. */
let servers: unknown[] = [];
async function manage() {
  fake.settings.set('logline.servers', servers, 'workspace');
  await manageServers();
  servers = fake.settings.get('logline.servers') as unknown[];
}

test('editing and deleting duplicate server labels targets only the selected entry', async () => {
  servers = [
    { id: 'api', label: 'Server', command: 'api' },
    { id: 'worker', label: 'Server', command: 'worker' },
    null,
  ];
  picks = [2];
  inputs = ['Worker', 'new-worker'];
  await manage();
  assert.deepEqual(servers[0], { id: 'api', label: 'Server', command: 'api' });
  assert.deepEqual(servers[1], { id: 'worker', label: 'Worker', command: 'new-worker' });
  assert.equal(servers[2], null, 'unrelated malformed entries are preserved');
  servers[1] = { id: 'worker', label: 'Server', command: 'worker' };
  picks = [3, 1];
  await manage();
  assert.deepEqual(servers, [{ id: 'api', label: 'Server', command: 'api' }, null]);
});

test('server management adds a unique saved server and leaves cancelled input unchanged', async () => {
  servers = [{ id: 'api', label: 'API', command: 'npm start' }];
  picks = [0];
  inputs = ['API', 'npm run api'];
  await manage();
  assert.deepEqual(servers[1], { id: 'api-2', label: 'API', command: 'npm run api' });
  const before = [...servers];
  picks = [0];
  inputs = ['Cancelled'];
  await manage();
  assert.deepEqual(servers, before);
});
