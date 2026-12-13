import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type VsCode } from './vscode';

// The Logs panel in a real VS Code: the host and the panel talking through the real webview, with VS Code's
// Content Security Policy and theme. A command run with Logline: Run Command logs JSON lines, and the panel shows,
// opens, and searches them.

const LINES = [
  { level: 'info', message: 'e2e server listening', port: 3000 },
  { level: 'warn', message: 'e2e cache miss', key: 'user:42' },
  { level: 'error', message: 'e2e payment failed', orderId: 'A-1001', reason: 'card declined' },
];

/** Opens the Logs panel, sees the first-run welcome, runs a command that logs LINES, and puts away the tour offer. */
async function showLogs(vscode: VsCode) {
  const { window, logs } = vscode;
  await writeFile(
    join(vscode.workspace, 'emit.js'),
    LINES.map((line) => `console.log(${JSON.stringify(JSON.stringify(line))});`).join('\n'),
  );
  await vscode.runCommand('Logline: Show Logs');
  // A fresh profile is welcomed once, in the empty table; the first paint of the panel can take a while.
  const welcome = logs.getByRole('heading', { name: 'Welcome to Logline' });
  await expect(welcome).toBeVisible({ timeout: 30_000 });

  await vscode.runCommand('Logline: Run Command');
  const input = window.getByRole('textbox', { name: /Run server in Logs/ });
  await input.fill(`"${process.execPath}" emit.js`);
  await input.press('Enter');

  // The process starts, and its first lines reach the panel, in the time a first paint can take.
  for (const line of LINES) await expect(row(vscode, line.message)).toBeVisible({ timeout: 30_000 });
  // The first logs end the welcome and bring the offer of the tour, which Not now puts away.
  await expect(welcome).toBeHidden();
  await expect(logs.getByText('Your first logs are here.')).toBeVisible();
  await logs.getByRole('button', { name: 'Not now' }).click();
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const row = (vscode: VsCode, message: string) =>
  vscode.logs.getByRole('region', { name: 'Log events' }).getByRole('row').filter({ hasText: message });

test('a command run in Logline shows its JSON lines with their levels, in the theme VS Code gives it', async ({
  vscode,
}) => {
  await showLogs(vscode);
  for (const line of LINES) {
    const shown = row(vscode, line.message);
    await expect(shown.getByRole('cell', { name: `Level: ${line.level}` })).toBeVisible();
    await expect(shown.getByRole('button', { name: line.message })).toBeVisible();
  }

  // The panel runs under its own Content Security Policy; the fixture fails the test on any violation.
  await expect(vscode.logs.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute(
    'content',
    /default-src 'none'.*script-src 'nonce-/,
  );

  // VS Code fills in the theme's colors and marks the body with its kind, and changes both with the theme.
  const body = vscode.logs.locator('body');
  const background = () =>
    body.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--vscode-editor-background'));
  await expect(body).toHaveClass(/\bvscode-dark\b/);
  const dark = await background();
  expect(dark, 'the theme colors are set').not.toBe('');
  await vscode.setUserSettings({ 'workbench.colorTheme': 'Default Light Modern' });
  await expect(body).toHaveClass(/\bvscode-light\b/);
  await expect.poll(background).not.toBe(dark);
  for (const line of LINES) await expect(row(vscode, line.message)).toBeVisible();
});

test('clicking a row opens the inspector with its fields', async ({ vscode }) => {
  await showLogs(vscode);
  const [, , failed] = LINES;
  await row(vscode, failed.message).getByRole('button', { name: failed.message }).click();

  const inspector = vscode.logs.getByRole('complementary', { name: failed.message });
  await expect(inspector).toBeVisible();
  await expect(row(vscode, failed.message).getByRole('button', { name: failed.message })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const fields = inspector.getByRole('list', { name: 'Fields' });
  // Each field's name and then its value, in the order the line had them.
  await expect(fields.getByRole('listitem')).toHaveText(
    Object.entries(failed).map(([name, value]) => new RegExp(`^${escape(name)}\\s*${escape(String(value))}`)),
  );
  await expect(inspector.getByText(/^ERROR · /), 'the level heads the details').toBeVisible();

  await inspector.getByRole('button', { name: 'Close details' }).click();
  await expect(inspector).toBeHidden();
});

test('a search narrows the rows to the events that match', async ({ vscode }) => {
  await showLogs(vscode);
  const [listening, miss, failed] = LINES;
  const search = vscode.logs.getByRole('combobox', { name: 'Add a filter' });
  await search.fill(`orderId:${failed.orderId}`);
  await search.press('Enter');

  // The filter becomes a chip, and the host answers with only the events that match.
  await expect(vscode.logs.getByRole('button', { name: `Edit filter: orderId:${failed.orderId}` })).toBeVisible();
  await expect(row(vscode, listening.message)).toHaveCount(0);
  await expect(row(vscode, miss.message)).toHaveCount(0);
  await expect(row(vscode, failed.message)).toBeVisible();

  await vscode.logs.getByRole('button', { name: 'Clear all filters' }).click();
  for (const line of LINES) await expect(row(vscode, line.message)).toBeVisible();
});
