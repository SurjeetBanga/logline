import assert from 'node:assert/strict';
import test from 'node:test';
import { transformSync } from 'esbuild';
import { extractExceptions } from './exceptions';
import { appFrames } from './runtime-errors';
import { mappable, parseScriptLocation, SourceMap, SourceMapError, SourceMapIndex, sourceMaps } from './source-maps';
import { ChangedLines, ChangeScope } from '../code/changed-lines';
import type { LogEvent } from '../types';

const same = (source: string) => source;

/** A compiler's output for a source, with the map it writes. */
function compile(source: string): { js: string[]; map: SourceMap } {
  const output = transformSync(source, { loader: 'ts', sourcemap: 'external', sourcefile: 'cart.ts', format: 'cjs' });
  return { js: output.code.split('\n'), map: new SourceMap(JSON.parse(output.map), same) };
}

test("a compiler's map places each generated line on the source line it came from", () => {
  const source = [
    'interface Item {',
    '  price: number;',
    '}',
    '',
    'export function total(items: Item[]): number {',
    '  let sum = 0;',
    '  for (const item of items) sum += item.price;',
    "  if (sum < 0) throw new Error('negative');",
    '  return sum;',
    '}',
  ].join('\n');
  const { js, map } = compile(source);
  const throwLine = js.findIndex((line) => line.includes('throw new Error')) + 1;
  const column = js[throwLine - 1].indexOf('throw') + 1;
  assert.deepEqual(map.lookup(throwLine, column), { file: 'cart.ts', line: 8, column: 16 });
  const returnLine = js.findIndex((line) => line.includes('return sum')) + 1;
  assert.equal(map.lookup(returnLine, js[returnLine - 1].indexOf('return') + 1)?.line, 9);
  assert.equal(map.lookup(returnLine, 1)?.line, 9, 'a column before the first segment takes the first');
  assert.equal(map.lookup(js.length + 5, 1), undefined, 'past the end maps nowhere');
});

test('mappings decode negative deltas, unmapped segments, names, and unsorted lines', () => {
  // Line 1: col 0 -> a.ts 0:0, col 4 -> b.ts 2:2 with a name. Line 2, unsorted: col 3 -> b.ts 2:2, col 0 -> a.ts 4:0.
  const map = new SourceMap(
    { version: 3, sources: ['a.ts', 'b.ts'], names: ['x'], mappings: 'AAAA,ICEEA;GAAA,HDEFA' },
    same,
  );
  assert.deepEqual(map.lookup(1, 1), { file: 'a.ts', line: 1, column: 1 });
  assert.deepEqual(map.lookup(1, 9), { file: 'b.ts', line: 3, column: 3 });
  assert.deepEqual(map.lookup(2, 1), { file: 'a.ts', line: 5, column: 1 });
  assert.deepEqual(map.lookup(2, 4), { file: 'b.ts', line: 3, column: 3 });
  const unmapped = new SourceMap({ version: 3, sources: ['a.ts'], mappings: 'AAAA,E' }, same);
  assert.equal(unmapped.lookup(1, 3), undefined, 'a one-field segment maps nowhere');
  assert.equal(new SourceMap({ version: 3, sources: [], mappings: ';;' }, same).lookup(2, 1), undefined);
});

test('a source root prefixes relative sources, and the resolver decides each path', () => {
  const map = new SourceMap(
    { version: 3, sourceRoot: '../src', sources: ['a.ts', '/abs/b.ts', 'webpack://app/c.ts', ''], mappings: 'AAAA' },
    (source) => (source.startsWith('webpack') ? undefined : `resolved:${source}`),
  );
  assert.deepEqual(map.sources, ['resolved:../src/a.ts', 'resolved:/abs/b.ts', undefined, undefined]);
  assert.equal(map.lookup(1, 1)?.file, 'resolved:../src/a.ts');
});

test('an index map looks up the section that holds the position', () => {
  const map = new SourceMap(
    {
      version: 3,
      sections: [
        { offset: { line: 0, column: 0 }, map: { version: 3, sources: ['first.ts'], mappings: 'AAAA;AACA;AACA' } },
        { offset: { line: 2, column: 10 }, map: { version: 3, sources: ['second.ts'], mappings: 'AACA;AACA' } },
      ],
    },
    same,
  );
  assert.equal(map.lookup(1, 1)?.file, 'first.ts');
  assert.equal(map.lookup(3, 5)?.file, 'first.ts', 'before the second section starts on its line');
  assert.deepEqual(map.lookup(3, 11), { file: 'second.ts', line: 2, column: 1 });
  assert.deepEqual(map.lookup(4, 1), { file: 'second.ts', line: 3, column: 1 });
});

