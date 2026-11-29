import assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';
import type * as vscode from 'vscode';
import { parseLogLine } from '../core/log-event';
import { fakeContext, fakeVscode, Position, Range, Uri } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

// Exercise the extension's actual message handlers without launching VS Code.
// Only editor/workspace I/O is replaced; parsing, retention and routing are real.
const workspaceRoot = path.resolve('inspection-fixture');
const uri = (file: string) => Uri.file(file);
const files = new Set<string>();
const opened: { document: unknown; options: unknown }[] = [];
let lookup: Uri[] = [];
let choices: unknown[] = [];
const fake = fakeVscode({
  workspace: {
    fs: {
      stat: async (value: vscode.Uri) => {
        if (!files.has(value.fsPath)) throw new Error('missing');
        return { type: fake.vscode.FileType.File };
      },
    },
    findFiles: async () => lookup,
    openTextDocument: async (value: vscode.Uri) => ({
      uri: value,
      lineCount: 100,
      lineAt: () => ({ text: ' '.repeat(80) }),
    }),
  },
  window: {
    showTextDocument: async (document: unknown, options: unknown) => {
      opened.push({ document, options });
      return {};
    },
  },
});
fake.workspace.folders = [workspaceRoot];
fake.prompts.pick = (items) => {
  choices = items;
  return items[0];
};
const notices = fake.messages.info;
const { LogsController, openSource } = withVscode(fake.vscode, () => ({
  ...(require('./logs-controller') as typeof import('./logs-controller')),
  ...(require('./editor/source-navigation') as typeof import('./editor/source-navigation')),
}));

function setup(stack = 'Error: Failed\n    at run (src/main.ts:42:9)') {
  fake.messages.clear();
  opened.length = 0;
  files.clear();
  lookup = [];
  choices = [];
  const provider = new LogsController(fakeContext());
  const event = parseLogLine(JSON.stringify({ message: 'Failed', err: { stack } }), 'stderr', 2, new Date());
  provider.store.add({ id: 1, level: 'debug', message: 'Preparing' });
  provider.store.add(event);
  return provider;
}

test('details and context messages return bounded structured data to the right view', async () => {
  const provider = setup();
  const messages: Record<string, any>[] = [];

  await provider.handleMessage(
    (message) => {
      messages.push(message);
    },
    { type: 'details', id: 2, target: 'context' },
  );
  assert.equal(messages[0].target, 'context');
  assert.equal(messages[0].exceptions[0].lines[1].source.file, 'src/main.ts');
  assert.equal(JSON.parse(messages[0].text).message, 'Failed');
  await provider.handleMessage(
    (message) => {
      messages.push(message);
    },
    { type: 'context', id: 2, levels: ['error'], query: 'Failed' },
  );
  assert.deepEqual(
    messages[1].events.map((event: { id: number }) => event.id),
    [2],
  );
  provider.store.clear();
  await provider.handleMessage(
    (message) => {
      messages.push(message);
    },
    { type: 'details', id: 2, target: 'context' },
  );
  assert.deepEqual(messages[2].exceptions, []);
  assert.match(messages[2].text, /discarded/);
  await provider.handleMessage(
    (message) => {
      messages.push(message);
    },
    { type: 'context', id: 2 },
  );
  assert.equal(messages[3].missing, true);
});

test('source links use the retained frame, not a supplied path or command', async () => {
  const provider = setup();
  files.add(path.join(workspaceRoot, 'src/main.ts'));
  await openSource(provider.store, { id: 2, block: 0, line: 1, file: '/other/private.ts', command: 'malicious' });
  assert.equal(opened.length, 1);
  const result = opened[0] as { document: { uri: Uri }; options: { selection: Range } };
  assert.equal(result.document.uri.fsPath, path.join(workspaceRoot, 'src/main.ts'));
  assert.deepEqual(result.options.selection.start, new Position(41, 8));
  await openSource(provider.store, { id: 2, block: -1, line: 1 });
  assert.equal(opened.length, 1);
});

test('ambiguous Java frames prompt for a workspace file; missing files stay unopened', async () => {
  const provider = setup('    at app.Service.run(Service.java:27)');
  lookup = [uri(path.join(workspaceRoot, 'api/Service.java')), uri(path.join(workspaceRoot, 'worker/Service.java'))];
  await openSource(provider.store, { id: 2, block: 0, line: 0 });
  assert.equal(choices.length, 2);
  assert.equal(opened.length, 1);
  lookup = [];
  await openSource(provider.store, { id: 2, block: 0, line: 0 });
  assert.equal(opened.length, 1);
  assert.match(notices.at(-1)!, /not found/);
  provider.store.clear();
  await openSource(provider.store, { id: 2, block: 0, line: 0 });
  assert.match(notices.at(-1)!, /discarded/);
});

test('absolute paths outside the workspace are never opened directly', async () => {
  const outside = path.resolve(workspaceRoot, '../outside/main.ts');
  const provider = setup(`    at run (${outside}:1:1)`);
  files.add(outside);
  await openSource(provider.store, { id: 2, block: 0, line: 0 });
  assert.equal(opened.length, 0);
  assert.match(notices.at(-1)!, /not found/);
});
