import assert from 'node:assert/strict';
import { test } from 'node:test';
import { azureProject, isAzureOrganization, isAzureProject } from './azure-devops';

test('a project is read from its name, a page of it, or a git remote', () => {
  const shop = { organization: 'acme', project: 'Shop Web' };
  for (const typed of [
    'acme/Shop Web',
    ' acme/Shop%20Web ',
    'https://dev.azure.com/acme/Shop%20Web',
    'dev.azure.com/acme/Shop%20Web/_build?definitionId=3',
    'https://acme@dev.azure.com/acme/Shop%20Web/_git/web',
    'git@ssh.dev.azure.com:v3/acme/Shop%20Web/web',
    'ssh://git@ssh.dev.azure.com/v3/acme/Shop%20Web/web',
    'https://acme.visualstudio.com/Shop%20Web/_git/web',
    'https://acme.visualstudio.com/DefaultCollection/Shop%20Web/_git/web',
    'acme@vs-ssh.visualstudio.com:v3/acme/Shop%20Web/web',
    'https://acme@dev.azure.com/acme/_git/Shop%20Web',
    'https://acme.visualstudio.com/_git/Shop%20Web',
    'https://acme.visualstudio.com/DefaultCollection/_git/Shop%20Web?path=/README.md',
  ])
    assert.deepEqual(azureProject(typed), shop, typed);
  for (const typed of [
    '',
    'acme',
    'a/b/c',
    'https://dev.azure.com/acme',
    'https://dev.azure.com',
    'https://dev.azure.com/acme/_git',
    'acme/_git',
    'https://github.com/acme/shop',
    'https://dev.azure.com.evil.dev/acme/shop',
    'acme/a:b',
    'acme/50%',
  ])
    assert.equal(azureProject(typed), undefined, typed);
});

test('names Azure DevOps does not allow are refused', () => {
  for (const name of ['', '-acme', 'acme-', 'a.b', 'a/b', 'x'.repeat(51)])
    assert.equal(isAzureOrganization(name), false, name);
  for (const name of ['', '_shop', '.shop', 'shop.', ' shop', 'a\u0001b', 'x'.repeat(65)])
    assert.equal(isAzureProject(name), false, name);
  assert.equal(isAzureProject('Café Shop-2.0'), true);
});
