import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { loadTheme } from './panel';
import type { OverviewView } from '../../protocol/overview';

// The side-bar overview in a real browser: no horizontal scroll from 170px to wide, and a click on a source
// posts showSource. The page is media/overview.html filled as src/vscode/webview-html.ts fills it.

const media = join(__dirname, '..', '..', '..', 'media');
const origin = 'https://logline.test';
const defaults = readFileSync(join(__dirname, 'themes', 'webview-defaults.css'), 'utf8');
const html = readFileSync(join(media, 'overview.html'), 'utf8')
  .replace('<head>', `<head><link rel="stylesheet" href="${origin}/vscode-defaults.css" />`)
  .replace(
    /\{\{([A-Z_]+)\}\}/g,
    (_, key: string) =>
      ({
        CSP_SOURCE: origin,
        NONCE: 'layout',
        STYLE_URI: `${origin}/overview.css`,
        SCRIPT_URI: `${origin}/overview.js`,
      })[key] ?? '',
  );

const long = 'a-very-long-source-name-that-must-ellipsize-instead-of-widening-the-page.log';
const view: OverviewView = {
  type: 'overview',
  logs: 12840,
  errors: 37,
  errorGroups: [
    {
      key: 'g1',
      message: "TypeError: Cannot read properties of undefined (reading 'coupon') at applyDiscount",
      count: 21,
      location: 'src/checkout/discount.ts:88',
      isNew: true,
    },
    { key: 'g2', message: 'ECONNREFUSED 127.0.0.1:5432', count: 12_400 },
    { key: 'g3', message: 'Unhandled rejection', count: 4 },
  ],
  errorGroupCount: 6,
  bytes: 42 * 1024 ** 2,
  maxBytes: 256 * 1024 ** 2,
  status: [
    { area: 'Terminals', state: 'ok', summary: 'Capturing every terminal in this window' },
    { area: 'Receiver', state: 'problem', summary: 'Not running', action: 'Start the receiver' },
    { area: 'Agents', state: 'off', summary: 'Not shared' },
  ],
  local: [
    { id: 'a', label: 'npm run dev', running: true, events: 9800, canStop: true },
    { id: 'b', label: long, running: false, events: 1234567 },
    { id: 'c', label: 'Browser', running: true, events: 12 },
  ],
  connections: [{ id: 'd', label: 'production-logs', running: false, events: 5 }],
  run: {
    runs: [
      {
        id: 'a',
        label: 'npm run dev',
        kind: 'process',
        state: 'running',
        startedAt: Date.now() - 240_000,
        url: 'http://localhost:5173/',
        errors: 2,
        canStop: true,
        canRerun: true,
      },
      {
        id: 'b',
        label: long,
        kind: 'process',
        state: 'failed',
        exitCode: 1,
        startedAt: Date.now() - 60_000,
        endedAt: Date.now() - 12_000,
        errors: 3,
        canRerun: true,
      },
    ],
    runnables: [{ id: 'run:npm:app:dev', name: 'dev', origin: 'npm', file: 'package.json', command: 'npm run dev' }],
    preferred: 'run:npm:app:dev',
  },
  fixes: [
    {
      id: '1',
      message: "TypeError: Cannot read properties of undefined (reading 'coupon') at applyDiscount",
      location: 'src/checkout/discount.ts:88',
      agent: 'Claude Code',
      phase: 'checking',
      files: 2,
      source: 'npm test',
      rerun: true,
    },
    {
      id: '2',
      message: long,
      agent: 'GitHub Copilot',
      phase: 'failing',
      files: 1,
      source: long,
      occurrences: 3,
    },
  ],
  requests: {
    list: [
      { operation: 'POST /api/checkout', count: 3, status: 500, ms: 1240, failed: true, slow: true, trace: true },
      { operation: 'GET /api/cart', count: 1, status: 200, ms: 38, failed: false, slow: false, trace: false },
      { operation: 'GET /api/products/*', count: 12, status: 200, ms: 112, failed: false, slow: false, trace: true },
      { operation: 'POST /api/login', count: 2, status: 401, ms: 20, failed: false, slow: false, trace: false },
      { operation: `GET /api/${long}`, count: 1, status: 200, ms: 3010, failed: false, slow: true, trace: false },
    ],
    total: 48,
    failed: 1,
    slow: 2,
  },
  ai: {
    sessionsEnabled: true,
    sessions: [
      {
        id: 'r1',
        serverId: 'agent:claude-code',
        agent: 'Claude Code',
        title: 'Fix the checkout 500 that only happens when a coupon is applied to a subscription',
        model: 'claude-opus-5-5',
        tokens: { input: 12_400, output: 3_200, cached: 410_000 },
        toolCalls: 42,
        failedCalls: 3,
        lastAt: Date.now() - 60_000,
      },
      {
        id: 'r2',
        serverId: 'agent:codex',
        agent: 'Codex',
        title: 'Add retries to the payment client',
        tokens: { input: 800, output: 240, cached: 0 },
        toolCalls: 7,
        failedCalls: 0,
        lastAt: Date.now() - 3600_000,
      },
      {
        id: 'r3',
        serverId: 'agent:copilot',
        agent: 'Copilot',
        title: 'Copilot',
        tokens: { input: 0, output: 0, cached: 0 },
        toolCalls: 0,
        failedCalls: 0,
      },
    ],
    sharing: { active: true, sources: 2 },
    agents: ['Claude Code', 'Cursor with a rather long client name'],
  },
};

