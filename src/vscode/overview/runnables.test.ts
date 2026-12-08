import assert from 'node:assert/strict';
import test from 'node:test';
import { fakeVscode } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

const files = new Map<string, string>();
const fake = fakeVscode({
  workspace: {
    fs: {
      // Keyed by the URI's path, which has forward slashes on every platform.
      readFile: async (uri: { path: string }) => {
        const text = files.get(uri.path);
        if (text === undefined) throw new Error('missing');
        return new TextEncoder().encode(text);
      },
      stat: async (uri: { path: string }) => {
        if (!files.has(uri.path)) throw new Error('missing');
        return {};
      },
    },
  },
} as any);
const { folderRunnables, serverRunnables } = withVscode(
  fake.vscode,
  () => require('./runnables') as typeof import('./runnables'),
);

const folder = { uri: fake.vscode.Uri.file('/ws/app'), name: 'app', index: 0 } as any;
/** The folder's own path, as the platform writes it: what commands run in. */
const app: string = folder.uri.fsPath;

test('serverRunnables lists saved servers with their folder, env, and Settings as the file', () => {
  const found = serverRunnables(
    [
      { id: 'api', label: 'API', command: 'node api.js', cwd: '${workspaceFolder}/api', env: { PORT: '1', BAD: 2 } },
      { id: 'web', label: 'Web', command: 'vite' },
      { id: 'api', label: 'Dup', command: 'x' },
      { label: 'No id', command: 'x' },
    ],
    '/ws',
  );
  assert.deepEqual(found, [
    {
      id: 'api',
      name: 'API',
      origin: 'server',
      file: 'Settings',
      command: 'node api.js',
      detail: 'node api.js',
      cwd: '/ws/api',
      env: { PORT: '1' },
    },
    { id: 'web', name: 'Web', origin: 'server', file: 'Settings', command: 'vite', detail: 'vite', cwd: '/ws' },
  ]);
  assert.deepEqual(serverRunnables('nope', '/ws'), []);
});

test('folderRunnables reads scripts with the lockfile manager, launch configurations, tasks, and compose services', async () => {
  files.clear();
  files.set('/ws/app/package.json', JSON.stringify({ scripts: { dev: 'vite', predev: 'x', 'my test': 'jest' } }));
  files.set('/ws/app/pnpm-lock.yaml', '');
  files.set('/ws/app/compose.yaml', 'services:\n  db:\n    image: pg\n  cache:\n    image: redis\n');
  files.set('/ws/app/docker-compose.yml', 'services:\n  ignored:\n    image: x\n');
  fake.settings.clear();
  fake.settings.set('launch.configurations', [{ name: 'Api' }]);
  fake.settings.set('tasks.tasks', [
    { label: 'build', type: 'shell', command: 'make', args: ['all', 'a b'], options: { cwd: '/ws/other' } },
    { label: 'chain', type: 'shell', command: 'x', dependsOn: 'build' },
  ]);
  const found = await folderRunnables(folder, 'app/');
  assert.deepEqual(
    found.map((item) => [item.id, item.origin, item.file, item.command, item.cwd]),
    [
      ['run:npm:app:dev', 'npm', 'app/package.json', 'pnpm dev', app],
      ['run:npm:app:my test', 'npm', 'app/package.json', 'pnpm "my test"', app],
      ['debug:Api', 'launch', 'app/launch.json', undefined, app],
      ['run:task:app:build', 'task', 'app/tasks.json', 'make all "a b"', '/ws/other'],
      ['run:compose:app:db', 'compose', 'app/compose.yaml', 'docker compose -f compose.yaml up db', app],
      ['run:compose:app:cache', 'compose', 'app/compose.yaml', 'docker compose -f compose.yaml up cache', app],
    ],
  );
});

test('folderRunnables finds nothing in a folder with none of the files', async () => {
  files.clear();
  fake.settings.clear();
  assert.deepEqual(await folderRunnables(folder, ''), []);
});

test('folderRunnables uses npm without a lockfile and the compose file that exists', async () => {
  files.clear();
  fake.settings.clear();
  files.set('/ws/app/package.json', '{"scripts":{"start":"node ."}}');
  files.set('/ws/app/docker-compose.yaml', 'services:\n  web:\n    image: x\n');
  const found = await folderRunnables(folder, '');
  assert.deepEqual(
    found.map((item) => [item.command, item.file]),
    [
      ['npm run start', 'package.json'],
      ['docker compose -f docker-compose.yaml up web', 'docker-compose.yaml'],
    ],
  );
});
