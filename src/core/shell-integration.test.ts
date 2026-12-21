import assert from 'node:assert/strict';
import { test } from 'node:test';
import { win32 } from 'node:path';
import {
  pickPowershell,
  powershellScriptPath,
  readablePowershellArgs,
  unreadableTerminalText,
} from './shell-integration';

test('an unreadable terminal is named by its shell, with the likely cause and what to do', () => {
  const powershell = unreadableTerminalText(1, 'powershell');
  assert.equal(powershell.title, "Capture is on, but Logline can't read your PowerShell terminal.");
  assert.match(powershell.detail, /^Its shell integration didn't start.*execution policy.*Run Command/);
  const cmd = unreadableTerminalText(1, 'cmd');
  assert.equal(cmd.title, "Capture is on, but Logline can't read Command Prompt.");
  assert.match(cmd.detail, /no shell integration.*PowerShell or Git Bash, or with Run Command/);
  const posix = unreadableTerminalText(1, 'posix');
  assert.equal(posix.title, "Capture is on, but Logline can't read your terminal.");
  assert.match(posix.detail, /custom prompt or shell configuration/);
});

test('several unreadable terminals are counted, and spoken of in the plural', () => {
  const text = unreadableTerminalText(3, 'powershell');
  assert.equal(text.title, "Capture is on, but Logline can't read 3 of your terminals.");
  assert.match(text.detail, /^Their shell integration didn't start, so VS Code doesn't pass on their output/);
});

test('a PowerShell that can be opened in a readable form is named as the fix', () => {
  const text = unreadableTerminalText(1, 'powershell', true);
  assert.match(
    text.detail,
    /execution policy.*Open PowerShell \(Logline\), which loads shell integration.*changes no setting.*Run Command/,
  );
  assert.doesNotMatch(unreadableTerminalText(1, 'cmd', true).detail, /PowerShell \(Logline\)/);
});

test('the cause found replaces the general sentence, and what to do fits it', () => {
  const off = unreadableTerminalText(1, 'powershell', true, { cause: 'setting_off' }).detail;
  assert.match(off, /didn't start.*turned off in your settings.*Turn it on, then open a new terminal\.$/);
  assert.doesNotMatch(off, /PowerShell \(Logline\)|Run Command/);
  const policy = unreadableTerminalText(1, 'powershell', true, { cause: 'execution_policy' }).detail;
  assert.match(policy, /execution policy blocks scripts.*Open PowerShell \(Logline\)/);
  const blocked = unreadableTerminalText(1, 'powershell', true, { cause: 'group_policy' }).detail;
  assert.match(blocked, /Group Policy.*Run Command, which needs no shell integration\.$/);
  assert.doesNotMatch(blocked, /PowerShell \(Logline\)/, 'Group Policy wins over its policy too');
  const old = unreadableTerminalText(1, 'powershell', true, { cause: 'old_powershell', version: '4.0' }).detail;
  assert.match(old, /this is PowerShell 4\.0/);
  const args = unreadableTerminalText(1, 'powershell', true, { cause: 'custom_args' }).detail;
  assert.match(
    args,
    /arguments of its own.*Open PowerShell \(Logline\), or load shell integration from your PowerShell profile/,
  );
  const noProfile = unreadableTerminalText(1, 'powershell', false, { cause: 'custom_args', profileRuns: false }).detail;
  assert.match(noProfile, /arguments of its own.* Run your app with Run Command to capture it anyway\.$/);
  const profileOnly = unreadableTerminalText(1, 'powershell', false, { cause: 'custom_args' }).detail;
  assert.match(
    profileOnly,
    / Load shell integration from your PowerShell profile, or run your app with Run Command\.$/,
  );
  assert.match(unreadableTerminalText(1, 'cmd', false, { cause: 'no_support' }).detail, /Command Prompt has no shell/);
});

test("Logline's PowerShell loads VS Code's script under a policy for its own process", () => {
  assert.equal(
    powershellScriptPath('C:\\VS Code\\resources\\app', win32.join),
    'C:\\VS Code\\resources\\app\\out\\vs\\workbench\\contrib\\terminal\\common\\scripts\\shellIntegration.ps1',
  );
  assert.deepEqual(readablePowershellArgs("C:\\Users\\o'neil\\shellIntegration.ps1"), [
    '-NoExit',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    "try { . 'C:\\Users\\o''neil\\shellIntegration.ps1' } catch {}",
  ]);
});

test('the PowerShell started is the one that could not be read, else PowerShell 7, else Windows PowerShell', () => {
  const remembered = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
  assert.equal(
    pickPowershell(remembered, () => false, 'win32'),
    remembered,
  );
  assert.equal(
    pickPowershell('C:\\Windows\\System32\\cmd.exe', () => true, 'win32'),
    'pwsh.exe',
  );
  assert.equal(
    pickPowershell(undefined, () => false, 'win32'),
    'powershell.exe',
  );
  assert.equal(
    pickPowershell(undefined, () => false, 'darwin'),
    'pwsh',
  );
  // VS Code names Windows PowerShell `pwsh` as well, which is no program where only it is installed.
  assert.equal(
    pickPowershell('pwsh', () => false, 'win32'),
    'powershell.exe',
  );
  assert.equal(
    pickPowershell('pwsh', (name) => name === 'pwsh.exe', 'win32'),
    'pwsh.exe',
  );
});
