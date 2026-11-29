import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeVscode, type SettingScope } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

const fake = fakeVscode();
const { Configuration } = withVscode(fake.vscode, () => require('./configuration') as typeof import('./configuration'));

function reset(remoteName?: string) {
  fake.vscode.env.remoteName = remoteName;
  fake.settings.clear();
}
/** A Logline setting's value: its default unless a scope is given. */
const set = (key: string, value: unknown, scope: SettingScope = 'default') =>
  fake.settings.set(`logline.${key}`, value, scope);

test('terminal capture is on by default on this machine and off on a remote host', () => {
  reset();
  set('captureTerminals', true);
  const config = new Configuration();
  assert.equal(config.isDefault('captureTerminals'), true);
  assert.equal(config.get('captureTerminals', false), true);

  reset('codespaces');
  set('captureTerminals', true);
  assert.equal(new Configuration().get('captureTerminals', false), false);
});

test('a value someone set for terminal capture wins over the default, wherever it is set', () => {
  reset();
  set('captureTerminals', false, 'global');
  const config = new Configuration();
  assert.equal(config.isDefault('captureTerminals'), false);
  assert.equal(config.get('captureTerminals', true), false);

  reset('ssh-remote');
  set('captureTerminals', true, 'workspace');
  assert.equal(new Configuration().get('captureTerminals', false), true);
});

test('settings without a host default read as before', () => {
  reset('codespaces');
  set('maxEvents', 5000, 'global');
  const config = new Configuration();
  assert.equal(config.get('maxEvents', 100000), 5000);
  assert.equal(config.get('persistLogs', false), false);
});
