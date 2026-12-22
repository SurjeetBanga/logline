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

/** One request's logs, which share a request id. */
const REQUEST = [
  { level: 'info', message: 'POST /checkout started', requestId: 'req_7c1a' },
  { level: 'info', message: 'Authorizing card', requestId: 'req_7c1a' },
  { level: 'info', message: 'POST /checkout completed', requestId: 'req_7c1a', statusCode: 200, durationMs: 182 },
];

/**
 * Opens the Logs panel, sees the first-run welcome, runs a command that logs LINES, and any `more` after them, and
 * puts away the tour offer.
 */
async function showLogs(vscode: VsCode, more: object[] = []) {
  const { window, logs } = vscode;
  await writeFile(
    join(vscode.workspace, 'emit.js'),
    [...LINES, ...more].map((line) => `console.log(${JSON.stringify(JSON.stringify(line))});`).join('\n'),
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

test('a search that ends in a summary shows a table of its groups, and a group shows its logs', async ({ vscode }) => {
  await showLogs(vscode);
  const { logs } = vscode;
  const [listening, , failed] = LINES;
  const search = logs.getByRole('combobox', { name: 'Add a filter' });
  await search.fill('e2e | count by level');
  await search.press('Enter');

  const table = logs.getByRole('table', { name: 'count by level' });
  await expect(table.getByRole('rowheader')).toHaveText(['error', 'info', 'warn']);
  await expect(table.getByRole('row').nth(1).getByRole('cell').first()).toHaveText('1');
  await expect(logs.getByText('3 logs counted.')).toBeVisible();
  await expect(row(vscode, listening.message), 'the summary is in place of the rows').toHaveCount(0);

  // The status bar counts what the search matches now, not what it matched before.
  await search.fill('level:error');
  await search.press('Enter');
  await expect(table.getByRole('rowheader')).toHaveText(['error']);
  await expect(logs.locator('#page')).toHaveText('1 match');
  await logs.getByRole('button', { name: 'Remove filter: level:error' }).click();
  await expect(table.getByRole('rowheader')).toHaveCount(3);

  await table.getByRole('button', { name: 'error' }).click();
  await expect(row(vscode, failed.message)).toBeVisible();
  await expect(row(vscode, listening.message)).toHaveCount(0);
  await logs.getByRole('button', { name: 'Back to all groups' }).click();
  await expect(table.getByRole('rowheader')).toHaveCount(3);
});

test('the Requests tab lists the requests that plain logs name, and opens one as a log timeline', async ({
  vscode,
}) => {
  await showLogs(vscode, REQUEST);
  const { logs } = vscode;
  await logs.getByRole('tab', { name: 'Requests' }).click();
  // The operation one of its logs names, counted once for the request.
  const operation = logs.getByRole('table', { name: 'Operations' }).getByRole('button', { name: /POST \/checkout/ });
  await expect(operation).toBeVisible({ timeout: 15_000 });
  await operation.click();
  await expect(operation).toHaveAttribute('aria-pressed', 'true');
  const request = logs.getByRole('table', { name: 'Recent requests' }).getByRole('row').filter({ hasText: 'req_7c1a' });
  await expect(request).toBeVisible();
  await request.click();
  // No spans: its logs in time order, with how long after the first each came.
  const inspector = logs.getByRole('complementary', { name: 'POST /checkout · req_7c1a' });
  await expect(inspector.getByText(/^3 retained logs with this request id/)).toBeVisible();
  await expect(inspector.getByRole('button', { name: /Authorizing card/ })).toBeVisible();
  await expect(inspector.getByRole('button', { name: 'Waterfall' })).toBeDisabled();
});

test('Fix on an error row hands it to an agent, and the panel follows the fix in a banner', async ({ vscode }) => {
  await showLogs(vscode);
  const [, , failed] = LINES;
  const shown = row(vscode, failed.message);
  await shown.hover();
  await shown.getByRole('button', { name: '✦ Fix' }).click();

  // The error's run is shared first; then the agent is chosen, here the prompt copied for any agent.
  await vscode.window.getByRole('option', { name: /Copy prompt for another agent/ }).click();
  const banner = vscode.logs.getByRole('region', { name: 'Fix in progress' });
  await expect(banner).toContainText(`Fixing ‘${failed.message}’ with your agent`, { timeout: 15_000 });
  await expect(banner).toContainText('Waiting for changes');
  await expect(vscode.logs.locator('#shareAgent')).toContainText('Shared');
  await expect(vscode.logs.locator('#inspector'), 'Fix does not open the row').toBeHidden();

  await banner.getByRole('button', { name: 'Dismiss' }).click();
  await expect(banner).toBeHidden();
});
