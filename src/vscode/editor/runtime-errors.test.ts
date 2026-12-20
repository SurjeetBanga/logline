import assert from 'node:assert/strict';
import test from 'node:test';
import { parseLogLine } from '../../core/log-event';
import { LogStore } from '../../core/log-store';
import type * as vscode from 'vscode';
import { fakeVscode, partial, Position, Range, SourceBreakpoint, Uri } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

const stack = (line: number) =>
  `TypeError: boom\n    at charge (/srv/app/src/lib/payments.ts:${line}:20)\n    at x (/srv/app/node_modules/a/b.js:1:1)`;

function harness(mode = 'inline', source = '') {
  const collection = new Map<string, readonly vscode.Diagnostic[]>();
  const decorations: { range: Range; renderOptions: { after: { contentText: string } } }[][] = [];
  const breakpoints: SourceBreakpoint[] = [];
  const queries: string[] = [];
  const ran: { serverId: string; command: string }[] = [];
  const terminalOpen = { value: true };
  const document = {
    uri: Uri.file('/w/src/lib/payments.ts'),
    lineCount: 100,
    lineAt: (line: number) => ({ range: { end: new Position(line, 30) } }),
  };
  const fake = fakeVscode({
    languages: {
      createDiagnosticCollection: () => ({
        set: (uri: vscode.Uri, diagnostics?: readonly vscode.Diagnostic[]) =>
          void collection.set(uri.toString(), diagnostics ?? []),
        get: (uri: vscode.Uri) => collection.get(uri.toString()),
        clear: () => collection.clear(),
        dispose() {},
      }),
      registerCodeActionsProvider: () => ({ dispose() {} }),
    },
    window: {
      visibleTextEditors: [
        {
          document,
          setDecorations: (
            _type: vscode.TextEditorDecorationType,
            options: readonly vscode.DecorationOptions[] | readonly vscode.Range[],
          ) => void decorations.push(options as unknown as (typeof decorations)[number]),
        },
      ],
      createTextEditorDecorationType: () => ({ dispose() {} }),
    },
    workspace: {
      fs: {
        readFile: async () => new TextEncoder().encode(source),
        stat: async () => {
          throw new Error('not at this path');
        },
      },
      // The logged path is from a container, so the file is found by its tail.
      findFiles: async () => [Uri.file('/w/src/lib/payments.ts'), Uri.file('/w/test/payments.ts')],
    },
    debug: {
      addBreakpoints: (added: readonly vscode.Breakpoint[]) =>
        void breakpoints.push(...(added as unknown as readonly SourceBreakpoint[])),
    },
  });
  fake.workspace.folders = ['/w'];
  const commands = fake.commands.registered;
  const store = new LogStore(1000, 10 * 1024 * 1024);
  let generation = 0;
  // Each harness loads the module afresh against its own mock.
  delete require.cache[require.resolve('./runtime-errors')];
  const { RuntimeErrors } = withVscode(
    fake.vscode,
    () => require('./runtime-errors') as typeof import('./runtime-errors'),
  );
  const errors = new RuntimeErrors({
    store,
    config: { get: <T>(key: string, fallback: T) => (key === 'runtimeErrors' ? (mode as T) : fallback) },
    generation: () => generation,
    showQuery: async (query) => {
      queries.push(query);
    },
    runAgain: (serverId, command) => {
      ran.push({ serverId, command });
      return terminalOpen.value;
    },
  });
  const add = (id: number, line: number) =>
    store.add({
      ...parseLogLine(
        JSON.stringify({
          level: 'error',
          msg: 'failed',
          err: { type: 'TypeError', message: 'boom', stack: stack(line) },
        }),
        'stdout',
        id,
        new Date(0),
      ),
      timestampMs: 1000,
    });
  const addCi = (id: number, fields: Record<string, unknown> = {}) =>
    store.add({
      ...parseLogLine(
        JSON.stringify({
          level: 'error',
          message: '✕ cart › adds items',
          kind: 'test-failure',
          test: 'cart › adds items',
          file: 'out/lib/payments.js',
          run: 7,
          job: 'build',
          ...fields,
        }),
        'stdout',
        id,
        new Date(0),
      ),
      serverId: 'terminal-1',
      timestampMs: 1000,
    });
  const addSnapshot = (id: number, line: number) =>
    store.add(
      parseLogLine(
        JSON.stringify({
          level: 'error',
          message: 'Exception: TypeError boom',
          kind: 'exception-snapshot',
          function: 'charge',
          file: '/w/src/lib/payments.ts',
          line,
          locals: { total: 19.9 },
        }),
        'console',
        id,
        new Date(0),
      ),
    );
  return {
    store,
    addCi,
    addSnapshot,
    ran,
    terminalOpen,
    errors,
    commands,
    collection,
    decorations,
    breakpoints,
    queries,
    document,
    add,
    edit: (line: number) =>
      fake.events.onDidChangeTextDocument.fire(
        partial<vscode.TextDocumentChangeEvent>({ document, contentChanges: [{ range: new Range(line, 0, line, 5) }] }),
      ),
    clear: () => {
      store.clear();
      generation++;
    },
  };
}