test('what is not a version 3 map is refused', () => {
  for (const value of [
    null,
    'map',
    { version: 2, sources: [], mappings: '' },
    { version: 3 },
    { version: 3, sections: [{ map: { version: 3, sources: [], mappings: '' } }] },
  ])
    assert.throws(() => new SourceMap(value, same), SourceMapError);
  assert.throws(() => new SourceMap({ version: 3, sources: ['a'], mappings: 'A!' }, same).lookup(1, 1), SourceMapError);
  assert.throws(
    () => new SourceMap({ version: 3, sources: ['a'], mappings: 'gggggggggA' }, same).lookup(1, 1),
    SourceMapError,
  );
});

test('only compiled code outside dependencies, and local dev server scripts, are looked up', () => {
  assert.equal(mappable('/app/out/cart.js'), true);
  assert.equal(mappable('C:\\app\\dist\\main.mjs'), true);
  assert.equal(mappable('/app/src/cart.ts'), false);
  assert.equal(mappable('/app/node_modules/x/index.js'), false);
  assert.equal(mappable('http://localhost:5173/src/App.tsx?t=1'), true);
  assert.equal(mappable('http://127.0.0.1:3000/static/js/bundle.js'), true);
  assert.equal(mappable('http://localhost:5173/node_modules/.vite/deps/react.js?v=1'), false);
  assert.equal(mappable('https://cdn.example.com/app.js'), false);

  assert.deepEqual(parseScriptLocation('    at load (http://localhost:5173/src/App.tsx?t=17:10:5)'), {
    file: 'http://localhost:5173/src/App.tsx?t=17',
    line: 10,
    column: 5,
  });
  assert.equal(parseScriptLocation('load@http://localhost:3000/static/js/bundle.js:4:2')?.line, 4);
  assert.equal(parseScriptLocation('    at http://localhost:3000/main.js:4:2')?.column, 2);
  assert.equal(parseScriptLocation('    at f (https://example.com/app.js:1:1)'), undefined, 'only loopback');
  assert.equal(parseScriptLocation('    at f (http://localhost:3000/app.js:0:1)'), undefined);
});

test('the index asks for a missing map once, serves it once set, and checks it again later', () => {
  let now = 0;
  const index = new SourceMapIndex(() => now);
  const asked: string[] = [];
  const location = { file: '/app/out/a.js', line: 1, column: 1 };
  assert.equal(index.map(location), undefined, 'nothing to ask yet');
  index.onMissing = (file) => asked.push(file);
  assert.equal(index.map(location), undefined);
  index.map(location);
  assert.deepEqual(asked, ['/app/out/a.js'], 'one request while it loads');

  const version = index.version;
  index.set('/app/out/a.js', new SourceMap({ version: 3, sources: ['/app/src/a.ts'], mappings: 'AAAA' }, same));
  assert.equal(index.version, version + 1);
  assert.equal(index.map(location)?.file, '/app/src/a.ts');
  now = 2500;
  index.map(location);
  assert.equal(asked.length, 2, 'an old map is checked');
  assert.equal(index.map(location)?.file, '/app/src/a.ts', 'and served while it is');
  index.confirm('/app/out/a.js');
  index.map(location);
  assert.equal(asked.length, 2, 'confirmed maps are trusted again');

  index.set('/app/out/none.js', null);
  const before = index.version;
  index.set('/app/out/none.js', null);
  assert.equal(index.version, before, 'still no map changes nothing');
  for (let file = 0; file < 205; file++) index.set(`/f${file}.js`, null);
  assert.equal(index.size, 200, 'the oldest maps go first');
  index.clear();
  assert.equal(index.size, 0);
  assert.equal(index.version, before + 1);
});

function event(raw: string, extra: Partial<LogEvent> = {}): LogEvent {
  return { id: 1, level: 'error', raw, ...extra };
}

