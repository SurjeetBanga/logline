import type { FrameLocator, Page } from '@playwright/test';
import { expect, test } from './vscode';

// Where the Logs can live, in a real VS Code: an editor tab, the secondary side bar, and back in the panel. Each
// test starts from a fresh profile, so the location setting the commands save does not carry over.

/** Sees the first-run welcome, which a fresh profile shows in the empty table wherever the Logs are, and the table. */
async function seeLogs(logs: FrameLocator) {
  await expect(logs.getByRole('heading', { name: 'Welcome to Logline' })).toBeVisible({ timeout: 30_000 });
  await expect(logs.getByRole('region', { name: 'Log events' })).toBeVisible();
}

const LOGLINE = 'iframe.webview[src*="extensionId=surjeetbanga.logline"]';

/** The Logs page in its webview: VS Code's iframe, then the page's own. VS Code draws webviews above the workbench's parts. */
const pageOf = (window: Page, iframe: string) => window.frameLocator(iframe).frameLocator('#active-frame');

/** Where the Logs are: the part of the workbench whose area holds the center of the webview. */
async function partOf(window: Page, iframe: string): Promise<string> {
  const box = await window.locator(iframe).boundingBox();
  if (!box) return 'none';
  return window.evaluate(
    ({ x, y }) => {
      for (const part of ['editor', 'auxiliarybar', 'panel', 'sidebar']) {
        const rect = document.querySelector(`.part.${part}`)?.getBoundingClientRect();
        if (rect && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return part;
      }
      return 'none';
    },
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
  );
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

/**
 * Sees the Logs view in a part of the workbench after a command moves it there. Moving the view drops its webview and
 * makes another. A check already waiting inside the old frame ends with "Target page, context or browser has been
 * closed" when VS Code removes it, and while both frames are there the selector matches two, so the whole check starts
 * again until the new frame answers.
 */
async function seeViewIn(window: Page, part: string, welcome = false) {
  const view = `${LOGLINE}[src*="purpose=webviewView"]`;
  await expect(async () => {
    const logs = pageOf(window, view);
    if (welcome)
      await expect(logs.getByRole('heading', { name: 'Welcome to Logline' })).toBeVisible({ timeout: 5_000 });
    await expect(logs.getByRole('region', { name: 'Log events' })).toBeVisible({ timeout: 5_000 });
    expect(await partOf(window, view)).toBe(part);
  }).toPass({ timeout: 30_000 });
}

test('Open Logs in Side Bar puts the Logs view in the secondary side bar, and Open Logs in Panel brings it back', async ({
  vscode,
}) => {
  const { window } = vscode;
  await vscode.runCommand('Logline: Open Logs in Side Bar');
  await seeViewIn(window, 'auxiliarybar', true);

  await vscode.runCommand('Logline: Open Logs in Panel');
  await seeViewIn(window, 'panel');
});
