import assert from 'node:assert/strict';
import { test } from 'node:test';
import type * as vscode from 'vscode';
import { fakeVscode } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

// What the GitHub sign-in and the git extension answer, per test.
let session: (() => Promise<{ accessToken: string } | undefined>) | undefined;
const asked: { provider: string; scopes: unknown; options: unknown }[] = [];
let git: { isActive: boolean; activate?: () => Promise<unknown>; exports?: unknown } | undefined;

const fake = fakeVscode({
  authentication: {
    getSession: async (
      provider: string,
      scopes: vscode.AuthenticationWwwAuthenticateRequest | readonly string[],
      options?: vscode.AuthenticationGetSessionOptions,
    ) => {
      asked.push({ provider, scopes, options });
      return (await session?.()) as never;
    },
  },
  extensions: { getExtension: (id: string) => (id === 'vscode.git' ? git : undefined) as never },
});
const { githubAuth, checkedOutBranch } = withVscode(
  fake.vscode,
  () => require('./github-auth') as typeof import('./github-auth'),
);

const gitApi = (branch?: string) => ({
  getAPI: (version: number) => {
    assert.equal(version, 1);
    return { repositories: branch === undefined ? [] : [{ state: { HEAD: { name: branch } } }] };
  },
});

test('a GitHub Actions connection signs in with the account VS Code knows, asking for repo', async () => {
  asked.length = 0;
  session = async () => ({ accessToken: 'token-from-vscode' });
  assert.equal(await githubAuth.token(true), 'token-from-vscode');
  await githubAuth.token(false);
  assert.deepEqual(asked, [
    { provider: 'github', scopes: ['repo'], options: { createIfNone: true } },
    { provider: 'github', scopes: ['repo'], options: { silent: true } },
  ]);

  session = async () => {
    throw new Error('User did not consent to login.');
  };
  assert.equal(await githubAuth.token(true), undefined, 'a refused sign-in is no token, not a failure');
});

test('the branch followed is the one checked out in the first repository', async () => {
  git = undefined;
  assert.equal(await checkedOutBranch(), undefined, 'without the git extension');

  git = { isActive: true, exports: gitApi('feature/cart') };
  assert.equal(await githubAuth.branch!(), 'feature/cart');

  let activated = false;
  git = {
    isActive: false,
    activate: async () => {
      activated = true;
      return gitApi('main');
    },
  };
  assert.equal(await checkedOutBranch(), 'main');
  assert.ok(activated, 'an inactive git extension is activated first');

  git = { isActive: true, exports: gitApi() };
  assert.equal(await checkedOutBranch(), undefined, 'no repository');

  git = {
    isActive: false,
    activate: async () => {
      throw new Error('git not found');
    },
  };
  assert.equal(await checkedOutBranch(), undefined);
});
