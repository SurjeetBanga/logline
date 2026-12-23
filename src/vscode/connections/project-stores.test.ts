import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type * as vscode from 'vscode';
import { normalizeConnections } from '../../core/connections/connections';
import { fakeVscode, Uri } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

let git: { isActive: boolean; activate?: () => Promise<unknown>; exports?: unknown } | undefined;
const fake = fakeVscode({
  extensions: { getExtension: (id: string) => (id === 'vscode.git' ? git : undefined) as never },
});
Object.assign(fake.vscode.workspace, { fs: { stat: (uri: vscode.Uri) => stat(uri.fsPath) } });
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