for (const width of [170, 220, 420]) {
  test(`the overview fits at ${width}px and a source opens its logs`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
    await page.setViewportSize({ width, height: 700 });
    await page.route(`${origin}/**`, (route) => {
      const name = new URL(route.request().url()).pathname.slice(1);
      if (name === '') return route.fulfill({ contentType: 'text/html', body: html });
      if (name === 'vscode-defaults.css') return route.fulfill({ contentType: 'text/css', body: defaults });
      return route.fulfill({ path: join(media, name) });
    });
    const { bodyClass, attributes, variables } = loadTheme('dark-modern');
    await page.addInitScript(
      ({ bodyClass, attributes, variables }) => {
        const observer = new MutationObserver(() => {
          const { documentElement: root, body } = document;
          if (!root || !body) return;
          for (const [name, value] of Object.entries(variables)) root.style.setProperty(name, value);
          body.classList.add(...bodyClass);
          for (const [name, value] of Object.entries(attributes)) body.setAttribute(name, value);
          observer.disconnect();
        });
        observer.observe(document, { childList: true, subtree: true });
        const posted: unknown[] = [];
        Object.assign(window, {
          posted,
          acquireVsCodeApi: () => ({
            getState: () => JSON.parse(sessionStorage.getItem('saved') ?? 'null'),
            setState: (saved: unknown) => sessionStorage.setItem('saved', JSON.stringify(saved)),
            postMessage: (message: unknown) => posted.push(message),
          }),
        });
      },
      { bodyClass, attributes, variables },
    );
    await page.goto(`${origin}/`);
    const posted = () => page.evaluate(() => (window as unknown as { posted: unknown[] }).posted);
    expect(await posted()).toEqual([{ type: 'ready' }]);
    await page.evaluate((data) => window.postMessage(data, '*'), view);
    await expect(page.getByRole('button', { name: /^npm run dev \d/ })).toBeVisible();

    const fits = async (step: string) => {
      const { scrollWidth, clientWidth } = await page.evaluate(() => {
        const { scrollWidth, clientWidth } = document.scrollingElement!;
        return { scrollWidth, clientWidth };
      });
      expect(scrollWidth, `${step}: the page is ${scrollWidth}px wide in ${clientWidth}px`).toBeLessThanOrEqual(
        clientWidth,
      );
    };
    await fits('Local');
    await page.getByRole('button', { name: 'Filter sources' }).click();
    await expect(page.getByRole('menu')).toBeVisible();
    await fits('Filter menu');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Filter sources' })).toBeFocused();
    // In a side bar shorter than the menu, all of the menu is still in sight.
    await page.setViewportSize({ width, height: 320 });
    await page.getByRole('button', { name: 'Filter sources' }).click();
    const box = (await page.getByRole('menu').boundingBox())!;
    expect(box.y, 'the menu starts in the view').toBeGreaterThanOrEqual(0);
    expect(box.y + box.height, 'the menu ends in the view').toBeLessThanOrEqual(320);
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width, height: 700 });
    // The sessions menu fits the same way, and closes with focus back on its button.
    await page.getByRole('button', { name: 'Filter sessions' }).click();
    await expect(page.getByRole('menu', { name: 'Filter and sort sessions' })).toBeVisible();
    await fits('Sessions menu');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Filter sessions' })).toBeFocused();
    await page.setViewportSize({ width, height: 320 });
    await page.getByRole('button', { name: 'Filter sessions' }).click();
    const sessionsBox = (await page.getByRole('menu', { name: 'Filter and sort sessions' }).boundingBox())!;
    expect(sessionsBox.y, 'the sessions menu starts in the view').toBeGreaterThanOrEqual(0);
    expect(sessionsBox.y + sessionsBox.height, 'the sessions menu ends in the view').toBeLessThanOrEqual(320);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Filter sessions' })).toBeFocused();
    await page.setViewportSize({ width, height: 700 });
    await page.getByRole('tab', { name: /Connections/ }).click();
    await fits('Connections');
    await page.getByRole('tab', { name: /Local/ }).click();
    await page.getByRole('button', { name: /Sources/ }).click();
    await fits('Sources collapsed');
    await page.getByRole('button', { name: /Sources/ }).click();
    // The Sessions group folds and opens again, with no sideways scroll either way.
    const sessionsGroup = page.getByRole('button', { name: /^Sessions/ });
    await sessionsGroup.click();
    await expect(sessionsGroup).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('button', { name: 'Filter sessions' })).toHaveCount(0);
    await fits('Sessions collapsed');
    await sessionsGroup.click();
    await expect(page.getByRole('button', { name: 'Filter sessions' })).toBeVisible();
    await fits('Sessions expanded');

    await page.getByRole('button', { name: /^npm run dev \d/ }).click();
    expect(await posted()).toContainEqual({ type: 'showSource', id: 'a' });
    const sources = page.locator('#section-sources');
    await sources.getByRole('button', { name: /^npm run dev \d/ }).hover();
    await sources.getByRole('button', { name: 'Stop npm run dev' }).click();
    expect(await posted()).toContainEqual({ type: 'stopSource', id: 'a' });

    // The Run section: its address opens, a running run restarts, and an ended one reruns.
    const run = page.locator('#section-run');
    await run.getByRole('button', { name: 'localhost:5173' }).click();
    expect(await posted()).toContainEqual({ type: 'openUrl', id: 'a' });
    await run.getByRole('button', { name: 'Restart npm run dev' }).click();
    await run.getByRole('button', { name: `Rerun ${long}` }).click();
    expect(await posted()).toContainEqual({ type: 'rerun', id: 'b' });
    await run.getByRole('button', { name: 'Stop npm run dev' }).click();
    await page.getByRole('button', { name: 'Run…' }).click();
    expect(await posted()).toContainEqual({ type: 'command', command: 'pickRunnable' });

    expect(errors, 'errors in the overview').toEqual([]);
  });
}

