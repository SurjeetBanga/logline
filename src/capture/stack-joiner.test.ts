import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import test from 'node:test';
import { fuzz } from '../test/fuzz';
import { StackJoiner } from './stack-joiner';
import { parseLogLine } from '../core/log-event';
import { groupErrors } from '../core/log-analysis';
import { extractExceptions } from '../core/errors/exceptions';

function join(lines: string[], limit?: number): string[] {
  const out: string[] = [];
  const joiner = new StackJoiner((line) => out.push(line), limit, 0);
  for (const line of lines) joiner.write(line, false);
  joiner.end();
  return out;
}

test('Java and Node stack traces become one event per exception', () => {
  assert.deepEqual(
    join([
      'INFO starting',
      'Exception in thread "main" java.lang.IllegalStateException: boom',
      '\tat com.example.App.run(App.java:42)',
      '\tat com.example.App.main(App.java:10)',
      'Caused by: java.io.IOException: disk full',
      '\tat com.example.Store.write(Store.java:7)',
      '\t... 2 more',
      'Error: request failed',
      '    at handler (/srv/app.js:12:5)',
      '    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)',
      'INFO recovered',
    ]),
    [
      'INFO starting',
      'Exception in thread "main" java.lang.IllegalStateException: boom\n\tat com.example.App.run(App.java:42)\n\tat com.example.App.main(App.java:10)\nCaused by: java.io.IOException: disk full\n\tat com.example.Store.write(Store.java:7)\n\t... 2 more',
      'Error: request failed\n    at handler (/srv/app.js:12:5)\n    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)',
      'INFO recovered',
    ],
  );
});

test('Python tracebacks, including chained ones, end at the exception line', () => {
  assert.deepEqual(
    join([
      'ERROR:root:job failed',
      'Traceback (most recent call last):',
      '  File "/app/job.py", line 3, in <module>',
      '    run()',
      "KeyError: 'id'",
      // Line readers drop the blank line Python prints between chained tracebacks.
      'During handling of the above exception, another exception occurred:',
      'Traceback (most recent call last):',
      '  File "/app/job.py", line 5, in <module>',
      'ValueError: bad input',
      '  indented output after the trace',
    ]),
    [
      'ERROR:root:job failed\nTraceback (most recent call last):\n  File "/app/job.py", line 3, in <module>\n    run()\nKeyError: \'id\'\n' +
        'During handling of the above exception, another exception occurred:\nTraceback (most recent call last):\n  File "/app/job.py", line 5, in <module>\nValueError: bad input',
      '  indented output after the trace',
    ],
  );
});

test('JSON lines are never held or joined, and ordering is preserved', () => {
  assert.deepEqual(join(['Error: x', '{"level":"info","message":"json"}', '    at f (a.js:1:1)']), [
    'Error: x',
    '{"level":"info","message":"json"}',
    '    at f (a.js:1:1)',
  ]);
});

test('a joined trace never exceeds the line limit', () => {
  const frames = Array.from({ length: 10 }, (_, i) => `    at f${i} (a.js:${i + 1}:1)`);
  const out = join(['Error: x', ...frames], 60);
  assert.ok(out.length > 1);
  for (const line of out) assert.ok(line.length <= 60, line);
  assert.equal(out.join('\n'), ['Error: x', ...frames].join('\n'));
});

test('held lines are released by the flush timer', async () => {
  const out: string[] = [];
  const joiner = new StackJoiner((line) => out.push(line), undefined, 10);
  joiner.write('Error: x', false);
  joiner.write('    at f (a.js:1:1)', false);
  assert.deepEqual(out, []);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(out, ['Error: x\n    at f (a.js:1:1)']);
});

test('a joined trace shows its first line and feeds exception grouping', () => {
  const raw = 'Error: request failed\n    at handler (/srv/app.js:12:5)';
  const event = parseLogLine(raw, 'stderr', 1, new Date());
  assert.equal(event.message, 'Error: request failed');
  assert.equal(event.raw, raw);
  const [group] = groupErrors([event, { ...parseLogLine(raw.replace('12:5', '12:9'), 'stderr', 2, new Date()) }]);
  assert.equal(group.count, 2);
  assert.equal(group.location, '/srv/app.js:12');
});

// Line readers drop blank lines, so Node's crash output arrives without them.
const nodeCrash = [
  '/srv/app/server.js:12',
  '    const total = order.items.reduce(sum);',
  '                              ^',
  "TypeError: Cannot read properties of undefined (reading 'reduce')",
  '    at checkout (/srv/app/server.js:12:31)',
  '    at /srv/app/server.js:40:5',
  'Node.js v22.22.0',
];

