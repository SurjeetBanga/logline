import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { downloadAndUnzipVSCode } from '@vscode/test-electron';

// Captures what VS Code gives a webview in each of its default themes, for the Logs panel's browser tests: the
// --vscode-* properties, the body's theme class and data attributes, and VS Code's default webview styles. Starts
// VS Code once per theme with src/test/theme-capture.ts as its test runner, and writes src/test/ui/themes/.
// Run `npm run test:themes`. VSCODE_VERSION picks the build (stable by default).

const THEMES = {
  'dark-modern': 'Dark Modern',
  'light-modern': 'Light Modern',
  'dark-high-contrast': 'Default High Contrast',
  'light-high-contrast': 'Default High Contrast Light',
};
const out = path.resolve('src/test/ui/themes');
const version = process.env.VSCODE_VERSION ?? 'stable';
const executable = await downloadAndUnzipVSCode({ version, cachePath: path.resolve('.vscode-test') });
await mkdir(out, { recursive: true });

let defaultStyles;
for (const [file, theme] of Object.entries(THEMES)) {
  const captured = await capture(theme);
  if (defaultStyles !== undefined && captured.defaultStyles !== defaultStyles)
    throw new Error(`VS Code's default webview styles differ in ${theme}`);
  defaultStyles = captured.defaultStyles;
  const { bodyClass, attributes, variables } = captured;
  const json = { theme, vscode: captured.version, platform: process.platform, bodyClass, attributes, variables };
  await writeFile(path.join(out, `${file}.json`), `${JSON.stringify(json, null, 2)}\n`);
  console.log(`${theme}: ${Object.keys(variables).length} variables, ${bodyClass.join(' ')}`);
}
await writeFile(path.join(out, 'webview-defaults.css'), `${defaultStyles.trim()}\n`);

async function capture(theme) {
  const root = await mkdtemp(path.join(tmpdir(), 'logline-theme-'));
  try {
    // A bare extension to develop, so the test runner can start without loading Logline itself.
    const extension = path.join(root, 'extension');
    await mkdir(extension);
    await writeFile(
      path.join(extension, 'package.json'),
      JSON.stringify({ name: 'theme-capture', publisher: 'logline', version: '0.0.0', engines: { vscode: '*' } }),
    );
    await mkdir(path.join(root, 'profile', 'User'), { recursive: true });
    await writeFile(
      path.join(root, 'profile', 'User', 'settings.json'),
      JSON.stringify({
        'workbench.colorTheme': theme,
        // VS Code would otherwise follow the operating system's light or dark appearance.
        'window.autoDetectColorScheme': false,
        'window.autoDetectHighContrast': false,
        'telemetry.telemetryLevel': 'off',
        'update.mode': 'none',
        'extensions.autoCheckUpdates': false,
        'workbench.startupEditor': 'none',
      }),
    );
    const result = path.join(root, 'result.json');
    const env = { ...process.env, LOGLINE_THEME: theme, LOGLINE_THEME_RESULT: result };
    for (const key of Object.keys(env))
      if (key.startsWith('VSCODE_') || key === 'ELECTRON_RUN_AS_NODE') delete env[key];
    const args = [
      '--no-sandbox',
      '--disable-gpu-sandbox',
      '--user-data-dir',
      path.join(root, 'profile'),
      '--extensions-dir',
      path.join(root, 'extensions'),
      '--extensionDevelopmentPath',
      extension,
      '--extensionTestsPath',
      path.resolve('out-tests/test/theme-capture.js'),
      '--use-inmemory-secretstorage',
      ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
      '--disable-workspace-trust',
      '--skip-welcome',
      '--skip-release-notes',
      '--disable-extensions',
    ];
    const child = spawn(executable, args, { env, stdio: 'inherit' });
    const timeout = setTimeout(() => child.kill(), 120000);
    try {
      await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`VS Code exited with ${code}`))));
      });
    } finally {
      clearTimeout(timeout);
    }
    const captured = JSON.parse(await readFile(result, 'utf8'));
    if (!captured.passed) throw new Error(`${theme}: ${captured.error}`);
    return captured;
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
