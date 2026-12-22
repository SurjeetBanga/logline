import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test as base, type ElectronApplication, type FrameLocator, type Page } from '@playwright/test';

// A real VS Code, started with Playwright's Electron support, with the compiled extension loaded from this folder
// through --extensionDevelopmentPath. Each test gets a fresh profile, extensions folder, home folder, and workspace,
// so it starts as a first install does. global-setup.ts finds or downloads the VS Code it runs.

const repository = resolve(__dirname, '..', '..', '..');

export interface VsCode {
  app: ElectronApplication;
  window: Page;
  /** The workspace folder VS Code opened. */
  workspace: string;
  /** Replaces the user settings, which VS Code applies as soon as it sees the file change. */
  setUserSettings(settings: Record<string, unknown>): Promise<void>;
  /**
   * The Logs view's page, inside the two iframes VS Code puts a webview in. Only while the view has one webview: after a
   * command moves the view, use `viewIn`.
   */
  logs: FrameLocator;
  /**
   * Waits until the Logs view has one webview, in this part of the workbench (`panel`, `auxiliarybar`, ...), showing its
   * table, and the first-run welcome with `welcome`. Returns that webview's page, pinned to it.
   */
  viewIn(part: string, options?: { welcome?: boolean }): Promise<FrameLocator>;
  /** Runs a Command Palette command by its title, such as `Logline: Show Logs`. */
  runCommand(title: string): Promise<void>;
}

/** Every webview of this extension: VS Code's iframe that hosts it. */
export const LOGLINE = 'iframe.webview[src*="extensionId=surjeetbanga.logline"]';
const VIEW = `${LOGLINE}[src*="purpose=webviewView"]`;

/** The page in a webview: VS Code's iframe, then the page's own. VS Code draws webviews above the workbench's parts. */
export const pageOf = (window: Page, iframe: string) => window.frameLocator(iframe).frameLocator('#active-frame');

/** Where a webview is: the part of the workbench whose area holds its center. */
export async function partOf(window: Page, iframe: string): Promise<string> {
  // Without a limit, a frame VS Code has removed would keep this waiting for the test's whole timeout.
  const box = await window.locator(iframe).boundingBox({ timeout: 2_000 });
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

/**
 * Moving the Logs view drops its webview and makes another. A check already waiting inside the old frame ends with
 * "Target page, context or browser has been closed" when VS Code removes it, and while both frames are there the
 * selector matches two. So each attempt waits for a single frame, pins every check to that frame by its webview id,
 * and starts again until the frame in the expected part answers.
 */
async function viewIn(window: Page, part: string, { welcome = false } = {}): Promise<FrameLocator> {
  let pinned = '';
  await expect(async () => {
    const views = window.locator(VIEW);
    await expect(views).toHaveCount(1, { timeout: 5_000 });
    const src = await views.getAttribute('src', { timeout: 2_000 });
    const id = src && new URL(src).searchParams.get('id');
    if (!id) throw new Error(`The Logs view's webview has no id: ${src}`);
    const frame = `${VIEW}[src*="${id}"]`;
    expect(await partOf(window, frame)).toBe(part);
    const logs = pageOf(window, frame);
    if (welcome)
      await expect(logs.getByRole('heading', { name: 'Welcome to Logline' })).toBeVisible({ timeout: 5_000 });
    await expect(logs.getByRole('region', { name: 'Log events' })).toBeVisible({ timeout: 5_000 });
    pinned = frame;
    // The first load starts the extension and its first webview, which takes longer on a slow runner.
  }).toPass({ timeout: welcome ? 40_000 : 30_000 });
  return pageOf(window, pinned);
}

/** A port nothing listens on, so the OpenTelemetry receiver never meets a collector already running here. */
async function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer()
      .once('error', fail)
      .listen(0, '127.0.0.1', () => {
        const address = server.address();
        server.close(() => done(typeof address === 'object' && address ? address.port : 0));
      });
  });
}