test('a Node crash block becomes one event with its header, frames and version', () => {
  assert.deepEqual(join(['{"level":50,"msg":"checkout failed"}', ...nodeCrash, 'next line']), [
    '{"level":50,"msg":"checkout failed"}',
    nodeCrash.join('\n'),
    'next line',
  ]);
});

test('Node crash shapes: error properties, ESM URLs, internal locations and thrown values', () => {
  const properties = [
    '/srv/app/db.js:1',
    'throw e;',
    '^',
    'Error: connect ECONNREFUSED 127.0.0.1:5432',
    '    at Object.<anonymous> (/srv/app/db.js:1:11)',
    '    at node:internal/main/run_main_module:36:49 {',
    "  code: 'ECONNREFUSED',",
    '  meta: { a: {',
    '    b: 1',
    '  } }',
    '}',
    'Node.js v22.22.0',
  ];
  const esm = [
    'file:///srv/app/main.mjs:1',
    'await start();',
    '^',
    'RangeError: bad',
    '    at file:///srv/app/main.mjs:1:22',
  ];
  const thrown = [
    '/srv/app/str.js:1',
    "throw 'boom';",
    '^',
    'boom',
    '(Use `node --trace-uncaught ...` to show where the exception was thrown)',
    'Node.js v22.22.0',
  ];
  const internal = [
    'node:internal/process/promises:394',
    '    triggerUncaughtException(err, true /* fromPromise */);',
    '    ^',
    'Error: x',
    '    at f (/srv/a.js:1:1)',
  ];
  for (const block of [properties, esm, thrown, internal])
    assert.deepEqual(join([...block, 'after']), [block.join('\n'), 'after']);
});

test('a newer Node crash keeps its blank lines and multi-line message, as an AssertionError prints them', () => {
  const block = [
    'node:internal/assert/utils:146',
    '  throw error;',
    '  ^',
    '',
    'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:',
    '',
    '0 !== 4',
    '',
    '    at Object.<anonymous> (/srv/app/test.js:5:8)',
    '    at node:internal/main/run_main_module:33:47 {',
    '  generatedMessage: true,',
    "  code: 'ERR_ASSERTION',",
    '  actual: 0,',
    '  expected: 4,',
    "  operator: 'strictEqual'",
    '}',
    '',
    'Node.js v26.8.1',
  ];
  assert.deepEqual(join([...block, '', 'after']), [block.join('\n'), 'after'], 'the trailing blank line is dropped');
  const [event] = join(block).map((line, id) => parseLogLine(line, 'stderr', id, new Date()));
  assert.equal(event.level, 'error');
  assert.deepEqual(
    groupErrors([event]).map((group) => [group.message, group.location]),
    [['AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:', '/srv/app/test.js:5']],
  );
});

test('a long assert diff stays in its crash, past the lines a short message takes', () => {
  const diff = Array.from({ length: 200 }, (_, i) => `+   value${i}: ${i},`);
  const block = [
    'node:internal/assert/utils:146',
    '  throw error;',
    '  ^',
    '',
    'AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:',
    '+ actual - expected',
    '',
    ...diff,
    '',
    '    at Object.<anonymous> (/srv/app/test.js:5:8)',
    '',
    'Node.js v26.8.1',
  ];
  assert.deepEqual(join([...block, 'after']), [block.join('\n'), 'after']);
});

test("a crash header followed by another program's lines does not take them in", () => {
  const header = ['/srv/app/build.js:12', '  run();', '  ^', '', 'Error: build failed'];
  for (const other of [
    '2026-12-08T10:00:00Z server started',
    '[api] listening on 3000',
    'INFO ready',
    '10:00:01 compiled',
    '> app@1.0.0 dev',
  ])
    assert.deepEqual(join([...header, other, 'more']), [header.join('\n'), other, 'more'], other);
  // Two blank lines in a row end the message too.
  assert.deepEqual(join([...header, 'more text', '', '', 'unrelated']), [
    [...header, 'more text'].join('\n'),
    '',
    'unrelated',
  ]);
});

test('a trace whose frames are coloured, as Node prints them when colour is forced, is still joined', () => {
  const grey = (text: string) => `\x1b[90m${text}\x1b[39m`;
  const block = [
    'Error: boom',
    '    at main (/srv/app/a.js:2:9)',
    grey('    at Module._compile (node:internal/modules/cjs/loader:1934:14)'),
    grey('    at node:internal/main/run_main_module:33:47'),
  ];
  assert.deepEqual(join([...block, 'after']), [block.join('\n'), 'after'], 'the colour is kept in the text');
});

