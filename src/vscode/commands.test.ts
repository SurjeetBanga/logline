import assert from 'node:assert/strict';
import test from 'node:test';
import type * as vscode from 'vscode';
import { fakeVscode, Uri } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

// What the commands did, in order: notices, commands run, and what the controller was asked to do.
const calls: { name: string; value?: unknown }[] = [];
let input: string | undefined = 'node server.js';
let folderPick: vscode.WorkspaceFolder | undefined;
let openDialog: Uri[] | undefined = [Uri.file('/workspace/app.log')];
let composeFiles: Uri[] = [Uri.file('/workspace/deploy/compose.yaml')];
const fake = fakeVscode({
  workspace: { findFiles: async () => composeFiles },
  window: {
    showWarningMessage: async (message: string) => void calls.push({ name: 'warning', value: message }),
    showInformationMessage: async (message: string) => void calls.push({ name: 'info', value: message }),
    showWorkspaceFolderPick: async () => folderPick,
    showOpenDialog: async () => openDialog,
  },
  commands: { executeCommand: async (name: string) => void calls.push({ name: 'command', value: name }) },
  tasks: { fetchTasks: async () => [] },
});
fake.workspace.folders = ['/workspace'];
fake.prompts.input = () => input;
const handlers = fake.commands.registered;
const { registerCommands, startAutoServers } = withVscode(
  fake.vscode,
  () => require('./commands') as typeof import('./commands'),
);

test('commands register the complete action surface and honor trust/focus/configuration', async () => {
  handlers.clear();
  calls.length = 0;
  fake.workspace.trusted = true;
  input = ' node server.js ';
  const ran: unknown[][] = [];
  const controller = {
    runner: {
      run: (...args: unknown[]) => {
        ran.push(args);
      },
    },
    stop: () => calls.push({ name: 'stop' }),
    transfer: {
      exportLogs: async () => calls.push({ name: 'export' }),
      importLogs: async () => calls.push({ name: 'import' }),
      exportForAI: async () => calls.push({ name: 'ai' }),
    },
    shareWithAgent: (...args: unknown[]) => calls.push({ name: 'share', value: args }),
    stopSharing: () => calls.push({ name: 'stopSharing' }),
    askCopilot: async () => {
      calls.push({ name: 'copilot' });
      return true;
    },
    terminalCapture: { availableTerminals: () => [], toggleSource: () => undefined },
    toggleTerminalCapture: async (enabled: boolean) => calls.push({ name: 'capture', value: enabled }),
    connections: Object.fromEntries(
      ['add', 'edit', 'query', 'runSql', 'tail', 'test', 'remove', 'openLink', 'allowAgents', 'revokeAgents'].map(
        (name) => [name, async (...args: unknown[]) => calls.push({ name: `connections.${name}`, value: args })],
      ),
    ),
    files: {
      follow: async (file: string) => {
        calls.push({ name: 'follow', value: file });
        return 'run';
      },
    },
  } as any;
  const guideCalls: string[] = [];
  const registrations = registerCommands(controller, (section) => guideCalls.push(section));
  assert.equal(handlers.size, 46);
  await handlers.get('logline.runCommand')!();
  for (const name of [
    'logline.stopCommand',
    'logline.export',
    'logline.import',
    'logline.exportForAI',
    'logline.convertTask',
    'logline.captureTask',
    'logline.showGuide',
    'logline.showWhatsNew',
    'logline.showLogs',
    'logline.enableTerminalCapture',
    'logline.disableTerminalCapture',
    'logline.shareWithAgent',
    'logline.shareSpecificRuns',
    'logline.stopSharing',
    'logline.askCopilot',
    'logline.manageTerminalCapture',
    'logline.followFile',
    'logline.openBrowser',
    'logline.followCompose',
  ])
    await handlers.get(name)!();
  assert.ok(calls.some((call) => call.name === 'follow' && call.value === '/workspace/app.log'));
  assert.equal(ran[0][0], 'node server.js');
  // Compose is followed without a shell, from the project's folder, with Docker timestamps.
  assert.deepEqual(ran[1].slice(0, 3), [
    'docker',
    '/workspace/deploy',
    { id: 'compose:/workspace/deploy/compose.yaml', label: 'Compose · deploy' },
  ]);
  assert.deepEqual(ran[1][5], [
    'compose',
    '-f',
    '/workspace/deploy/compose.yaml',
    'logs',
    '--follow',
    '--no-color',
    '--timestamps',
    '--tail',
    '200',
  ]);
  assert.deepEqual(guideCalls, ['guide', 'whatsNew']);
  // Connection commands pass a connection id from a command link through, and ignore anything else.
  await handlers.get('logline.addConnection')!();
  await handlers.get('logline.searchConnection')!('prod');
  await handlers.get('logline.runConnectionSql')!({ not: 'an id' });
  await handlers.get('logline.tailConnection')!('prod');
  await handlers.get('logline.testConnection')!();
  await handlers.get('logline.editConnection')!('prod');
  await handlers.get('logline.removeConnection')!('prod');
  await handlers.get('logline.openConnectionLink')!('prod');
  await handlers.get('logline.allowAgentConnection')!('prod');
  await handlers.get('logline.revokeAgentConnection')!();
  assert.deepEqual(
    calls.filter((call) => String(call.name).startsWith('connections.')),
    [
      { name: 'connections.add', value: [] },
      { name: 'connections.query', value: ['prod'] },
      { name: 'connections.runSql', value: [undefined] },
      { name: 'connections.tail', value: ['prod', ''] },
      { name: 'connections.test', value: [undefined] },
      { name: 'connections.edit', value: ['prod'] },
      { name: 'connections.remove', value: ['prod'] },
      { name: 'connections.openLink', value: ['prod'] },
      { name: 'connections.allowAgents', value: ['prod'] },
      { name: 'connections.revokeAgents', value: [undefined] },
    ],
  );
  assert.ok(calls.some((call) => call.name === 'command' && call.value === 'logline.showLogs'));
  // The capture commands go through the controller, as the panel's toggle does.
  assert.ok(calls.some((call) => call.name === 'capture' && call.value === true));
  assert.ok(calls.some((call) => call.name === 'capture' && call.value === false));
  for (const registration of registrations) registration.dispose();
  fake.workspace.trusted = false;
  input = 'blocked';
  registerCommands(controller);
  await handlers.get('logline.runCommand')!();
  assert.ok(calls.some((call) => call.name === 'warning' && String(call.value).includes('Trust')));
  assert.equal(ran.length, 2);
});

