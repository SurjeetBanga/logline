import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unreadableTerminalText } from './shell-integration';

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
