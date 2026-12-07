import assert from 'node:assert/strict';
import * as path from 'node:path';
import test from 'node:test';
import type * as vscode from 'vscode';
import { fakeContext, fakeVscode, partial, Uri } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

let received: ((message: unknown) => void) | undefined;
let disposed: (() => void) | undefined;
const posted: unknown[] = [];
const created: any[] = [];
const { LogsProvider, LogsEditor, LOGS_EDITOR } = withVscode(
  fakeVscode({
    window: {
      createWebviewPanel: (viewType: string, title: string, column: unknown, options: unknown) => {
        const panel = fakePanel();
        created.push({ viewType, title, column, options, panel });
        return panel;
      },
    },
  } as any).vscode,
  () => require('./logs-view-provider') as typeof import('./logs-view-provider'),
);
const { LogsSurfaces } = withVscode(
  fakeVscode().vscode,
  () => require('./logs-surfaces') as typeof import('./logs-surfaces'),
);
const context = () => fakeContext({ extensionUri: Uri.file(process.cwd()) });

test('webview provider initializes the bridge, forwards messages, and releases listeners on disposal', async () => {
  received = undefined;
  disposed = undefined;
  posted.length = 0;
  let subscriptions = 0;
  const controller = {
    notifications: {
      subscribe: () => {
        subscriptions++;
        return {
          dispose: () => {
            subscriptions--;
          },
        };
      },
    },
    guideStatus: () => ({ version: 'v1', unread: true }),
    firstRun: () => false,
    handleMessage: async (send: (message: unknown) => void, message: unknown) => send({ type: 'details', message }),
  } as any;
  const view = {
    visible: false,
    onDidChangeVisibility: () => ({ dispose() {} }),
    webview: {
      cspSource: 'csp',
      options: {} as vscode.WebviewOptions,
      html: '',
      asWebviewUri: (uri: vscode.Uri) => uri,
      postMessage: async (message: unknown) => {
        posted.push(message);
        return true;
      },
      onDidReceiveMessage: (listener: (message: unknown) => void) => {
        received = listener;
        return {
          dispose: () => {
            received = undefined;
          },
        };
      },
    },
    onDidDispose: (listener: () => void) => {
      disposed = listener;
      return {
        dispose: () => {
          disposed = undefined;
        },
      };
    },
  } as any;
  new LogsProvider(context(), controller).resolveWebviewView(view);
  assert.equal(view.webview.options.enableScripts, true);
  assert.equal(view.webview.options.localResourceRoots[0].fsPath, path.join(process.cwd(), 'media'));
  assert.match(view.webview.html, /Logline/);
  assert.deepEqual(posted[0], { type: 'guideStatus', version: 'v1', unread: true });
  assert.equal(subscriptions, 1);
  received!({ type: 'snapshot' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(posted.at(-1), { type: 'details', message: { type: 'snapshot' } });
  disposed!();
  assert.equal(subscriptions, 0);
});

test('the panel’s first snapshot counts how long it took to show logs, once', async () => {
  const recorded: { event: string; properties: Record<string, unknown> }[] = [];
  let listener: ((message: unknown) => void) | undefined;
  const controller = {
    notifications: { subscribe: () => ({ dispose() {} }) },
    guideStatus: () => ({ version: 'v1', unread: false }),
    firstRun: () => false,
    usage: { record: (event: string, properties: Record<string, unknown>) => recorded.push({ event, properties }) },
    handleMessage: async (send: (message: unknown) => void, message: { type: string }) => send({ type: message.type }),
  } as any;
  const view = {
    visible: false,
    onDidChangeVisibility: () => ({ dispose() {} }),
    webview: {
      cspSource: 'csp',
      asWebviewUri: (uri: vscode.Uri) => uri,
      postMessage: async () => true,
      onDidReceiveMessage: (received: (message: unknown) => void) => {
        listener = received;
        return { dispose() {} };
      },
    },
    onDidDispose: () => ({ dispose() {} }),
  } as any;
  new LogsProvider(context(), controller).resolveWebviewView(view);
  listener!({ type: 'autocomplete' });
  listener!({ type: 'snapshot' });
  listener!({ type: 'snapshot' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    recorded.map(({ event, properties }) => [event, properties.op, typeof properties.ms]),
    [['perf', 'first_render', 'number']],
  );
});

test('the panel counts as opened when it resolves in view and each time it returns', () => {
  const opened: string[] = [];
  let visibilityChanged = () => {};
  let visibilityDisposed = false;
  const view = {
    visible: true,
    onDidChangeVisibility: (listener: () => void) => {
      visibilityChanged = listener;
      return { dispose: () => void (visibilityDisposed = true) };
    },
    onDidDispose: (listener: () => void) => {
      disposeView = listener;
      return { dispose() {} };
    },
    webview: {
      cspSource: 'csp',
      options: {} as vscode.WebviewOptions,
      html: '',
      asWebviewUri: (uri: vscode.Uri) => uri,
      postMessage: async () => true,
      onDidReceiveMessage: () => ({ dispose() {} }),
    },
  };
  let disposeView = () => {};
  const controller = {
    notifications: { subscribe: () => ({ dispose() {} }) },
    guideStatus: () => ({ version: 'v1', unread: false }),
    firstRun: () => false,
    usage: { panelOpened: () => void opened.push('opened') },
  } as any;
  new LogsProvider(context(), controller).resolveWebviewView(partial<vscode.WebviewView>(view));
  assert.equal(opened.length, 1);
  view.visible = false;
  visibilityChanged();
  assert.equal(opened.length, 1, 'hiding is not opening');
  view.visible = true;
  visibilityChanged();
  assert.equal(opened.length, 2);
  disposeView();
  assert.equal(visibilityDisposed, true);
});

test('a panel message that fails is reported and counted, without its text', async () => {
  const counted: unknown[][] = [];
  let listener: (message: unknown) => void = () => {};
  const view = {
    visible: false,
    onDidChangeVisibility: () => ({ dispose() {} }),
    onDidDispose: () => ({ dispose() {} }),
    webview: {
      cspSource: 'csp',
      options: {} as vscode.WebviewOptions,
      html: '',
      asWebviewUri: (uri: vscode.Uri) => uri,
      postMessage: async () => true,
      onDidReceiveMessage: (received: (message: unknown) => void) => {
        listener = received;
        return { dispose() {} };
      },
    },
  };
  const controller = {
    notifications: { subscribe: () => ({ dispose() {} }) },
    guideStatus: () => ({ version: 'v1', unread: false }),
    firstRun: () => false,
    usage: { record: (...args: unknown[]) => counted.push(args) },
    handleMessage: async () => {
      throw new Error('private detail');
    },
  } as any;
  new LogsProvider(context(), controller).resolveWebviewView(partial<vscode.WebviewView>(view));
  listener({ type: 'details', id: 1 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(counted, [['error', { area: 'panel', code: 'message_failed' }]]);
});

function fakePanel() {
  const listeners = {
    dispose: [] as (() => void)[],
    state: [] as (() => void)[],
    message: [] as ((m: unknown) => void)[],
  };
  const panel = {
    visible: true,
    revealed: 0,
    disposed: false,
    iconPath: undefined as unknown,
    webview: {
      cspSource: 'csp',
      options: {} as vscode.WebviewOptions,
      html: '',
      asWebviewUri: (uri: vscode.Uri) => uri,
      postMessage: async () => true,
      onDidReceiveMessage: (listener: (message: unknown) => void) => {
        listeners.message.push(listener);
        return { dispose() {} };
      },
    },
    reveal() {
      panel.revealed++;
    },
    onDidChangeViewState: (listener: () => void) => {
      listeners.state.push(listener);
      return { dispose() {} };
    },
    onDidDispose: (listener: () => void) => {
      listeners.dispose.push(listener);
      return { dispose() {} };
    },
    dispose() {
      panel.disposed = true;
      for (const listener of listeners.dispose) listener();
    },
    listeners,
  };
  return panel;
}

function controllerStub(handled: unknown[][] = []) {
  return {
    notifications: { subscribe: () => ({ dispose() {} }) },
    guideStatus: () => ({ version: 'v1', unread: false }),
    firstRun: () => false,
    usage: { panelOpened() {}, record() {} },
    handleMessage: async (_send: unknown, message: unknown, surface: unknown) => void handled.push([message, surface]),
  } as any;
}

const surfaceOptions = () => ({ location: () => 'panel' as const, sideBar: true, openEditor() {} });

test('a Logs view joins the surfaces, is the target once shown, tells which view a message came from, and leaves when disposed', async () => {
  const surfaces = new LogsSurfaces(surfaceOptions());
  const handled: unknown[][] = [];
  let listener: (message: unknown) => void = () => {};
  let changed = () => {};
  const disposers: (() => void)[] = [];
  const view = {
    visible: false,
    show: (preserveFocus: boolean) => void (revealed = preserveFocus),
    onDidChangeVisibility: (l: () => void) => {
      changed = l;
      return { dispose() {} };
    },
    onDidDispose: (l: () => void) => {
      disposers.push(l);
      return { dispose() {} };
    },
    webview: {
      cspSource: 'csp',
      options: {} as vscode.WebviewOptions,
      html: '',
      asWebviewUri: (uri: vscode.Uri) => uri,
      postMessage: async () => true,
      onDidReceiveMessage: (l: (message: unknown) => void) => {
        listener = l;
        return { dispose() {} };
      },
    },
  };
  let revealed: boolean | undefined;
  const provider = new LogsProvider(context(), controllerStub(handled), surfaces, 'side');
  provider.resolveWebviewView(partial<vscode.WebviewView>(view));
  assert.equal(surfaces.target(), 'panel', 'registered, not shown');
  assert.equal(surfaces.visible, false);
  view.visible = true;
  changed();
  assert.equal(surfaces.target(), 'side');
  assert.equal(surfaces.visible, true);
  assert.equal(provider.visible, true);
  listener({ type: 'snapshot' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(handled, [[{ type: 'snapshot' }, 'side']]);
  await surfaces.show('side');
  assert.equal(revealed, false, 'revealed and focused');
  for (const dispose of disposers) dispose();
  assert.equal(surfaces.target(), 'panel');
  assert.equal(provider.visible, false);
});

test('the editor tab opens once, is revealed after, and is forgotten when closed', async () => {
  created.length = 0;
  const surfaces = new LogsSurfaces(surfaceOptions());
  const handled: unknown[][] = [];
  const editor = new LogsEditor(context(), controllerStub(handled), surfaces);
  editor.open();
  assert.equal(created.length, 1);
  assert.equal(created[0].viewType, LOGS_EDITOR);
  assert.equal(created[0].title, 'Logs');
  assert.equal(created[0].options.enableScripts, true);
  const { panel } = created[0];
  assert.match(panel.webview.html, /Logline/);
  assert.equal(panel.iconPath.fsPath, path.join(process.cwd(), 'media', 'logs.svg'));
  assert.equal(surfaces.target(), 'editor', 'shown as it opens');
  panel.listeners.message[0]({ type: 'snapshot' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(handled, [[{ type: 'snapshot' }, 'editor']]);

  editor.open();
  assert.equal(created.length, 1, 'one tab');
  assert.equal(panel.revealed, 1);
  panel.visible = false;
  for (const listener of panel.listeners.state) listener();
  assert.equal(surfaces.visible, false);
  await surfaces.show('editor');
  assert.equal(panel.revealed, 2);

  panel.dispose();
  assert.equal(surfaces.target(), 'panel');
  editor.open();
  assert.equal(created.length, 2, 'a new tab after the first is closed');
});

test('a restored editor tab is attached, and a second one restored at once is closed', async () => {
  created.length = 0;
  const surfaces = new LogsSurfaces(surfaceOptions());
  const editor = new LogsEditor(context(), controllerStub(), surfaces);
  const first = fakePanel();
  const second = fakePanel();
  await editor.deserializeWebviewPanel(first as any);
  assert.equal(first.disposed, false);
  assert.match(first.webview.html, /Logline/);
  assert.equal(surfaces.target(), 'editor');
  await editor.deserializeWebviewPanel(second as any);
  assert.equal(second.disposed, true);
  assert.equal(second.webview.html, '');
  editor.open();
  assert.equal(first.revealed, 1, 'the restored tab is the one opened');
  assert.equal(created.length, 0);
  first.dispose();
  await editor.deserializeWebviewPanel(second as any);
});
