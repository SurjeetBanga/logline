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

test('Run in the overview starts a package.json script with its logs captured, and Requests lists what it served', async ({
  vscode,
}) => {
  const { window } = vscode;
  await writeFile(
    join(vscode.workspace, 'emit.js'),
    [
      ...LINES.map((line) => `console.log(${JSON.stringify(JSON.stringify(line))});`),
      // An access line, as a dev server prints one, for the Requests section.
      `console.log('GET /orders/123 500 1.2s');`,
    ].join('\n'),
  );
  await writeFile(
    join(vscode.workspace, 'package.json'),
    JSON.stringify({ name: 'e2e', private: true, scripts: { emit: 'node emit.js', build: 'node -e 0' } }),
  );
  await vscode.runCommand('View: Show Logline');
  // Before anything is captured, the overview offers the workspace's scripts, the likeliest first.
  const overview = await pageWith(window, '[data-key="first:run"]');
  const primary = overview.locator('[data-key="first:run"]');
  await expect(primary).toHaveText(/Run npm run (emit|build)/);
  await expect(overview.getByText('node emit.js')).toBeVisible();
  await overview.locator('[data-key$=":emit"][data-key^="runnable:"]').click();

  // The script runs through Logline's runner, and the Logs panel opens on its rows.
  const logsFrame = await pageWith(window, 'dialog, [role="region"][aria-label="Log events"]');
  const welcome = logsFrame.getByRole('dialog', { name: 'Welcome to Logline' });
  await expect(welcome).toBeVisible({ timeout: 30_000 });
  await welcome.getByRole('button', { name: /Explore on my own/ }).click();
  const events = logsFrame.getByRole('region', { name: 'Log events' });
  for (const line of LINES)
    await expect(events.getByRole('row').filter({ hasText: line.message })).toBeVisible({ timeout: 30_000 });

  // The Run section lists the run once it ended, with a way to run it again.
  await vscode.runCommand('View: Show Logline');
  const run = overview.locator('#section-run');
  await expect(run.getByText(/exited 0/)).toBeVisible({ timeout: 30_000 });
  await expect(run.getByRole('button', { name: 'Rerun npm run emit' })).toBeVisible();

  // The Requests section lists the request the script logged, grouped, with its status and duration.
  const requests = overview.locator('#section-requests');
  const request = requests.locator('[data-key="request:GET /orders/*"]');
  await expect(request).toContainText('500');
  await expect(request).toContainText('1.2s');
  await requests.getByRole('button', { name: /^Failed/ }).click();
  await expect(request).toBeVisible();
});

test('Fix in the overview follows an error to Fixed once the code is changed on disk', async ({ vscode }) => {
  const { window, workspace } = vscode;
  await writeFile(join(workspace, 'math.js'), 'module.exports = { add: (a, b) => a - b };\n');
  await writeFile(
    join(workspace, 'test.js'),
    [
      "const assert = require('node:assert');",
      "const { add } = require('./math');",
      "console.log('checking 2 + 2');",
      'assert.strictEqual(add(2, 2), 4);',
      "console.log('2 + 2 = 4');",
    ].join('\n'),
  );
  await writeFile(
    join(workspace, 'package.json'),
    JSON.stringify({ name: 'e2e-fix', private: true, scripts: { test: 'node test.js' } }),
  );
  await vscode.runCommand('View: Show Logline');
  const overview = await pageWith(window, '[data-key$=":test"][data-key^="runnable:"]');
  await overview.locator('[data-key$=":test"][data-key^="runnable:"]').click();
  const logsFrame = await pageWith(window, 'dialog, [role="region"][aria-label="Log events"]');
  const welcome = logsFrame.getByRole('dialog', { name: 'Welcome to Logline' });
  await expect(welcome).toBeVisible({ timeout: 30_000 });
  await welcome.getByRole('button', { name: /Explore on my own/ }).click();

  // The failed test's error is listed, and Fix hands it over: with no agent connected, its prompt is copied.
  await vscode.runCommand('View: Show Logline');
  const errors = overview.locator('#section-errors');
  const fix = errors.getByRole('button', { name: /^Fix AssertionError/ });
  await expect(fix).toBeVisible({ timeout: 30_000 });

  // Show all opens Analyze on every error group, each with its own Fix.
  await overview.getByRole('button', { name: 'Show all', exact: true }).click();
  await expect(logsFrame.getByRole('tab', { name: 'Analyze' })).toHaveAttribute('aria-selected', 'true');
  await expect(logsFrame.getByRole('button', { name: /^Fix AssertionError.* with an agent$/ })).toBeVisible({
    timeout: 30_000,
  });
  await vscode.runCommand('View: Show Logline');
  await fix.click();
  // Copilot may be offered too; the prompt is copied for another agent.
  const copy = window.getByRole('option', { name: /Copy prompt for another agent/ });
  if (await copy.isVisible({ timeout: 5_000 }).catch(() => false)) await copy.click();
  const row = errors.locator('.fix');
  await expect(row).toContainText('waiting for changes', { timeout: 30_000 });

  // The agent writes its fix to disk, as Claude Code and Codex do, without the editor saving it. Logline runs the
  // test again once the writes stop, and the row ends at Fixed rather than spinning.
  // An agent reads and thinks before it writes; the file is written a moment after the handoff.
  await window.waitForTimeout(2_000);
  await writeFile(join(workspace, 'math.js'), 'module.exports = { add: (a, b) => a + b };\n');
  await expect(row).toContainText('1 file changed', { timeout: 20_000 });
  await expect(row).toContainText(/Fixed · not seen in \d+ events?, no other errors/, { timeout: 45_000 });
  await expect(row.locator('.spinner')).toHaveCount(0);
});