test('the Requests section lists the requests, narrows to the failed ones, and a row shows its logs', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  await page.setViewportSize({ width: 420, height: 700 });
  await page.route(`${origin}/**`, (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (name === '') return route.fulfill({ contentType: 'text/html', body: html });
    if (name === 'vscode-defaults.css') return route.fulfill({ contentType: 'text/css', body: defaults });
    return route.fulfill({ path: join(media, name) });
  });
  const { bodyClass, attributes, variables } = loadTheme('dark-modern');
  await page.addInitScript(
    ({ bodyClass, attributes, variables }) => {
      const observer = new MutationObserver(() => {
        const { documentElement: root, body } = document;
        if (!root || !body) return;
        for (const [name, value] of Object.entries(variables)) root.style.setProperty(name, value);
        body.classList.add(...bodyClass);
        for (const [name, value] of Object.entries(attributes)) body.setAttribute(name, value);
        observer.disconnect();
      });
      observer.observe(document, { childList: true, subtree: true });
      const posted: unknown[] = [];
      Object.assign(window, {
        posted,
        acquireVsCodeApi: () => ({
          getState: () => JSON.parse(sessionStorage.getItem('saved') ?? 'null'),
          setState: (saved: unknown) => sessionStorage.setItem('saved', JSON.stringify(saved)),
          postMessage: (message: unknown) => posted.push(message),
        }),
      });
    },
    { bodyClass, attributes, variables },
  );
  await page.goto(`${origin}/`);
  const posted = () => page.evaluate(() => (window as unknown as { posted: unknown[] }).posted);
  await page.evaluate((data) => window.postMessage(data, '*'), view);
  const requests = page.locator('#section-requests');
  await expect(requests.getByRole('button', { name: /500 POST \/api\/checkout/ })).toBeVisible();
  await expect(requests.getByRole('button', { name: /200 GET \/api\/cart/ })).toBeVisible();
  await expect(requests.getByRole('button', { name: 'Failed 1' })).toHaveAttribute('aria-pressed', 'false');
  await requests.getByRole('button', { name: 'Failed 1' }).click();
  await expect(requests.getByRole('button', { name: 'Failed 1' })).toHaveAttribute('aria-pressed', 'true');
  await expect(requests.getByRole('button', { name: /200 GET \/api\/cart/ })).toHaveCount(0);
  await requests.getByRole('button', { name: /500 POST \/api\/checkout/ }).click();
  expect(await posted()).toContainEqual({ type: 'showRequest', operation: 'POST /api/checkout' });
  await requests.getByRole('button', { name: 'Open the trace of POST /api/checkout' }).click();
  expect(await posted()).toContainEqual({ type: 'showRequest', operation: 'POST /api/checkout', trace: true });
  expect(errors, 'errors in the overview').toEqual([]);
});
