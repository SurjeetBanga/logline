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
  /** The Logs panel's page, inside the two iframes VS Code puts a webview in. */
  logs: FrameLocator;
  /** Runs a Command Palette command by its title, such as `Logline: Show Logs`. */
  runCommand(title: string): Promise<void>;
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
      JSON.stringify({ 'logline.otlp.port': await freePort() }),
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
        logs: window
          .frameLocator('iframe.webview[src*="extensionId=surjeetbanga.logline"][src*="purpose=webviewView"]')
          .frameLocator('#active-frame'),
        runCommand: async (title) => {
          await window.keyboard.press('F1');
          // A text box in current VS Code, a combo box in older builds.
          const name = /type the name of a command/i;
          const input = window.getByRole('textbox', { name }).or(window.getByRole('combobox', { name }));
          await expect(input).toBeVisible();
          await input.fill(`>${title}`);
          // The command itself, not the first fuzzy match: its name may be followed by its keybinding.
          const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          await window.getByRole('option', { name: new RegExp(`^${escaped}(,|$)`) }).click();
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
