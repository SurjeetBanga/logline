import type { FrameLocator } from '@playwright/test';
import { expect, LOGLINE, pageOf, partOf, test } from './vscode';

// Where the Logs can live, in a real VS Code: an editor tab, the secondary side bar, and back in the panel. Each
// test starts from a fresh profile, so the location setting the commands save does not carry over.

/** Sees the first-run welcome, which a fresh profile shows in the empty table wherever the Logs are, and the table. */
async function seeLogs(logs: FrameLocator) {
  await expect(logs.getByRole('heading', { name: 'Welcome to Logline' })).toBeVisible({ timeout: 30_000 });
  await expect(logs.getByRole('region', { name: 'Log events' })).toBeVisible();
}

test('Open Logs in New Tab shows the Logs in an editor tab', async ({ vscode }) => {
  const { window } = vscode;
  await vscode.runCommand('Logline: Open Logs in New Tab');
  await expect(window.getByRole('tab', { name: /^Logs/ })).toBeVisible({ timeout: 30_000 });
  const iframe = `${LOGLINE}:not([src*="purpose=webviewView"])`;
  const logs = pageOf(window, iframe);
  await seeLogs(logs);
  expect(await partOf(window, iframe)).toBe('editor');

  // Running it again shows the same tab rather than opening another.
  await vscode.runCommand('Logline: Open Logs in New Tab');
  await expect(window.getByRole('tab', { name: /^Logs/ })).toHaveCount(1);
});

test('Open Logs in Side Bar puts the Logs view in the secondary side bar, and Open Logs in Panel brings it back', async ({
  vscode,
}) => {
  // The first load may take most of a minute on a slow runner, and the move back has its own wait.
  test.setTimeout(90_000);
  await vscode.runCommand('Logline: Open Logs in Side Bar');
  await vscode.viewIn('auxiliarybar', { welcome: true });

  await vscode.runCommand('Logline: Open Logs in Panel');
  await vscode.viewIn('panel');
});
