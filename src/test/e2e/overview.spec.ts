import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Frame, Page } from '@playwright/test';
import { expect, test } from './vscode';

// The Logline overview in the Activity Bar, in a real VS Code: it lists the source a command created with its
// retained count, and clicking the source opens the Logs panel on that source's rows.

const LINES = [
  { level: 'info', message: 'overview e2e started' },
  { level: 'warn', message: 'overview e2e slow query' },
];

/** The webview page that has an element matching `selector`: both views are webviews with the same extension id. */
async function pageWith(window: Page, selector: string): Promise<Frame> {
  let found: Frame | undefined;
  await expect
    .poll(
      async () => {
        for (const frame of window.frames()) {
          if (frame === window.mainFrame() || !frame.url().startsWith('vscode-webview://')) continue;
          if (
            (await frame
              .locator(selector)
              .count()
              .catch(() => 0)) > 0
          ) {
            found = frame;
            return true;
          }
        }
        return false;
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  return found as Frame;
}

test('clicking a source in the overview opens the Logs panel on its rows', async ({ vscode }) => {
  const { window } = vscode;
  await writeFile(
    join(vscode.workspace, 'emit.js'),
    LINES.map((line) => `console.log(${JSON.stringify(JSON.stringify(line))});`).join('\n'),
  );
  await vscode.runCommand('Logline: Show Logs');
  const logsFrame = await pageWith(window, 'dialog, [role="region"][aria-label="Log events"]');
  const welcome = logsFrame.getByRole('dialog', { name: 'Welcome to Logline' });
  await expect(welcome).toBeVisible({ timeout: 30_000 });
  await welcome.getByRole('button', { name: /Explore on my own/ }).click();
  await expect(welcome).toBeHidden();

  await vscode.runCommand('Logline: Run Command');
  const input = window.getByRole('textbox', { name: /Run server in Logs/ });
  await input.fill(`"${process.execPath}" emit.js`);
  await input.press('Enter');
  const events = logsFrame.getByRole('region', { name: 'Log events' });
  for (const line of LINES)
    await expect(events.getByRole('row').filter({ hasText: line.message })).toBeVisible({ timeout: 30_000 });

  await vscode.runCommand('View: Show Logline');
  const overview = await pageWith(window, '[data-key^="source:"]');
  const source = overview.locator('[data-key^="source:"]').first();
  await expect(source).toBeVisible();
  const count = source.locator('.count');
  await expect(count).toHaveText(/^[1-9]\d*[kM]?$/);

  await source.click();
  // The Logs panel shows the source's rows.
  for (const line of LINES)
    await expect(events.getByRole('row').filter({ hasText: line.message })).toBeVisible({ timeout: 15_000 });
});
