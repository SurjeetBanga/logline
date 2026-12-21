import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { fakeVscode } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';
import type { Diagnosis } from './integration-diagnosis';

const fake = fakeVscode();
const { appendText, currentCli, fixShellIntegration, readText } = withVscode(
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
    append: (path: string, text: string) => void written.push({ path, text }),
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
  assert.equal(await fixShellIntegration({ current: () => customArgs, cli: () => 'code', ...disk }), true);
  const modal = fake.messages.shown.find((notice) => notice.modal)!;
  assert.match(
    modal.options?.detail ?? '',
    /end of C:\\Users\\me\\Documents\\PowerShell\\Microsoft\.PowerShell_profile\.ps1/,
  );
  assert.deepEqual(modal.buttons, ['Add to Profile', 'Copy Line']);
  assert.equal(disk.written[0].path, PROFILE, "the user's own profile for this PowerShell");
  assert.match(
    disk.written[0].text,
    /^\n\n# Added by Logline: .*\nif \(\$env:TERM_PROGRAM -eq 'vscode'\) \{ try \{ \. "\$\(code --locate-shell-integration-path pwsh\)" \} catch \{\} \}\n$/,
  );
});

test('Copy Line copies it and changes nothing; a profile that loads it already is left alone', async () => {
  reset('Copy Line');
  const disk = files(undefined);
  assert.equal(await fixShellIntegration({ current: () => customArgs, cli: () => 'cursor', ...disk }), false);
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
    append: () => {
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

test('the fix acts on the terminal it is given, and on the first unreadable one only when that has no diagnosis', async () => {
  reset();
  const noticed = {};
  const asked: (object | undefined)[] = [];
  const current = (terminal?: object) => {
    asked.push(terminal);
    return terminal === noticed ? customArgs : { cause: 'execution_policy' as const, shell: 'powershell' as const };
  };
  const disk = files('');
  await fixShellIntegration({ current, ...disk }, noticed);
  assert.deepEqual(asked, [noticed]);
  assert.match(fake.messages.shown.at(-1)?.message ?? '', /PowerShell profile/, 'the noticed terminal’s fix');
});

test('a profile saved as UTF-16 gets the line in UTF-16, with what was there left as it was', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'logline-profile-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const line = '\n# Added\n. "$(code --locate-shell-integration-path pwsh)"\n';
  const original = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Set-Alias ll ls\r\n', 'utf16le')]);
  const little = path.join(dir, 'le.ps1');
  writeFileSync(little, original);
  appendText(little, line);
  const bytes = readFileSync(little);
  assert.deepEqual(bytes.subarray(0, original.length), original);
  assert.equal(readText(little), 'Set-Alias ll ls\r\n' + line);

  const big = path.join(dir, 'be.ps1');
  writeFileSync(big, Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('ls\n', 'utf16le').swap16()]));
  appendText(big, line);
  assert.equal(readText(big), 'ls\n' + line);

  const utf8 = path.join(dir, 'bom.ps1');
  writeFileSync(utf8, '\uFEFFImport-Module posh-git\n');
  appendText(utf8, line);
  assert.equal(readText(utf8), 'Import-Module posh-git\n' + line);

  const fresh = path.join(dir, 'new', 'profile.ps1');
  appendText(fresh, line);
  assert.equal(readFileSync(fresh, 'utf8'), line);
  assert.equal(readText(path.join(dir, 'missing.ps1')), undefined);
});

test("the editor's CLI is the one its product file names, else the one its name suggests", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'logline-cli-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(currentCli(root, 'Cursor'), 'cursor');
  writeFileSync(path.join(root, 'product.json'), '{"applicationName":"devin"}');
  assert.equal(currentCli(root, 'Devin Desktop'), 'devin');
  writeFileSync(path.join(root, 'product.json'), '{"applicationName":"code; rm"}');
  assert.equal(currentCli(root, 'Visual Studio Code'), 'code', 'only a plain name goes into the profile');
});
