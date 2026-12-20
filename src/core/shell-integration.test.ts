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
});