test('a path:line line that does not start a crash block is released line by line', () => {
  assert.deepEqual(join(['/srv/app/server.js:12', 'listening on 3000', 'ready']), [
    '/srv/app/server.js:12',
    'listening on 3000',
    'ready',
  ]);
  assert.deepEqual(join(['/srv/app/server.js:12']), ['/srv/app/server.js:12']);
  assert.deepEqual(join(['/srv/app/server.js:12', '{"level":"info"}', 'x']), [
    '/srv/app/server.js:12',
    '{"level":"info"}',
    'x',
  ]);
  // A replayed line can start a trace of its own.
  assert.deepEqual(join(['/srv/app/server.js:12', 'Error: x', '    at f (a.js:1:1)']), [
    '/srv/app/server.js:12',
    'Error: x\n    at f (a.js:1:1)',
  ]);
  // `Node.js v…` and error properties only continue a trace.
  assert.deepEqual(join(['starting', 'Node.js v22.22.0']), ['starting', 'Node.js v22.22.0']);
});

test('a JSON line after a path:line line is delivered at once', () => {
  const out: string[] = [];
  const joiner = new StackJoiner((line) => out.push(line), undefined, 0);
  joiner.write('/srv/app/server.js:12', false);
  joiner.write('{"level":"info","msg":"ready"}', false);
  assert.deepEqual(out, ['/srv/app/server.js:12', '{"level":"info","msg":"ready"}']);
  // A source line that only starts with a bracket still forms a crash block.
  const block = [
    '/srv/app/a.js:3',
    '[a, b] = pair();',
    '^',
    'TypeError: pair is not a function',
    '    at /srv/app/a.js:3:10',
  ];
  assert.deepEqual(join(block), [block.join('\n')]);
});

test('lines replayed from an unconfirmed crash block keep their own metadata', () => {
  const out: [string, string | undefined][] = [];
  const joiner = new StackJoiner<string>((line, _truncated, meta) => out.push([line, meta]), undefined, 0);
  joiner.write('/srv/app/server.js:12', false, 'first');
  joiner.write('listening on 3000', false, 'second');
  joiner.end();
  assert.deepEqual(out, [
    ['/srv/app/server.js:12', 'first'],
    ['listening on 3000', 'second'],
  ]);
});

test('an unconfirmed crash block is split when the flush timer fires', async () => {
  const out: string[] = [];
  const joiner = new StackJoiner((line) => out.push(line), undefined, 10);
  joiner.write('/srv/app/server.js:12', false);
  joiner.write('const x = 1;', false);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(out, ['/srv/app/server.js:12', 'const x = 1;']);
});

test('a Node crash shows its error line and is an error', () => {
  const raw = nodeCrash.join('\n');
  const event = parseLogLine(raw, 'terminal', 1, new Date());
  assert.equal(event.message, "TypeError: Cannot read properties of undefined (reading 'reduce')");
  assert.equal(event.level, 'error');
  assert.equal(event.raw, raw);
  const [group] = groupErrors([event]);
  assert.equal(group.location, '/srv/app/server.js:12');
  const thrown = parseLogLine("/srv/app/str.js:1\nthrow 'boom';\n^\nboom", 'terminal', 2, new Date());
  assert.equal(thrown.message, 'boom');
  assert.equal(thrown.level, 'error');
});

test('joined traces headed by an exception are errors; single lines keep their level', () => {
  const level = (raw: string) => parseLogLine(raw, 'terminal', 1, new Date()).level;
  assert.equal(level('TypeError: x\n    at f (a.js:1:1)'), 'error');
  assert.equal(level('java.lang.IllegalStateException: boom\n\tat com.example.App.run(App.java:42)'), 'error');
  assert.equal(level('WARN retrying\n    at f (a.js:1:1)'), 'warn');
  assert.equal(level('TypeError: x'), 'unclassified');
  assert.equal(level('compiled successfully\nin 2s'), 'unclassified');
});

test('frames of a joined TypeError trace are clickable', () => {
  const [block] = extractExceptions(parseLogLine('TypeError: x\n    at f (/srv/a.js:3:7)', 'terminal', 1, new Date()));
  assert.deepEqual(block?.lines[1].source, { file: '/srv/a.js', line: 3, column: 7 });
});