test('the line that raised an error is marked in the Problems panel and after the line', async () => {
  const h = harness();
  h.add(1, 40);
  h.add(2, 40);
  await h.errors.refresh(6000);
  const [diagnostic] = h.collection.get('file:///w/src/lib/payments.ts')!;
  assert.deepEqual(
    [diagnostic.range.start.line, diagnostic.message, diagnostic.source],
    [39, 'TypeError: boom · 2× · 5s ago', 'Logline runtime'],
  );
  assert.equal(h.decorations.at(-1)![0].renderOptions.after.contentText, 'TypeError: boom · 2× · 5s ago');

  const actions = h.errors.provideCodeActions(
    h.document as never,
    diagnostic.range as never,
    {
      diagnostics: [diagnostic],
    } as never,
  );
  assert.deepEqual(
    actions.map((action) => action.title),
    ['Show in Logs', 'Fix with agent', 'Break here next time'],
  );
  await h.commands.get('logline.showRuntimeError')!(actions[0].command!.arguments![0]);
  assert.equal(h.queries.length, 1);
  assert.deepEqual(actions[1].command!.arguments![0], {
    message: 'TypeError: boom',
    eventId: 2,
    query: (actions[1].command!.arguments![0] as { query?: string }).query,
    count: 2,
    // Named from the workspace folder, as VS Code's asRelativePath gives it.
    location: 'src/lib/payments.ts:40',
  });
  h.commands.get('logline.breakOnRuntimeError')!(actions[2].command!.arguments![0]);
  assert.equal(h.breakpoints[0].location.range.start.line, 39);
  h.errors.dispose();
});

test('editing a marked line hides its mark until the error happens again', async () => {
  const h = harness();
  h.add(1, 40);
  await h.errors.refresh(2000);
  h.edit(39);
  assert.deepEqual(h.collection.get('file:///w/src/lib/payments.ts'), []);
  await h.errors.refresh(2000);
  assert.equal(h.collection.get('file:///w/src/lib/payments.ts')?.length ?? 0, 0, 'still hidden');
  h.add(2, 40);
  await h.errors.refresh(2000);
  assert.equal(h.collection.get('file:///w/src/lib/payments.ts')?.length, 1);
  h.errors.dispose();
});

test('Problems-only mode shows no inline text, and clearing logs clears the marks', async () => {
  const h = harness('problems');
  h.add(1, 40);
  await h.errors.refresh(2000);
  assert.equal(h.collection.get('file:///w/src/lib/payments.ts')?.length, 1);
  assert.equal(h.decorations.length, 0);
  h.clear();
  await h.errors.refresh(2000);
  assert.equal(h.collection.size, 0);
  h.errors.dispose();
});

test('off marks nothing', async () => {
  const h = harness('off');
  h.add(1, 40);
  await h.errors.refresh(2000);
  assert.equal(h.collection.size, 0);
  h.errors.dispose();
});

test('a test that failed in CI marks its source file at the test, and Investigate carries where it failed', async () => {
  const h = harness(
    'inline',
    ["describe('cart', () => {", "  it('removes items', () => {})", "  it('adds items', () => {})"].join('\n'),
  );
  h.addCi(1);
  await h.errors.refresh(6000);
  const [diagnostic] = h.collection.get('file:///w/src/lib/payments.ts')!;
  assert.equal(diagnostic.range.start.line, 2);
  assert.equal(diagnostic.message, '✕ cart › adds items · failed in CI #7 · build · 5s ago');
  const actions = h.errors.provideCodeActions(
    h.document as never,
    diagnostic.range as never,
    { diagnostics: [diagnostic] } as never,
  );
  const argument = actions[1].command!.arguments![0] as { ci?: string; location?: string };
  assert.equal(argument.ci, 'CI #7 · build');
  assert.equal(argument.location, 'src/lib/payments.ts:3');
  h.errors.dispose();
});

