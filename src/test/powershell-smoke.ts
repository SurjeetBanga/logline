import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as vscode from 'vscode';

/** What the smoke test reads from the running extension. */
interface SmokeController {
  store: { all(): { message?: string }[] };
  terminalCapture: { status(): { unreadable?: number; cause?: string } };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(what: string, check: () => T | undefined, ms = 30000): Promise<T> {
  for (const deadline = Date.now() + ms; Date.now() < deadline; await wait(100)) {
    const value = check();
    if (value) return value;
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function windowsPowershell(command: string): string {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
}

/**
 * On a Windows CI runner only: with scripts blocked for the user, as in many installs, a plain PowerShell terminal
 * cannot be read and Logline names the execution policy as why, while PowerShell (Logline) can be, and its output
 * is captured. The policy is put back afterwards.
 */
export async function readablePowershellSmoke(controller: SmokeController): Promise<boolean> {
  if (process.platform !== 'win32' || !process.env.CI) return false;
  const before = windowsPowershell('Get-ExecutionPolicy -Scope CurrentUser');
  const terminals: vscode.Terminal[] = [];
  try {
    windowsPowershell('Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy Restricted -Force');
    assert.equal(windowsPowershell('Get-ExecutionPolicy'), 'Restricted', 'scripts are blocked for the test');
    await vscode.workspace
      .getConfiguration('logline')
      .update('captureTerminals', true, vscode.ConfigurationTarget.Workspace);

    const blocked = vscode.window.createTerminal({ name: 'Smoke blocked', shellPath: 'powershell.exe' });
    terminals.push(blocked);
    const status = await until(
      'the blocked terminal to be judged and its cause found',
      () => {
        const current = controller.terminalCapture.status();
        return current.unreadable && current.cause ? current : undefined;
      },
      45000,
    );
    assert.equal(blocked.shellIntegration, undefined, "VS Code's script did not run");
    assert.equal(status.cause, 'execution_policy', `the cause found: ${JSON.stringify(status)}`);

    const known = new Set(vscode.window.terminals);
    // Not awaited: once its terminal can be read, it asks whether to use it for new terminals.
    void vscode.commands.executeCommand('logline.openReadablePowershell');
    const readable = await until('PowerShell (Logline) to open', () =>
      vscode.window.terminals.find((terminal) => !known.has(terminal)),
    );
    terminals.push(readable);
    const integration = await until(
      'PowerShell (Logline) to bring up shell integration',
      () => readable.shellIntegration,
    );
    integration.executeCommand("Write-Output 'readable powershell smoke'");
    await until('its output to be captured', () =>
      controller.store.all().find((event) => event.message?.includes('readable powershell smoke')),
    );
    return true;
  } finally {
    for (const terminal of terminals) terminal.dispose();
    windowsPowershell(`Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy ${before || 'Undefined'} -Force`);
  }
}
