import assert from 'node:assert/strict';
import { test } from 'node:test';
import type * as vscode from 'vscode';
import { fakeVscode } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

let session: () => Promise<{ accessToken: string } | undefined>;
let environment: string | undefined;
const asked: { provider: string; scopes: unknown; options: unknown }[] = [];
const fake = fakeVscode({
  authentication: {
    getSession: async (
      provider: string,
      scopes: vscode.AuthenticationWwwAuthenticateRequest | readonly string[],
      options?: vscode.AuthenticationGetSessionOptions,
    ) => {
      asked.push({ provider, scopes, options });
      return (await session()) as never;
    },
  },
});
(fake.vscode.workspace as unknown as { getConfiguration: unknown }).getConfiguration = (section: string) => ({
  get: (name: string) => (section === 'microsoft-sovereign-cloud' && name === 'environment' ? environment : undefined),
});
const { azureAuth, azureDevOpsAuth } = withVscode(
  fake.vscode,
  () => require('./azure-auth') as typeof import('./azure-auth'),
);

test('an Azure Monitor connection signs in with the Microsoft account VS Code knows, for the Log Analytics API only', async () => {
  asked.length = 0;
  session = async () => ({ accessToken: 'token-from-vscode' });
  assert.equal(await azureAuth.token({ cloud: 'public', interactive: true }), 'token-from-vscode');
  await azureAuth.token({ cloud: 'public', tenant: 'dir', interactive: false });
  assert.deepEqual(asked, [
    { provider: 'microsoft', scopes: ['https://api.loganalytics.io/.default'], options: { createIfNone: true } },
    {
      provider: 'microsoft',
      scopes: ['https://api.loganalytics.io/.default', 'VSCODE_TENANT:dir'],
      options: { silent: true },
    },
  ]);
});

test('another cloud needs VS Code set to it, so its sign-in never goes to the wrong one', async () => {
  asked.length = 0;
  session = async () => ({ accessToken: 't' });
  environment = 'ChinaCloud';
  await assert.rejects(azureAuth.token({ cloud: 'usgov', interactive: true }), {
    message:
      'To sign in to Azure US Government, set microsoft-sovereign-cloud.environment to USGovernment in VS Code’s settings, then try again.',
  });
  assert.equal(asked.length, 0);
  await azureAuth.token({ cloud: 'china', interactive: true });
  environment = 'USGovernment';
  await azureAuth.token({ cloud: 'usgov', interactive: true });
  assert.deepEqual(
    asked.map((request) => [request.provider, request.scopes]),
    [
      ['microsoft-sovereign-cloud', ['https://api.loganalytics.azure.cn/.default']],
      ['microsoft-sovereign-cloud', ['https://api.loganalytics.us/.default']],
    ],
  );
});

test('a sign-in that fails says what to do, and repeats only Microsoft’s error number', async () => {
  session = async () => Promise.reject(new Error('User did not consent to login.'));
  await assert.rejects(azureAuth.token({ cloud: 'public', interactive: true }), /allow the sign-in when VS Code asks/);
  session = async () => Promise.reject(new Error("AADSTS50020: User account 'ada@example.com' does not exist"));
  await assert.rejects(azureAuth.token({ cloud: 'public', interactive: true }), (error: Error) => {
    assert.match(error.message, /\(AADSTS50020\).*Directory ID/);
    assert.ok(!error.message.includes('ada'));
    return true;
  });
  session = async () => undefined;
  await assert.rejects(azureAuth.token({ cloud: 'public', interactive: false }), /not signed in to Microsoft/);
});

test('an Azure Pipelines connection signs in the same way, for Azure DevOps only', async () => {
  asked.length = 0;
  session = async () => ({ accessToken: 'for-devops' });
  assert.equal(await azureDevOpsAuth.token({ interactive: true }), 'for-devops');
  await azureDevOpsAuth.token({ tenant: 'dir', interactive: false });
  const scope = '499b84ac-1321-427f-aa17-267ca6975798/.default';
  assert.deepEqual(asked, [
    { provider: 'microsoft', scopes: [scope], options: { createIfNone: true } },
    { provider: 'microsoft', scopes: [scope, 'VSCODE_TENANT:dir'], options: { silent: true } },
  ]);
  session = async () => {
    throw new Error('User did not consent to login.');
  };
  assert.equal(await azureDevOpsAuth.token({ interactive: true }), undefined);
});
