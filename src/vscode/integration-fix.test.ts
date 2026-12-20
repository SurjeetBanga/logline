import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeVscode } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';
import type { Diagnosis } from './integration-diagnosis';

const fake = fakeVscode();
const { fixShellIntegration } = withVscode(
  fake.vscode,
  () => require('./integration-fix') as typeof import('./integration-fix'),
);

const KEY = 'terminal.integrated.shellIntegration.enabled';
const PROFILE = 'C:\\Users\\me\\Documents\\PowerShell\\Microsoft.PowerShell_profile.ps1';

function reset(answer?: string) {
  fake.settings.clear();
  fake.messages.clear();
  fake.messages.answer = answer;
  fake.commands.clear();
  fake.clipboard.written.length = 0;
}

function files(initial?: string) {
  const written: { path: string; text: string }[] = [];
  return {
    written,
    read: () => initial,
    write: (path: string, text: string) => void written.push({ path, text }),
  };
}

const customArgs: Diagnosis = {
  cause: 'custom_args',
  shell: 'powershell',
  args: ['-NoExit', '-Command', 'Enter-VsDevShell'],
  powershell: { version: '7.4', profiles: ['C:\\profile.ps1', PROFILE] },
};

test('turned off in settings, shell integration is turned back on where it was off, and a new terminal offered', async () => {
  reset('New Terminal');
  fake.settings.set(KEY, false, 'global');
  fake.settings.set(KEY, false, 'workspace');
  assert.equal(await fixShellIntegration({ current: () => ({ cause: 'setting_off', shell: 'posix' }) }), true);
  assert.equal(fake.settings.get(KEY), undefined, 'back to its default, on');
  assert.deepEqual(
    fake.settings.updates.map((update) => update.scope),
    ['workspace', 'global'],
  );
  assert.match(fake.messages.info.at(-1)!, /Shell integration is on/);
  assert.deepEqual(fake.commands.executed, ['workbench.action.terminal.new']);
});

test('a setting Logline cannot change is named, not claimed fixed', async () => {
  reset();
  fake.settings.set(KEY, false, 'workspaceFolder');
  assert.equal(await fixShellIntegration({ current: () => ({ cause: 'setting_off', shell: 'posix' }) }), false);
  assert.match(fake.messages.warnings.at(-1)!, /still turned off/);
});

test("a terminal of its own arguments gets VS Code's documented line at the end of the profile, once asked", async () => {
  reset('Add to Profile');
  const disk = files('Import-Module posh-git');
  assert.equal(
    await fixShellIntegration({ current: () => customArgs, appName: () => 'Visual Studio Code', ...disk }),
    true,
  );
  const modal = fake.messages.shown.find((notice) => notice.modal)!;
  assert.match(
    modal.options?.detail ?? '',
    /end of C:\\Users\\me\\Documents\\PowerShell\\Microsoft\.PowerShell_profile\.ps1/,
  );
  assert.deepEqual(modal.buttons, ['Add to Profile', 'Copy Line']);
  assert.equal(disk.written[0].path, PROFILE, "the user's own profile for this PowerShell");
  assert.match(
    disk.written[0].text,
    /^Import-Module posh-git\n\n# Added by Logline: .*\nif \(\$env:TERM_PROGRAM -eq 'vscode'\) \{ try \{ \. "\$\(code --locate-shell-integration-path pwsh\)" \} catch \{\} \}\n$/,
  );
});

test('Copy Line copies it and changes nothing; a profile that loads it already is left alone', async () => {
  reset('Copy Line');
  const disk = files(undefined);
  assert.equal(await fixShellIntegration({ current: () => customArgs, appName: () => 'Cursor', ...disk }), false);
  assert.match(fake.clipboard.written[0], /cursor --locate-shell-integration-path pwsh/);
  assert.deepEqual(disk.written, []);

  reset('Add to Profile');
  const loaded = files(`. "$(code --locate-shell-integration-path pwsh)"`);
  assert.equal(await fixShellIntegration({ current: () => customArgs, ...loaded }), false);
  assert.deepEqual(loaded.written, []);
  assert.match(fake.messages.info.at(-1)!, /already loads shell integration/);
});

test('a profile that cannot be written is said, with the line copied', async () => {
  reset('Add to Profile');
  const failed = await fixShellIntegration({
    current: () => customArgs,
    read: () => undefined,
    write: () => {
      throw new Error('EACCES');
    },
  });
  assert.equal(failed, false);
  assert.match(fake.messages.warnings.at(-1)!, /could not change .*EACCES.*copied/);
  assert.equal(fake.clipboard.written.length, 1);
});

test('with nothing Logline can fix, it runs a command through Logline instead', async () => {
  reset();
  await fixShellIntegration({ current: () => ({ cause: 'group_policy', shell: 'powershell' }) });
  await fixShellIntegration({ current: () => undefined });
  await fixShellIntegration({ current: () => ({ ...customArgs, args: ['-NoProfile'] }) });
  assert.deepEqual(fake.commands.executed, ['logline.runCommand', 'logline.runCommand', 'logline.runCommand']);
});