test('stack frames map through loaded maps, and errors, changed lines, and frames follow', (t) => {
  t.after(() => {
    sourceMaps.onMissing = undefined;
    sourceMaps.clear();
  });
  const asked: string[] = [];
  sourceMaps.onMissing = (file) => asked.push(file);
  const stack = [
    'TypeError: Cannot read properties of undefined',
    '    at total (/app/out/cart.js:2:5)',
    '    at main (/app/node_modules/runner/index.js:1:1)',
  ].join('\n');
  const before = extractExceptions(event(stack))[0].lines[1];
  assert.deepEqual(before, {
    text: '    at total (/app/out/cart.js:2:5)',
    source: { file: '/app/out/cart.js', line: 2, column: 5 },
  });
  assert.deepEqual(asked, ['/app/out/cart.js'], 'dependencies are not looked up');

  const changes = new ChangedLines();
  changes.set(new Map([['/app/src/cart.ts', [[12, 12]]]]));
  const scope = new ChangeScope(changes);
  assert.equal(scope.matches(event(stack)), false);

  sourceMaps.set(
    '/app/out/cart.js',
    new SourceMap({ version: 3, sources: ['/app/src/cart.ts'], mappings: ';AAWA' }, same),
  );
  const [, frame] = extractExceptions(event(stack))[0].lines;
  assert.deepEqual(frame, {
    text: '    at total (/app/out/cart.js:2:5)',
    source: { file: '/app/src/cart.ts', line: 12, column: 1 },
    compiled: { file: '/app/out/cart.js', line: 2, column: 5 },
  });
  assert.deepEqual(appFrames(event(stack))?.frames[0], { file: '/app/src/cart.ts', line: 12, column: 1 });
  assert.equal(scope.matches(event(stack)), true, 'a new map changes the scope version');
});

test('browser frames map by script URL, and only from browser capture', (t) => {
  t.after(() => {
    sourceMaps.onMissing = undefined;
    sourceMaps.clear();
  });
  const asked: string[] = [];
  sourceMaps.onMissing = (file) => asked.push(file);
  const url = 'http://localhost:5173/src/App.tsx?t=1';
  const record = JSON.stringify({ level: 'error', stack: `TypeError: x\n    at load (${url}:3:9)` });
  const browser = event(record, { isJson: true, stream: 'browser' });
  assert.equal(extractExceptions(browser)[0].lines[1].source, undefined, 'a URL opens nothing until it maps');
  assert.equal(extractExceptions(event(record, { isJson: true, stream: 'stdout' }))[0].lines[1].source, undefined);
  assert.deepEqual(asked, [url], 'only the browser event asked');
  sourceMaps.set(url, new SourceMap({ version: 3, sources: ['src/App.tsx'], mappings: ';;AAIA' }, same));
  assert.deepEqual(extractExceptions(browser)[0].lines[1].source, { file: 'src/App.tsx', line: 5, column: 1 });
});

test('a map whose mappings are damaged maps nothing, and does not fail what reads the frame', () => {
  const index = new SourceMapIndex(() => 0);
  index.set('/out/bad.js', new SourceMap({ version: 3, sources: ['a.ts'], mappings: 'AA!A' }, (source) => source));
  assert.equal(index.map({ file: '/out/bad.js', line: 1, column: 1 }), undefined);
  assert.equal(index.map({ file: '/out/bad.js', line: 1, column: 1 }), undefined);
});

test('a file whose map placed a frame is counted once, however often it is read or rebuilt', () => {
  const index = new SourceMapIndex(() => 0);
  const map = () => new SourceMap({ version: 3, sources: ['a.ts'], mappings: 'AAAA' }, same);
  index.set('/out/a.js', map());
  index.set('/out/none.js', null);
  assert.equal(index.used, 0, 'a loaded map alone is not used');
  index.map({ file: '/out/none.js', line: 1, column: 1 });
  index.map({ file: '/out/a.js', line: 9, column: 1 });
  assert.equal(index.used, 0, 'nor one that does not cover the frame');
  index.map({ file: '/out/a.js', line: 1, column: 1 });
  index.map({ file: '/out/a.js', line: 1, column: 1 });
  index.set('/out/a.js', map());
  index.map({ file: '/out/a.js', line: 1, column: 1 });
  assert.equal(index.used, 1);
});

test('the least recently used map makes room, and is not loaded again at once', () => {
  let now = 0;
  const index = new SourceMapIndex(() => now);
  const asked: string[] = [];
  index.onMissing = (file) => asked.push(file);
  const map = () => new SourceMap({ version: 3, sources: ['a.ts'], mappings: 'AAAA' }, (source) => source);
  for (let i = 0; i < 200; i++) index.set(`/out/${i}.js`, map());
  assert.ok(index.map({ file: '/out/0.js', line: 1, column: 1 }), 'used, so it stays');
  index.set('/out/200.js', map());
  assert.equal(index.has('/out/0.js'), true);
  assert.equal(index.has('/out/1.js'), false);
  index.map({ file: '/out/1.js', line: 1, column: 1 });
  assert.deepEqual(asked, [], 'logs that name more files than are kept do not load maps without end');
  now += 5 * 60_000;
  index.map({ file: '/out/1.js', line: 1, column: 1 });
  assert.deepEqual(asked, ['/out/1.js']);
});