test('auto-start runs only trusted eligible saved servers with resolved cwd', () => {
  const ran: unknown[][] = [];
  const controller = {
    config: {
      get: (_key: string, _fallback: unknown) => [
        { id: 'api', label: 'API', command: 'npm start', autoStart: true, cwd: '${workspaceFolder}' },
        { id: 'off', label: 'Off', command: 'skip', autoStart: false },
      ],
    },
    runner: { run: (...args: unknown[]) => ran.push(args) },
  } as any;
  fake.workspace.trusted = true;
  startAutoServers(controller);
  assert.equal(ran.length, 1);
  assert.equal(ran[0][1], '/workspace');
  fake.workspace.trusted = false;
  startAutoServers(controller);
  assert.ok(calls.some((call) => call.name === 'warning' && String(call.value).includes('auto-start')));
});

test('commands stop at untrusted workspaces, cancelled pickers, and files Logline cannot follow', async () => {
  const ran: unknown[][] = [];
  const followed: string[] = [];
  const traces: string[] = [];
  const toggled: unknown[] = [];
  const toggledSources: string[] = [];
  const controller = {
    runner: { run: (...args: unknown[]) => ran.push(args) },
    files: { follow: async (file: string) => followed.push(file) },
    showTrace: async (id: string) => traces.push(id),
    toggleOtlp: (enabled: boolean) => toggled.push(enabled),
    connectAgent: async () => toggled.push('connect'),
    terminalCapture: {
      availableTerminals: () => [
        { id: 'zsh', label: 'zsh', ignored: false },
        { id: 'bash', label: 'bash', ignored: true },
      ],
      toggleSource: (id: string) => toggledSources.push(id),
    },
  } as any;
  const run = (name: string, ...args: unknown[]) => handlers.get(name)!(...args);
  const warnings = () => calls.filter((call) => call.name === 'warning').map((call) => String(call.value));
  try {
    handlers.clear();
    calls.length = 0;
    registerCommands(controller);

    // Untrusted: nothing runs, is followed, or is opened.
    fake.workspace.trusted = false;
    await run('logline.followFile');
    await run('logline.followCompose');
    assert.deepEqual(warnings(), [
      'Trust this workspace before following a log file.',
      'Trust this workspace before following a Docker Compose project.',
    ]);
    fake.workspace.trusted = true;

    // Run command: a blank command, and a cancelled folder pick with several folders, run nothing.
    input = '   ';
    await run('logline.runCommand');
    input = 'npm start';
    fake.workspace.folders = ['/a', '/b'];
    folderPick = undefined;
    await run('logline.runCommand');
    assert.equal(ran.length, 0);
    folderPick = fake.vscode.workspace.workspaceFolders![1];
    await run('logline.runCommand');
    assert.deepEqual(ran.pop()!.slice(0, 2), ['npm start', '/b']);

    // Follow file: remote files are refused, and a cancelled dialog does nothing.
    openDialog = [Uri.from({ scheme: 'vscode-remote', path: '/remote.log' })];
    await run('logline.followFile');
    assert.equal(warnings().at(-1), 'Logline can only follow files on the local filesystem.');
    openDialog = undefined;
    await run('logline.followFile');
    assert.deepEqual(followed, []);

    // Follow Compose: none found, several to choose from, and a cancelled choice.
    composeFiles = [];
    await run('logline.followCompose');
    assert.equal(warnings().at(-1), 'Logline found no compose.yaml or docker-compose.yml in this workspace.');
    composeFiles = [Uri.file('/workspace/compose.yaml'), Uri.file('/workspace/api/docker-compose.yml')];
    fake.prompts.pick = (items) => items[1];
    await run('logline.followCompose');
    assert.deepEqual(ran.pop()!.slice(0, 2), ['docker', '/workspace/api']);
    fake.prompts.pick = () => undefined;
    await run('logline.followCompose');
    assert.equal(ran.length, 0);

    // Show trace: an id from a link, one typed in, and one that is not a trace id.
    await run('logline.showTrace', '4bf92f3577b34da6a3ce929d0e0e4736');
    input = ' abc-123 ';
    await run('logline.showTrace');
    input = 'not a trace';
    await run('logline.showTrace');
    assert.deepEqual(traces, ['4bf92f3577b34da6a3ce929d0e0e4736', 'abc-123']);

    // The receiver and agent commands delegate to the controller.
    await run('logline.startOtlpReceiver');
    await run('logline.stopOtlpReceiver');
    await run('logline.connectAgent');
    assert.deepEqual(toggled, [true, false, 'connect']);

    // Manage terminal capture offers the opposite of each terminal's state and reports the change.
    let offered: { label: string }[] = [];
    fake.prompts.pick = (items) => {
      offered = items;
      return items[1];
    };
    await run('logline.manageTerminalCapture');
    assert.deepEqual(
      offered.map((item) => item.label),
      ['Ignore · zsh', 'Enable · bash'],
    );
    assert.deepEqual(toggledSources, ['bash']);
    assert.ok(calls.some((call) => call.name === 'info' && call.value === 'Terminal capture enabled for bash.'));
  } finally {
    fake.prompts.pick = () => undefined;
    fake.workspace.folders = ['/workspace'];
    folderPick = undefined;
    openDialog = [Uri.file('/workspace/app.log')];
    composeFiles = [Uri.file('/workspace/deploy/compose.yaml')];
    fake.workspace.trusted = true;
  }
});