test('a test is found by its own name in any quote, and line 0 when it is not found or unreadable', async () => {
  const readers = { text: '' as string | Error };
  const fake = fakeVscode({
    workspace: {
      fs: {
        readFile: async () => {
          if (readers.text instanceof Error) throw readers.text;
          return new TextEncoder().encode(readers.text);
        },
      },
    },
  });
  delete require.cache[require.resolve('./runtime-errors')];
  const { testLine } = withVscode(fake.vscode, () => require('./runtime-errors') as typeof import('./runtime-errors'));
  const uri = Uri.file('/w/a.test.ts') as never;
  readers.text = 'x\n  test(\'a\', () => {})\r\n  test("b c", () => {})\n  test(`d`, () => {})';
  assert.equal(await testLine(uri, 'a'), 1);
  assert.equal(await testLine(uri, 'suite › b c'), 2);
  assert.equal(await testLine(uri, 'suite › inner › d'), 3);
  assert.equal(await testLine(uri, 'missing'), 0);
  assert.equal(await testLine(uri, ' › '), 0);
  readers.text = new Error('gone');
  assert.equal(await testLine(uri, 'a'), 0);
});

test('a test that failed locally offers to run its command again, and clears once a later run passes it', async () => {
  const h = harness(
    'inline',
    ["describe('cart', () => {", "  it('removes items', () => {})", "  it('adds items', () => {})"].join('\n'),
  );
  const local = { run: undefined, job: undefined, scope: 'local', command: 'npm test' };
  h.addCi(1, local);
  await h.errors.refresh(6000);
  let [diagnostic] = h.collection.get('file:///w/src/lib/payments.ts')!;
  assert.equal(diagnostic.message, '✕ cart › adds items · failed locally · npm test · 5s ago');
  const actions = h.errors.provideCodeActions(
    h.document as never,
    diagnostic.range as never,
    { diagnostics: [diagnostic] } as never,
  );
  assert.deepEqual(
    actions.map((action) => action.title),
    ['Run npm test again', 'Show in Logs', 'Fix with agent', 'Break here next time'],
  );
  assert.equal((actions[2].command!.arguments![0] as { ci?: string }).ci, undefined, 'not said to fail in CI');
  await h.commands.get('logline.runTestsAgain')!(actions[0].command!.arguments![0]);
  assert.deepEqual(h.ran, [{ serverId: 'terminal-1', command: 'npm test' }]);

  // Another command passing the test, or this one passing another, leaves the mark.
  h.errors.testsPassed('terminal-1', 'npm run test:unit', ['cart › adds items']);
  h.errors.testsPassed('terminal-1', 'npm test', ['cart › removes items']);
  assert.equal(h.collection.get('file:///w/src/lib/payments.ts')!.length, 1);
  h.errors.testsPassed('terminal-1', 'npm test', ['cart › adds items']);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.collection.get('file:///w/src/lib/payments.ts'), undefined, 'a pass clears the mark');

  // Failing again brings it back.
  h.addCi(2, local);
  await h.errors.refresh(7000);
  [diagnostic] = h.collection.get('file:///w/src/lib/payments.ts')!;
  assert.match(diagnostic.message, /failed locally · npm test · 2×/);
  h.errors.dispose();
});

test("a debugger's snapshot puts the locals in the mark's hover, not in the text after the line", async () => {
  const h = harness();
  h.addSnapshot(1, 40);
  h.add(2, 40);
  await h.errors.refresh(6000);
  const [diagnostic] = h.collection.get('file:///w/src/lib/payments.ts')!;
  assert.equal(
    diagnostic.message,
    'TypeError: boom · 1× · 5s ago\nLocals when it was raised, in charge(): total = 19.9',
  );
  assert.equal(h.decorations.at(-1)![0].renderOptions.after.contentText, 'TypeError: boom · 1× · 5s ago');
  h.errors.dispose();
});

test('an error in compiled code moves to its source line once the source map loads', async (t) => {
  const { sourceMaps, SourceMap } =
    require('../../core/errors/source-maps') as typeof import('../../core/errors/source-maps');
  t.after(() => sourceMaps.clear());
  const h = harness();
  h.store.add({
    ...parseLogLine(
      JSON.stringify({
        level: 'error',
        err: { message: 'boom', stack: 'TypeError: boom\n    at charge (/srv/app/out/lib/payments.js:2:5)' },
      }),
      'stdout',
      1,
      new Date(0),
    ),
    timestampMs: 1000,
  });
  await h.errors.refresh(6000);
  assert.equal(
    h.collection.get('file:///w/src/lib/payments.ts'),
    undefined,
    'the compiled file is not in the workspace',
  );
  sourceMaps.set(
    '/srv/app/out/lib/payments.js',
    new SourceMap({ version: 3, sources: ['/srv/app/src/lib/payments.ts'], mappings: ';AAuCA' }, (source) => source),
  );
  await h.errors.refresh(6000);
  const [diagnostic] = h.collection.get('file:///w/src/lib/payments.ts')!;
  assert.equal(diagnostic.range.start.line, 39, 'line 40 of the source');
  h.errors.dispose();
});
