import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { fakeVscode, type VscodeFake } from './test/vscode-fake';
import { withVscode } from './test/vscode-mock';

/** The parts of VS Code every host has, for a window to start in. */
const basics = {
  window: { registerWebviewViewProvider: () => ({ dispose() {} }) },
  tasks: {
    registerTaskProvider: () => ({ dispose() {} }),
    onDidStartTask: () => ({ dispose() {} }),
    onDidStartTaskProcess: () => ({ dispose() {} }),
    onDidEndTaskProcess: () => ({ dispose() {} }),
    onDidEndTask: () => ({ dispose() {} }),
  },
} satisfies VscodeFake;
// A host without a status bar or editor features: only what every window starts.
const fake = fakeVscode({
  ...basics,
  window: { ...basics.window, createTerminal: undefined },
  workspace: { onDidOpenTextDocument: undefined },
  extensions: { getExtension: undefined },
});
fake.statusBar.available = false;
const { activate, deactivate, opensPanelOnInstall, offersAgentSetup, walkthroughListDelay } = withVscode(
  fake.vscode,
  () => require('./extension') as typeof import('./extension'),
);

test('activation registers the provider, command/task surfaces, autostart, and idempotent shutdown', async () => {
  // Activation starts the agent bridge, which writes under the home directory: HOME on Unix, USERPROFILE on Windows.
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  const home = mkdtempSync(join(tmpdir(), 'logline-home-'));
  process.env.HOME = process.env.USERPROFILE = home;
  try {
    const extensionPath = mkdtempSync(join(tmpdir(), 'logline-extension-'));
    mkdirSync(join(extensionPath, 'out'));
    writeFileSync(join(extensionPath, 'out', 'mcp.js'), '// stand-in for the bundled MCP server\n');
    const context = {
      extensionUri: { fsPath: extensionPath },
      subscriptions: [],
      globalState: { get: (_key: string, fallback: unknown) => fallback, update: async () => undefined },
    } as any;
    const result = activate(context);
    assert.ok(result.provider);
    assert.equal(fake.commands.registered.size, 74);
    assert.ok(context.subscriptions.length >= 20);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(existsSync(join(home, '.logline', 'mcp.js')), 'the MCP server script is installed at a stable path');
    assert.equal(readdirSync(join(home, '.logline', 'agents')).length, 1, 'the window publishes how agents reach it');
    await deactivate();
    await deactivate();
    for (const disposable of context.subscriptions) disposable.dispose?.();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(
      readdirSync(join(home, '.logline', 'agents')).length,
      0,
      'closing the window removes its discovery file',
    );
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('activation adds editor features where the host supports them, and follows the agents setting', async () => {
  const disposable = () => ({ dispose() {} });
  const rich = fakeVscode({
    ...basics,
    languages: {
      registerCodeLensProvider: disposable,
      registerHoverProvider: disposable,
      registerCodeActionsProvider: disposable,
      createDiagnosticCollection: () => ({ set() {}, delete() {}, clear() {}, dispose() {} }),
    },
    debug: { addBreakpoints() {}, removeBreakpoints() {}, breakpoints: [], onDidChangeBreakpoints: disposable },
    workspace: {
      createFileSystemWatcher: () => ({
        onDidChange: disposable,
        onDidCreate: disposable,
        onDidDelete: disposable,
        dispose() {},
      }),
      findFiles: async () => [],
    },
    window: {
      ...basics.window,
      createTextEditorDecorationType: () => ({ key: 'decoration', dispose() {} }),
      onDidChangeActiveTextEditor: disposable,
    },
  });
  /** Logline's settings, by their keys without `logline.`. */
  const settings = {
    set externalAgents(value: boolean) {
      rich.settings.set('logline.externalAgents', value);
    },
  };
  // Every module must load again with this VS Code, not come from the first test's cache.
  for (const key of Object.keys(require.cache))
    if (/[\\/]out-tests[\\/]/.test(key) && !/\.test\.js$|vscode-mock|vscode-fake/.test(key)) delete require.cache[key];
  const extension = withVscode(rich.vscode, () => require('./extension') as typeof import('./extension'));

  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = process.env.USERPROFILE = mkdtempSync(join(tmpdir(), 'logline-home-'));
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (message: string) => warnings.push(message);
  try {
    const extensionPath = mkdtempSync(join(tmpdir(), 'logline-extension-'));
    mkdirSync(join(extensionPath, 'out'));
    writeFileSync(join(extensionPath, 'out', 'mcp.js'), '// stand-in for the bundled MCP server\n');
    const context = {
      extensionUri: { fsPath: extensionPath },
      subscriptions: [] as { dispose?: () => unknown }[],
      globalState: { get: (_key: string, fallback: unknown) => fallback, update: async () => undefined },
    } as any;
    extension.activate(context);
    const controller = (context.subscriptions as any[]).find((item) => item?.constructor?.name === 'LogsController');
    assert.ok(controller.lens, 'CodeLens hosts get log lenses');
    assert.ok(controller.doctor, 'hosts with diagnostics get the log doctor');
    assert.ok(controller.gitChanges, 'hosts with extensions get changed-line tracking');
    assert.ok(controller.breakpoints, 'hosts with breakpoints get log breakpoints');
    assert.equal(typeof controller.debug.onEvent, 'function', 'debug output reaches log breakpoints');
    const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
    await settle();
    assert.equal(controller.agentBridge.running, true);

    // Other settings leave the bridge alone; turning external agents off stops it.
    settings.externalAgents = false;
    rich.settings.fire('logline.otlp.port');
    await settle();
    assert.equal(controller.agentBridge.running, true);
    rich.settings.fire('logline.externalAgents');
    await settle();
    assert.equal(controller.agentBridge.running, false);

    // Turned back on without the bundled MCP script: the failure is reported, not thrown.
    rmSync(join(extensionPath, 'out', 'mcp.js'));
    settings.externalAgents = true;
    rich.settings.fire('logline.externalAgents');
    await settle();
    assert.match(warnings.join('\n'), /Logline could not start the agent bridge/);
    assert.equal(controller.agentBridge.running, false);

    await extension.deactivate();
    for (const item of context.subscriptions) item.dispose?.();
  } finally {
    console.warn = warn;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('only a new local install in a real editor opens the Logs panel', () => {
  const production = 1;
  const development = 2;
  assert.equal(opensPanelOnInstall(true, production, undefined), true);
  assert.equal(opensPanelOnInstall(false, production, undefined), false, 'not on an upgrade or in a second window');
  assert.equal(opensPanelOnInstall(true, production, 'codespaces'), false, 'not on a remote host');
  assert.equal(opensPanelOnInstall(true, development, undefined), false, 'not in development or tests');
  assert.equal(opensPanelOnInstall(true, undefined, undefined), false);
});

test('an install that opens the Logs panel lists the Get started walkthrough only once VS Code stopped looking to open it', () => {
  assert.ok(walkthroughListDelay(true) > 5_000, 'VS Code opens an install’s walkthrough when it is listed within 5 s');
  assert.equal(
    walkthroughListDelay(false),
    0,
    'listed at once on a later start, or where the panel does not open, such as on a remote host, so VS Code opens it',
  );
});

test('the agent setup is offered in a settled local install, not the session that installs Logline', () => {
  const production = 1;
  assert.equal(offersAgentSetup(false, production, undefined), true);
  assert.equal(offersAgentSetup(true, production, undefined), false, 'the welcome comes first');
  assert.equal(offersAgentSetup(false, production, 'ssh-remote'), false, 'not on a remote host');
  assert.equal(offersAgentSetup(false, 2, undefined), false, 'not in development or tests');
});
