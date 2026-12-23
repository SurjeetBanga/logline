import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import type * as vscode from 'vscode';
import { normalizeConnections } from '../../core/connections/connections';
import { fakeVscode, Uri } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

let git: { isActive: boolean; activate?: () => Promise<unknown>; exports?: unknown } | undefined;
const fake = fakeVscode({
  extensions: { getExtension: (id: string) => (id === 'vscode.git' ? git : undefined) as never },
});
Object.assign(fake.vscode.workspace, {
  fs: { stat: (uri: vscode.Uri) => stat(uri.fsPath), readFile: (uri: vscode.Uri) => readFile(uri.fsPath) },
});
const { projectStores, remoteParts } = withVscode(
  fake.vscode,
  () => require('./project-stores') as typeof import('./project-stores'),
);

/** A repository with the given files, whose remotes are named URLs. */
function repository(files: string[], remotes: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'logline-project-'));
  for (const file of files) {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), '');
  }
  return {
    rootUri: Uri.file(root),
    state: { remotes: Object.entries(remotes).map(([name, fetchUrl]) => ({ name, fetchUrl })) },
  };
}
const open = (...repositories: object[]) => (git = { isActive: true, exports: { getAPI: () => ({ repositories }) } });

test('a remote is read the same from each way git writes one', () => {
  const shop = { host: 'github.com', path: 'octo-org/shop' };
  for (const url of [
    'https://github.com/octo-org/shop.git',
    'https://user@GitHub.com/octo-org/shop/',
    'ssh://git@github.com:22/octo-org/shop.git',
    'git@github.com:octo-org/shop.git',
  ])
    assert.deepEqual(remoteParts(url), shop, url);
  for (const url of ['', '/srv/git/shop.git', '../shop']) assert.equal(remoteParts(url), undefined, url);
});

test('CI the project uses is found by its files and its repository, and not once it is connected', async () => {
  git = undefined;
  assert.deepEqual(await projectStores([]), [], 'without git');
  const workflow = '.github/workflows/ci.yml';
  open(
    repository([workflow], { fork: 'git@github.com:me/shop.git', origin: 'git@github.com:octo-org/shop.git' }),
    repository(['.gitlab-ci.yml'], { upstream: 'https://gitlab.com/group/api.git' }),
    repository(['.gitlab-ci.yml'], { origin: 'https://git.acme.dev/ops/web.git' }),
    repository([], { origin: 'git@github.com:octo-org/docs.git' }),
    repository([workflow], {}),
  );
  const stores = await projectStores([]);
  assert.deepEqual(
    stores.map(({ type, file, draft }) => [type, file, draft.repository, draft.url]),
    [
      ['github-actions', '.github/workflows', 'octo-org/shop', ''],
      ['gitlab-ci', '.gitlab-ci.yml', 'group/api', ''],
      ['gitlab-ci', '.gitlab-ci.yml', 'ops/web', 'https://git.acme.dev'],
    ],
  );
  assert.deepEqual(
    stores.map(({ where }) => where),
    ['octo-org/shop', 'group/api', 'ops/web'],
  );
  assert.equal(new Set(stores.map(({ id }) => id)).size, 3, 'two of one type are told apart');
  const connected = normalizeConnections([
    { id: 'a', label: 'a', type: 'github-actions', repository: 'Octo-Org/shop' },
    { id: 'b', label: 'b', type: 'gitlab-ci', url: 'https://gitlab.com', project: 'group/api' },
  ]);
  assert.deepEqual(
    (await projectStores(connected)).map(({ draft }) => draft.repository),
    ['ops/web'],
  );
});

test('a git extension that is not running is started, and one that fails finds nothing', async () => {
  const api = {
    getAPI: () => ({ repositories: [repository(['.gitlab-ci.yml'], { origin: 'git@gitlab.com:a/b.git' })] }),
  };
  git = { isActive: false, activate: async () => api };
  assert.equal((await projectStores([])).length, 1);
  git = {
    isActive: false,
    activate: async () => {
      throw new Error('disabled');
    },
  };
  assert.deepEqual(await projectStores([]), []);
});

test('Splunk is found in the Compose file of a project whose containers log to it, and not once it is connected', async () => {
  git = undefined;
  const root = mkdtempSync(join(tmpdir(), 'logline-compose-'));
  const before = fake.workspace.folders;
  fake.workspace.folders = [root];
  try {
    assert.deepEqual(await projectStores([]), [], 'without a Compose file');
    const compose = join(root, 'docker-compose.yml');
    writeFileSync(compose, 'services:\n  web:\n    image: shop\n');
    assert.deepEqual(await projectStores([]), []);
    writeFileSync(
      compose,
      'logging:\n  driver: splunk\n  options:\n    splunk-url: https://splunk.acme.dev:8088\n    splunk-index: web\n',
    );
    const [store] = await projectStores([]);
    assert.deepEqual([store.type, store.file, store.where], ['splunk', 'docker-compose.yml', basename(root)]);
    assert.deepEqual([store.draft.url, store.draft.indexes], ['https://splunk.acme.dev:8089', 'web']);
    const connected = (url: string) => normalizeConnections([{ id: 'a', label: 'a', type: 'splunk', url }]);
    assert.equal((await projectStores(connected('https://splunk.acme.dev:8089'))).length, 0);
    assert.equal((await projectStores(connected('https://other.acme.dev:8089'))).length, 1);
    writeFileSync(compose, `logging:\n  driver: splunk\n${'#'.repeat(300 * 1024)}`);
    assert.deepEqual(await projectStores([]), [], 'a file too long to be one is not read');
  } finally {
    fake.workspace.folders = before;
  }
});

test('Azure Pipelines is found by its file, with the project when the repository is kept there', async () => {
  open(
    repository(['azure-pipelines.yml'], { origin: 'git@ssh.dev.azure.com:v3/acme/Shop/web' }),
    repository(['azure-pipelines.yaml', '.github/workflows/ci.yml'], { origin: 'git@github.com:octo-org/api.git' }),
  );
  const found = async (...connections: object[]) =>
    (await projectStores(normalizeConnections(connections))).map(({ type, file, draft }) => [
      type,
      file,
      draft.repository,
    ]);
  assert.deepEqual(await found(), [
    ['azure-pipelines', 'azure-pipelines.yml', 'acme/Shop'],
    ['azure-pipelines', 'azure-pipelines.yaml', ''],
    ['github-actions', '.github/workflows', 'octo-org/api'],
  ]);
  const saved = { id: 'a', label: 'a', type: 'azure-pipelines', organization: 'Acme', project: 'shop' };
  assert.deepEqual(await found(saved), [['github-actions', '.github/workflows', 'octo-org/api']]);
});