export const test = base.extend<{ vscode: VsCode }>({
  vscode: async ({ playwright }, use, testInfo) => {
    const executable = process.env.LOGLINE_E2E_VSCODE;
    if (!executable) throw new Error('No VS Code to run: start the tests with npm run test:e2e.');
    const root = await mkdtemp(join(tmpdir(), 'logline-e2e-'));
    const workspace = join(root, 'workspace');
    const home = join(root, 'home');
    await mkdir(join(workspace, '.vscode'), { recursive: true });
    await mkdir(join(root, 'profile', 'User'), { recursive: true });
    await mkdir(home);
    const settingsFile = join(root, 'profile', 'User', 'settings.json');
    const setUserSettings = (settings: Record<string, unknown>) =>
      writeFile(
        settingsFile,
        JSON.stringify({
          'telemetry.telemetryLevel': 'off',
          'update.mode': 'none',
          'extensions.autoCheckUpdates': false,
          'extensions.autoUpdate': false,
          'workbench.startupEditor': 'none',
          'workbench.tips.enabled': false,
          'workbench.secondarySideBar.defaultVisibility': 'hidden',
          'chat.disableAIFeatures': true,
          'window.restoreWindows': 'none',
          ...settings,
        }),
      );
    await setUserSettings({});
    await writeFile(
      join(workspace, '.vscode', 'settings.json'),
      // Neither of the receiver's usual ports, which another program on this machine may be using.
      JSON.stringify({ 'logline.otlp.port': await freePort(), 'logline.otlp.grpcPort': 0 }),
    );

    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env))
      if (value !== undefined && !key.startsWith('VSCODE_') && key !== 'ELECTRON_RUN_AS_NODE') env[key] = value;
    // The extension installs its MCP server and agent discovery files under the home folder: keep them in this run's.
    Object.assign(env, { HOME: home, USERPROFILE: home });

    const app = await playwright._electron.launch({
      executablePath: executable,
      env,
      args: [
        // CI containers have no sandbox support.
        '--no-sandbox',
        '--disable-gpu-sandbox',
        '--user-data-dir',
        join(root, 'profile'),
        '--extensions-dir',
        join(root, 'extensions'),
        '--extensionDevelopmentPath',
        repository,
        // With HOME moved, macOS cannot find the login keychain and asks to create one: keep secrets in memory.
        // The Chromium switch goes before a known option, or VS Code reads the next argument as its value.
        '--use-inmemory-secretstorage',
        ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
        '--disable-workspace-trust',
        '--skip-welcome',
        '--skip-release-notes',
        '--new-window',
        workspace,
      ],
    });
    const context = app.context();
    const errors: string[] = [];
    try {
      await context.tracing.start({ screenshots: true, snapshots: true, title: testInfo.title });
      const window = await app.firstWindow();
      // Errors in the Logs panel, a Content Security Policy violation among them, fail the test after its checks.
      // Chromium's note that a cross-origin frame may not autofocus is about VS Code's frames, not the panel.
      window.on('console', (message) => {
        const fromPanel =
          message.location().url.startsWith('vscode-webview://') || /Content Security Policy/.test(message.text());
        if (message.type() === 'error' && fromPanel && !/Blocked autofocusing/.test(message.text()))
          errors.push(message.text());
      });
      const vscode: VsCode = {
        app,
        window,
        workspace,
        setUserSettings,
        // The outer iframe is VS Code's host for the view; the page itself is in the frame it activates.
        logs: pageOf(window, VIEW),
        viewIn: (part, options) => viewIn(window, part, options),
        runCommand: async (title) => {
          // A text box in current VS Code, a combo box in older builds.
          const name = /type the name of a command/i;
          const input = window.getByRole('textbox', { name }).or(window.getByRole('combobox', { name }));
          // The command itself, not the first fuzzy match: its name may be followed by its keybinding.
          const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const command = window.getByRole('option', { name: new RegExp(`^${escaped}(,|$)`) });
          // The palette lists the commands there are when it opens. Opened before VS Code has added the extension's,
          // it never shows them, so close it and open it again until the command is there.
          await expect(async () => {
            await window.keyboard.press('F1');
            await expect(input).toBeVisible({ timeout: 5_000 });
            try {
              // Short, as a view that takes the focus late closes the palette, and it is then opened again.
              await input.fill(`>${title}`, { timeout: 3_000 });
              await expect(command, `the Command Palette lists ${title}`).toBeVisible({ timeout: 3_000 });
            } catch (error) {
              if (await input.isVisible()) await window.keyboard.press('Escape');
              await expect(input).toBeHidden({ timeout: 5_000 });
              throw error;
            }
          }).toPass({ timeout: 30_000 });
          await command.click();
        },
      };
      // The workbench is ready once its status bar is drawn.
      await expect(window.getByRole('status').first()).toBeVisible({ timeout: 60_000 });
      await use(vscode);
      expect(errors, 'errors in the Logs panel').toEqual([]);
    } finally {
      if (testInfo.status !== testInfo.expectedStatus || errors.length) {
        const window = app.windows()[0];
        if (window) {
          const screenshot = testInfo.outputPath('failure.png');
          await window.screenshot({ path: screenshot }).catch(() => undefined);
          await testInfo.attach('screenshot', { path: screenshot, contentType: 'image/png' }).catch(() => undefined);
        }
        const trace = testInfo.outputPath('trace.zip');
        await context.tracing.stop({ path: trace });
        await testInfo.attach('trace', { path: trace, contentType: 'application/zip' });
      } else {
        await context.tracing.stop();
      }
      await app.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
});

export { expect };