// Properties over random mixes of log, frame, and structured lines. FUZZ_RUNS and FUZZ_SEED search further.
const joinerLine = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.constantFrom('INFO starting', 'ERROR failed', 'Error: boom', 'TypeError: x is not a function'),
  },
  {
    weight: 4,
    arbitrary: fc.constantFrom(
      '    at handler (/srv/app.js:12:5)',
      '\tat com.example.App.run(App.java:42)',
      '    at f (/srv/a.js:1:1) {',
      '}',
      '\t... 2 more',
      'Caused by: java.io.IOException: disk full',
    ),
  },
  {
    weight: 2,
    arbitrary: fc.constantFrom(
      'Traceback (most recent call last):',
      '  File "a.py", line 1, in <module>',
      'ValueError: bad input',
      'During handling of the above exception, another exception occurred:',
      '/srv/app.js:10',
      '    throw new Error("x");',
      '    ^',
      'Node.js v22.1.0',
      '(Use `node --trace-uncaught ...` to show where the exception was thrown)',
    ),
  },
  { weight: 2, arbitrary: fc.constantFrom('{"level":"info","msg":"ok"}', '[1,2]', '{broken', '[not json') },
  { weight: 1, arbitrary: fc.string({ maxLength: 30 }).map((line) => line.replace(/[\r\n]/g, ' ')) },
);

function joined(lines: readonly string[], limit?: number): string[] {
  const out: string[] = [];
  const joiner = new StackJoiner((line) => out.push(line), limit, 0);
  for (const line of lines) joiner.write(line, false);
  joiner.end();
  return out;
}

function isValidJson(line: string): boolean {
  try {
    JSON.parse(line);
    return true;
  } catch {
    return false;
  }
}

test('stack joiner: random lines never throw, and every line comes out once, in order', async () => {
  await fc.assert(
    fc.property(fc.array(joinerLine, { maxLength: 30 }), fc.integer({ min: 1, max: 200 }), (lines, limit) => {
      const out = joined(lines, limit);
      assert.deepEqual(out.join('\n').split('\n'), lines.length ? lines.join('\n').split('\n') : ['']);
      for (const entry of out)
        assert.ok(!entry.includes('\n') || entry.length <= limit, 'a joined block stays within the limit');
    }),
    fuzz(500),
  );
});

test('stack joiner: a JSON line is never joined to its neighbours', async () => {
  await fc.assert(
    fc.property(fc.array(joinerLine, { maxLength: 30 }), (lines) => {
      const out = joined(lines);
      for (const line of lines) if (/^\s*[[{]/.test(line) && isValidJson(line)) assert.ok(out.includes(line), line);
    }),
    fuzz(500),
  );
});

test('stack joiner: a truncated line, and the metadata of each line, reach the output', async () => {
  await fc.assert(
    fc.property(fc.array(fc.tuple(joinerLine, fc.boolean()), { maxLength: 20 }), (lines) => {
      const out: { line: string; truncated: boolean; meta?: number }[] = [];
      const joiner = new StackJoiner<number>(
        (line, truncated, meta) => out.push({ line, truncated, meta }),
        64 * 1024,
        0,
      );
      lines.forEach(([line, truncated], index) => joiner.write(line, truncated, index));
      joiner.end();
      assert.equal(
        out.some((entry) => entry.truncated),
        lines.some(([, truncated]) => truncated),
      );
      assert.ok(out.every((entry) => entry.meta !== undefined));
    }),
    fuzz(300),
  );
});

test('an ASP.NET Core log keeps its indented message and exception with its header', () => {
  assert.deepEqual(
    join([
      'info: Microsoft.Hosting.Lifetime[14]',
      '      Now listening on: http://localhost:5000',
      'fail: Microsoft.AspNetCore.Server.Kestrel[13]',
      '      Connection id "0HN1" request failed',
      '      System.InvalidOperationException: boom',
      '         at App.Handler.Run() in C:\\src\\Handler.cs:line 12',
      'warn: App.Startup[0]',
      'Done.',
      '    indented, but after a line that is not a header',
    ]),
    [
      'info: Microsoft.Hosting.Lifetime[14]\n      Now listening on: http://localhost:5000',
      'fail: Microsoft.AspNetCore.Server.Kestrel[13]\n      Connection id "0HN1" request failed\n      System.InvalidOperationException: boom\n         at App.Handler.Run() in C:\\src\\Handler.cs:line 12',
      'warn: App.Startup[0]',
      'Done.',
      '    indented, but after a line that is not a header',
    ],
  );
});
