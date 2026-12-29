import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import test from 'node:test';
import { posix } from 'node:path';
import { parseSourceLocation } from '../core/errors/exceptions';
import { fuzz } from '../test/fuzz';
import { pathShortener } from './share-paths';

const mac = pathShortener({ workspace: ['/Users/alice/code/shop'], home: ['/Users/alice'] });
const windows = pathShortener({ workspace: ['c:\\Users\\Ann Lee\\code\\shop'], home: ['C:\\Users\\Ann Lee'] });

test('a path in the workspace is written from its folder, so a stack frame opens in another checkout', () => {
  const frame = mac('    at charge (/Users/alice/code/shop/src/cart.ts:12:5)');
  assert.equal(frame, '    at charge (./src/cart.ts:12:5)');
  const source = parseSourceLocation(frame);
  assert.deepEqual(source, { file: './src/cart.ts', line: 12, column: 5 });
  assert.equal(posix.resolve('/home/bob/shop', source!.file), '/home/bob/shop/src/cart.ts');
  for (const [text, short] of [
    ['    at file:///Users/alice/code/shop/src/cart.js:3:1', '    at ./src/cart.js:3:1'],
    ['  File "/Users/alice/code/shop/app.py", line 3', '  File "./app.py", line 3'],
    ['cwd=/Users/alice/code/shop', 'cwd=.'],
    ['\u001b[36m/Users/alice/code/shop/a.ts\u001b[0m', '\u001b[36m./a.ts\u001b[0m'],
    [String.raw`{"file":"\/Users\/alice\/code\/shop\/x.php"}`, String.raw`{"file":".\/x.php"}`],
  ])
    assert.equal(mac(text), short);
  assert.equal(windows(String.raw`at C:\Users\Ann Lee\code\shop\src\a.ts:1:2`), String.raw`at .\src\a.ts:1:2`);
  assert.equal(windows('file:///c%3A/Users/Ann Lee/code/shop/a.ts'), './a.ts');
});

test('home folders lose their names, the person’s own wherever it is written and others where a path begins', () => {
  for (const [text, short] of [
    ['/Users/alice/.npmrc', '~/.npmrc'],
    ['in /Users/alice.', 'in ~.'],
    ['https://ci.example/Users/alice/log', 'https://ci.example~/log'],
    ['~/.claude/projects/-Users-alice-code-shop/a.jsonl', '~/.claude/projects/-~-code-shop/a.jsonl'],
    ['path=%2FUsers%2Falice%2Fnotes', 'path=~%2Fnotes'],
    ['/Users/alice-old/x', '~/x'],
    ['cc -I/Users/bob/include', 'cc -I~/include'],
    ['/mnt/c/Users/bob/x.txt', '~/x.txt'],
    ['/home/bob/app/x.js:3', '~/app/x.js:3'],
    ['/home/bob/.ssh/config', '~/.ssh/config'],
    [String.raw`"C:\\Users\\bob\\x.txt"`, String.raw`"~\\x.txt"`],
    [String.raw`C:\Users\Bob Ray\x.txt`, String.raw`~\x.txt`],
  ])
    assert.equal(mac(text), short, text);
});

test('routes, addresses, and folders that name nobody stay as they are', () => {
  for (const text of [
    'GET /home/dashboard 200',
    'GET https://api.example/Users/42/orders',
    'GET /scim/v2/Users/42',
    '/Users/Shared/data.json',
    '/Users/{id}',
    '/usr/lib/node_modules/x/index.js:3:1',
    'users/alice',
  ])
    assert.equal(mac(text), text);
  // A one-part folder, as in a container, could as well be a route.
  const container = pathShortener({ workspace: ['/app'], home: ['/root'] });
  assert.equal(container('GET /app/cart, at /app/x.js:1:1'), 'GET /app/cart, at /app/x.js:1:1');
  const server = pathShortener({ workspace: ['/srv/app'], home: ['/root'] });
  assert.equal(server('http://host/srv/app/x and /srv/app/x'), 'http://host/srv/app/x and ./x');
});

test('the home folder never survives, whatever is written around it', async () => {
  const around = fc.oneof(
    fc.string({ maxLength: 12 }),
    fc.constantFrom('/', '\\', '%2F', ' ', '"', 'file://', ':', '/code/shop', '\u001b[31m', '-I', 'C:', '..'),
  );
  await fc.assert(
    fc.property(
      fc.array(fc.tuple(around, fc.constantFrom('/Users/alice/', '\\/Users\\/alice\\/', '%2FUsers%2Falice%2F')), {
        maxLength: 5,
      }),
      around,
      (parts, last) => {
        const text = parts.map(([before, home]) => before + home).join('') + last;
        assert.doesNotMatch(mac(text), /Users(?:\\*\/|%2F)alice(?:\\*\/|%2F)/i);
      },
    ),
    fuzz(300),
  );
});

test('a long text without a match is passed over quickly', () => {
  const started = performance.now();
  mac('/home/a'.repeat(20_000));
  mac('C:/Users/'.repeat(20_000));
  mac('\\'.repeat(100_000) + 'Users');
  assert.ok(performance.now() - started < 5000);
});