test('Open in Logline follows the chosen files in full, and a terminal is captured from its menu', async () => {
  handlers.clear();
  calls.length = 0;
  fake.workspace.trusted = true;
  const recorded: unknown[] = [];
  const terminal = { name: 'zsh' };
  const window = fake.vscode.window as Record<string, unknown>;
  const controller = {
    files: {
      follow: async (file: string, options?: { tailBytes?: number }) =>
        calls.push({ name: 'follow', value: [file, options?.tailBytes] }),
    },
    transfer: {
      importFiles: async (uris: { fsPath: string }[]) =>
        calls.push({ name: 'import', value: uris.map((uri) => uri.fsPath) }),
    },
    terminalCapture: { resetTerminalIgnore: (value: unknown) => calls.push({ name: 'unignore', value }) },
    toggleTerminalCapture: async (enabled: boolean) => calls.push({ name: 'capture', value: enabled }),
    setUpForAgent: async () => calls.push({ name: 'agent' }),
  } as any;
  const usage = { command() {}, record: (event: string, properties: unknown) => recorded.push([event, properties]) };
  const registrations = registerCommands(controller, undefined, '', usage as any);
  const file = (fsPath: string, scheme = 'file') => ({ scheme, fsPath });
  const follows = () => calls.filter((call) => call.name === 'follow').map((call) => call.value);

  // The Explorer passes the clicked file and the whole selection.
  await handlers.get('logline.openInLogline')!(file('/w/a.log'), [file('/w/a.log'), file('/w/b.jsonl')]);
  assert.deepEqual(follows(), [
    ['/w/a.log', 8 * 1024 * 1024],
    ['/w/b.jsonl', 8 * 1024 * 1024],
  ]);
  assert.deepEqual(recorded.at(-1), ['entry', { from: 'explorer' }]);
  assert.equal(calls.at(-1)?.value, 'logline.showLogs');
  // An editor title passes its own file; the Command Palette uses the active editor.
  calls.length = 0;
  await handlers.get('logline.openInLogline')!(file('/w/c.log'));
  window.activeTextEditor = { document: { uri: file('/w/d.ndjson') } };
  await handlers.get('logline.openInLogline')!();
  assert.deepEqual(
    follows().map((value) => (value as unknown[])[0]),
    ['/w/c.log', '/w/d.ndjson'],
  );
  assert.deepEqual(recorded.at(-1), ['entry', { from: 'editor' }]);
  // A file that is not on disk cannot be followed; with no file at all, the picker opens.
  calls.length = 0;
  await handlers.get('logline.openInLogline')!(file('/w/remote.log', 'vscode-remote'));
  assert.match(String(calls.at(-1)?.value), /local filesystem/);
  window.activeTextEditor = undefined;
  calls.length = 0;
  await handlers.get('logline.openInLogline')!();
  assert.deepEqual(calls[0], { name: 'command', value: 'logline.followFile' });
  fake.workspace.trusted = false;
  calls.length = 0;
  await handlers.get('logline.openInLogline')!(file('/w/a.log'));
  assert.match(String(calls[0].value), /Trust this workspace/);
  assert.deepEqual(follows(), []);
  // A shared session is imported, which needs no trust; it is never followed.
  calls.length = 0;
  await handlers.get('logline.openInLogline')!(file('/w/ada.LOGLINE'), [file('/w/ada.LOGLINE')]);
  assert.deepEqual(calls, [
    { name: 'command', value: 'logline.showLogs' },
    { name: 'import', value: ['/w/ada.LOGLINE'] },
  ]);
  assert.deepEqual(recorded.at(-1), ['entry', { from: 'explorer' }]);
  fake.workspace.trusted = true;
  calls.length = 0;
  await handlers.get('logline.openInLogline')!(file('/w/a.log'), [file('/w/a.log'), file('/w/ada.logline')]);
  assert.deepEqual(calls.find((call) => call.name === 'import')?.value, ['/w/ada.logline']);
  assert.deepEqual(follows(), [['/w/a.log', 8 * 1024 * 1024]]);

  calls.length = 0;
  window.activeTerminal = terminal;
  await handlers.get('logline.captureThisTerminal')!();
  assert.deepEqual(calls.slice(0, 2), [
    { name: 'unignore', value: terminal },
    { name: 'capture', value: true },
  ]);
  assert.deepEqual(recorded.at(-1), ['entry', { from: 'terminal_menu' }]);
  // A terminal's menu passes the terminal it was opened on, which need not be the active one.
  const other = { name: 'bash' };
  window.terminals = [terminal, other];
  calls.length = 0;
  await handlers.get('logline.captureThisTerminal')!(other);
  assert.deepEqual(calls[0], { name: 'unignore', value: other });
  window.terminals = undefined;
  window.activeTerminal = undefined;
  calls.length = 0;
  await handlers.get('logline.captureThisTerminal')!();
  assert.deepEqual(calls[0], { name: 'capture', value: true });

  await handlers.get('logline.setUpForAgent')!();
  assert.equal(calls.at(-1)?.name, 'agent');
  for (const registration of registrations) registration.dispose();
});
