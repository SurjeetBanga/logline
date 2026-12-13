import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Frame, Page } from '@playwright/test';
import { expect, test } from './vscode';

// The Logline views in the Activity Bar, in a real VS Code: Run lists a run and opens its logs, Run starts a
// package.json script, Needs attention lists a failing request and an error, and Fix follows the error to Fixed.

const LINES = [
  { level: 'info', message: 'overview e2e started' },
  { level: 'warn', message: 'overview e2e slow query' },
];

/** The Logs panel's page, once it is open. */
async function logsPage(window: Page): Promise<Frame> {
  let found: Frame | undefined;
  await expect
    .poll(
      async () => {
        for (const frame of window.frames()) {
          if (frame === window.mainFrame() || !frame.url().startsWith('vscode-webview://')) continue;
          const count = await frame
            .locator('dialog, [role="region"][aria-label="Log events"]')
            .count()
            .catch(() => 0);
          if (count > 0) {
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

/**
 * Sees the Logs panel's first run: its welcome in the empty table, which needs no answer, or, when something was
 * captured before the panel opened, the tour offered for the first logs, which Not now puts away. Returns what to
 * call once logs are expected in the panel: after the welcome, the offer comes with them and is put away too, so it
 * covers nothing a later step clicks.
 */
async function explore(logsFrame: Frame): Promise<() => Promise<void>> {
  const welcome = logsFrame.getByRole('heading', { name: 'Welcome to Logline' });
  const notNow = logsFrame.getByRole('button', { name: 'Not now' });
  await expect(welcome.or(notNow)).toBeVisible({ timeout: 30_000 });
  const putAway = async () => {
    await expect(notNow).toBeVisible({ timeout: 30_000 });
    await notNow.click();
    await expect(notNow).toBeHidden();
  };
  if (await notNow.isVisible()) {
    await putAway();
    return async () => {};
  }
  return putAway;
}

/** A row of the Logline views, by the start of its label. */
const row = (window: Page, label: RegExp) => window.getByRole('treeitem', { name: label });

/** An action of a row, which shows where the pointer is. */
async function action(window: Page, label: RegExp, name: string) {
  const target = row(window, label);
  await target.hover();
  return target.getByRole('button', { name, exact: true });
}

test('a run in the Run view opens the Logs panel on its rows', async ({ vscode }) => {
  const { window } = vscode;
  await writeFile(
    join(vscode.workspace, 'emit.js'),
    LINES.map((line) => `console.log(${JSON.stringify(JSON.stringify(line))});`).join('\n'),
  );
  await vscode.runCommand('Logline: Show Logs');
  const logsFrame = await logsPage(window);
  const firstLogs = await explore(logsFrame);

  await vscode.runCommand('Logline: Run Command');
  const input = window.getByRole('textbox', { name: /Run server in Logs/ });
  await input.fill(`"${process.execPath}" emit.js`);
  await input.press('Enter');
  const events = logsFrame.getByRole('region', { name: 'Log events' });
  for (const line of LINES)
    await expect(events.getByRole('row').filter({ hasText: line.message })).toBeVisible({ timeout: 30_000 });
  await firstLogs();

  await vscode.runCommand('View: Show Logline');
  const run = row(window, /emit\.js/);
  await expect(run).toBeVisible({ timeout: 15_000 });
  await run.click();
  // The Logs panel shows the run's rows.
  for (const line of LINES)
    await expect(events.getByRole('row').filter({ hasText: line.message })).toBeVisible({ timeout: 15_000 });
});

test('Run starts a package.json script with its logs captured, and Needs attention lists what failed', async ({
  vscode,
}) => {
  const { window } = vscode;
  await writeFile(
    join(vscode.workspace, 'emit.js'),
    [
      ...LINES.map((line) => `console.log(${JSON.stringify(JSON.stringify(line))});`),
      // An access line, as a dev server prints one: a failing request.
      `console.log('GET /orders/123 500 1.2s');`,
    ].join('\n'),
  );
  await writeFile(
    join(vscode.workspace, 'package.json'),
    JSON.stringify({ name: 'e2e', private: true, scripts: { emit: 'node emit.js', build: 'node -e 0' } }),
  );
  await vscode.runCommand('View: Show Logline');
  // Before anything is captured, Run offers the workspace's scripts and ways to capture.
  await expect(row(window, /^emit/)).toBeVisible({ timeout: 30_000 });
  await expect(row(window, /^build/)).toBeVisible();
  await expect(row(window, /^Capture my terminals/)).toBeVisible();
  await row(window, /^emit/).click();

  // The script runs through Logline's runner, and the Logs panel opens on its rows.
  const logsFrame = await logsPage(window);
  const firstLogs = await explore(logsFrame);
  const events = logsFrame.getByRole('region', { name: 'Log events' });
  for (const line of LINES)
    await expect(events.getByRole('row').filter({ hasText: line.message })).toBeVisible({ timeout: 30_000 });
  await firstLogs();

  // The script's own row shows the run once it ended, with a way to run it again; the other scripts stay listed.
  await vscode.runCommand('View: Show Logline');
  await expect(row(window, /^emit.*done/)).toBeVisible({ timeout: 30_000 });
  await expect(await action(window, /^emit/, 'Run Again')).toBeVisible();
  await expect(row(window, /^build/)).toBeVisible();

  // Needs attention lists the failing request, grouped, with its status.
  await expect(row(window, /^GET \/orders\/\* fails.*500/)).toBeVisible({ timeout: 15_000 });
});

test('Fix in Needs attention follows an error to Fixed once the code is changed on disk', async ({ vscode }) => {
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
  await expect(row(window, /^test/)).toBeVisible({ timeout: 30_000 });
  await row(window, /^test/).click();
  const logsFrame = await logsPage(window);
  const firstLogs = await explore(logsFrame);
  // The test's output reaches the panel, and with it the offer of the tour, put away before the steps below.
  await firstLogs();

  // The failed test's error is listed, and Fix hands it over: with no agent connected, its prompt is copied.
  await vscode.runCommand('View: Show Logline');
  const error = /^AssertionError/;
  await expect(row(window, error)).toBeVisible({ timeout: 30_000 });
  // Choosing it shows its events in the Logs panel, with the group named in the search box as one chip.
  await row(window, error).click();
  await expect(logsFrame.locator('.filter-chip.named')).toHaveText(/^Error: AssertionError/, { timeout: 15_000 });
  await vscode.runCommand('View: Show Logline');

  // Show All Errors opens Analyze on every error group, each with its own Fix. A view's title buttons show while the
  // pointer is over its header.
  await window
    .locator('.pane-header')
    .filter({ hasText: /^Needs attention/i })
    .hover();
  await window.getByRole('button', { name: 'Show All Errors in Analyze' }).click();
  await expect(logsFrame.getByRole('tab', { name: 'Analyze' })).toHaveAttribute('aria-selected', 'true');
  await expect(logsFrame.getByRole('button', { name: /^Fix AssertionError.* with an agent$/ })).toBeVisible({
    timeout: 30_000,
  });
  await vscode.runCommand('View: Show Logline');
  await (await action(window, error, 'Fix with an Agent')).click();
  // Copilot may be offered too; the prompt is copied for another agent.
  const copy = window.getByRole('option', { name: /Copy prompt for another agent/ });
  // The picker opens a moment after the click; without it, the prompt was copied straight away.
  if (
    await copy
      .waitFor({ state: 'visible', timeout: 5_000 })
      .then(() => true)
      .catch(() => false)
  )
    await copy.click();
  await expect(row(window, /^Fixing: AssertionError/)).toBeVisible({ timeout: 30_000 });

  // The agent writes its fix to disk, as Claude Code and Codex do, without the editor saving it. Logline runs the
  // test again once the writes stop, and the row ends at Fixed.
  // An agent reads and thinks before it writes; the file is written a moment after the handoff.
  await window.waitForTimeout(2_000);
  await writeFile(join(workspace, 'math.js'), 'module.exports = { add: (a, b) => a + b };\n');
  await expect(row(window, /^Fixed: AssertionError.*not seen in \d+ events?, no other errors/)).toBeVisible({
    timeout: 45_000,
  });
});

test('Agents is a page of its own: it says whether logs are shared, with its summary in the header', async ({
  vscode,
}) => {
  const { window } = vscode;
  await vscode.runCommand('View: Show Logline');
  const header = window.locator('.pane-header').filter({ hasText: /^Agents/i });
  await expect(header).toBeVisible({ timeout: 15_000 });
  if ((await header.getAttribute('aria-expanded')) !== 'true') await header.click();
  // The page is a webview: find its frame by what it says.
  let page: Frame | undefined;
  await expect
    .poll(
      async () => {
        for (const frame of window.frames()) {
          if (!frame.url().startsWith('vscode-webview://')) continue;
          if (
            (await frame
              .getByText('Not sharing')
              .count()
              .catch(() => 0)) > 0
          )
            page = frame;
        }
        return page !== undefined;
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  await expect(page!.getByRole('button', { name: 'Share', exact: true })).toBeVisible();
  await expect(header).toContainText('not sharing');

  // The sharing line opens the Logs panel's Share panel, where sharing is chosen.
  await page!.getByRole('button', { name: /Not sharing/ }).click();
  const logsFrame = await logsPage(window);
  await explore(logsFrame);
  await page!.getByRole('button', { name: /Not sharing/ }).click();
  await expect(logsFrame.locator('#sharePanel')).toBeVisible({ timeout: 15_000 });
  await expect(logsFrame.getByRole('button', { name: 'Start sharing' })).toBeVisible();
});
