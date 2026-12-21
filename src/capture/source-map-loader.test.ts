import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import { SourceMapIndex } from '../core/errors/source-maps';
import { dataUrl, fileSource, mappingUrl, servedSource, SourceMapLoader } from './source-map-loader';

/** A map whose generated line 2 comes from line `line` of `source`. */
const map = (source: string, line: number) =>
  JSON.stringify({ version: 3, sources: [source], mappings: `;AA${vlq(line - 1)}A` });

function vlq(value: number): string {
  const digits = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let rest = value < 0 ? (-value << 1) | 1 : value << 1;
  let out = '';
  do {
    let digit = rest & 31;
    rest >>>= 5;
    if (rest) digit |= 32;
    out += digits[digit];
  } while (rest);
  return out;
}

function workspace(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(path.join(tmpdir(), 'logline-maps-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'out'));
  mkdirSync(path.join(root, 'src'));
  return root;
}

function harness(roots: string[], fetch?: ConstructorParameters<typeof SourceMapLoader>[0]['fetch']) {
  let now = 0;
  const index = new SourceMapIndex(() => now);
  let changed = 0;
  const loader = new SourceMapLoader({ index, roots: () => roots, changed: () => changed++, fetch, now: () => now });
  const lookup = async (file: string, line = 2, column = 1) => {
    index.map({ file, line, column });
    await loader.settled();
    return index.map({ file, line, column });
  };
  return {
    index,
    loader,
    lookup,
    later: (ms: number) => (now += ms),
    changes: () => changed,
  };
}

test('a compiled file maps through the map its comment names, inline or beside it, or its .map neighbour', async (t) => {
  const root = workspace(t);
  writeFileSync(path.join(root, 'out', 'cart.js'), 'a();\nb();\n//# sourceMappingURL=cart.js.map\n');
  writeFileSync(path.join(root, 'out', 'cart.js.map'), map('../src/cart.ts', 12));
  const inline = Buffer.from(map('../src/inline.ts', 7)).toString('base64');
  writeFileSync(
    path.join(root, 'out', 'inline.js'),
    `a();\nb();\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,${inline}\n`,
  );
  writeFileSync(path.join(root, 'out', 'plain.js'), 'a();\nb();\n');
  writeFileSync(path.join(root, 'out', 'plain.js.map'), map('webpack://app/./src/plain.ts', 3));
  writeFileSync(path.join(root, 'out', 'none.js'), 'a();\nb();\n');
  const h = harness([root]);
  t.after(() => h.loader.dispose());

  assert.deepEqual(await h.lookup(path.join(root, 'out', 'cart.js')), {
    file: path.join(root, 'src', 'cart.ts'),
    line: 12,
    column: 1,
  });
  assert.equal((await h.lookup(path.join(root, 'out', 'inline.js')))?.file, path.join(root, 'src', 'inline.ts'));
  assert.deepEqual(
    await h.lookup('out/plain.js'),
    { file: 'src/plain.ts', line: 3, column: 1 },
    'relative to a folder',
  );
  assert.equal(await h.lookup(path.join(root, 'out', 'none.js')), undefined);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.ok(h.changes() >= 1, 'the change is reported');
});

test('a rebuilt file is read again, and an unchanged one is not', async (t) => {
  const root = workspace(t);
  const compiled = path.join(root, 'out', 'cart.js');
  const mapFile = path.join(root, 'out', 'cart.js.map');
  writeFileSync(compiled, 'a();\nb();\n//# sourceMappingURL=cart.js.map\n');
  writeFileSync(mapFile, map('../src/cart.ts', 12));
  const h = harness([root]);
  t.after(() => h.loader.dispose());
  assert.equal((await h.lookup(compiled))?.line, 12);
  const version = h.index.version;
  h.later(3000);
  assert.equal((await h.lookup(compiled))?.line, 12);
  assert.equal(h.index.version, version, 'unchanged files keep their map');

  writeFileSync(mapFile, map('../src/cart.ts', 40));
  utimesSync(mapFile, new Date(), new Date(Date.now() + 5000));
  h.later(3000);
  assert.equal(
    h.index.map({ file: compiled, line: 2, column: 1 })?.line,
    12,
    'the old map serves while the new one loads',
  );
  await h.loader.settled();
  assert.equal(h.index.map({ file: compiled, line: 2, column: 1 })?.line, 40);
  assert.equal(h.index.version, version + 1);
});

test('a map evicted from the index is read again, though its file is unchanged', async (t) => {
  const root = workspace(t);
  const compiled = path.join(root, 'out', 'cart.js');
  writeFileSync(compiled, 'a();\nb();\n//# sourceMappingURL=cart.js.map\n');
  writeFileSync(path.join(root, 'out', 'cart.js.map'), map('../src/cart.ts', 12));
  const h = harness([root]);
  t.after(() => h.loader.dispose());
  assert.equal((await h.lookup(compiled))?.line, 12);
  for (let i = 0; i < 200; i++) h.index.set(`other-${i}.js`, null);
  assert.equal(h.index.has(compiled), false);
  h.later(5 * 60_000);
  assert.equal((await h.lookup(compiled))?.line, 12);
});

test('files outside the workspace folders are never read', async (t) => {
  const root = workspace(t);
  const elsewhere = workspace(t);
  const compiled = path.join(elsewhere, 'out', 'cart.js');
  writeFileSync(compiled, 'a();\nb();\n//# sourceMappingURL=cart.js.map\n');
  writeFileSync(path.join(elsewhere, 'out', 'cart.js.map'), map('../src/cart.ts', 12));
  writeFileSync(
    path.join(root, 'out', 'escape.js'),
    `a();\nb();\n//# sourceMappingURL=${path.join(elsewhere, 'out', 'cart.js.map')}\n`,
  );
  writeFileSync(path.join(root, 'out', 'remote.js'), 'a();\nb();\n//# sourceMappingURL=https://example.com/x.map\n');
  writeFileSync(path.join(root, 'out', 'broken.js'), 'a();\nb();\n//# sourceMappingURL=broken.js.map\n');
  writeFileSync(path.join(root, 'out', 'broken.js.map'), '{nope');
  const h = harness([root]);
  t.after(() => h.loader.dispose());
  assert.equal(await h.lookup(compiled), undefined);
  assert.equal(await h.lookup(path.join(root, 'out', 'escape.js')), undefined, 'a map outside the folders');
  assert.equal(await h.lookup(path.join(root, 'out', 'remote.js')), undefined, 'a map URL');
  assert.equal(await h.lookup(path.join(root, 'out', 'broken.js')), undefined, 'a map that is not JSON');
  assert.equal(await h.lookup('../outside.js'), undefined);
  assert.equal(await harness([]).lookup(compiled), undefined, 'no folder, no reads');
});

test("a browser frame maps through the dev server's map for its script", async (t) => {
  const requests: string[] = [];
  const served: Record<string, { body: string; headers?: Record<string, string> }> = {
    'http://localhost:5173/src/App.tsx?t=1': {
      body: `a();\nb();\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(map('/src/App.tsx', 9)).toString('base64')}`,
    },
    'http://localhost:3000/static/js/bundle.js': { body: 'a();\nb();\n', headers: { SourceMap: 'bundle.js.map' } },
    'http://localhost:3000/static/js/bundle.js.map': { body: map('webpack://shop/./src/index.js', 4) },
    'http://localhost:3000/static/js/other.js': { body: 'a();\n//# sourceMappingURL=http://127.0.0.1:9/x.map' },
    'http://localhost:3000/static/js/missing.js': { body: 'a();\n' },
  };
  const h = harness(['/work'], async (url) => {
    requests.push(url);
    const page = served[url];
    return new Response(page?.body ?? 'not found', { status: page ? 200 : 404, headers: page?.headers });
  });
  t.after(() => h.loader.dispose());
  for (const url of [...Object.keys(served), 'http://localhost:3000/static/js/gone.js']) h.index.scriptLoaded(url);
  assert.equal(await h.lookup('http://127.0.0.1:8080/admin/reset?all=1'), undefined, 'a URL only a stack names');
  assert.equal(requests.length, 0, 'is never fetched');
  assert.deepEqual(await h.lookup('http://localhost:5173/src/App.tsx?t=1'), {
    file: 'src/App.tsx',
    line: 9,
    column: 1,
  });
  assert.deepEqual(await h.lookup('http://localhost:3000/static/js/bundle.js'), {
    file: 'src/index.js',
    line: 4,
    column: 1,
  });
  assert.equal(await h.lookup('http://localhost:3000/static/js/other.js'), undefined, 'a map on another server');
  assert.equal(await h.lookup('http://localhost:3000/static/js/missing.js'), undefined);
  assert.equal(await h.lookup('http://localhost:3000/static/js/gone.js'), undefined, 'a 404');
  assert.ok(!requests.includes('http://127.0.0.1:9/x.map'));

  const count = requests.length;
  h.later(3000);
  await h.lookup('http://localhost:3000/static/js/bundle.js');
  assert.equal(requests.length, count, 'scripts are fetched again only after a while');
  h.later(10_000);
  await h.lookup('http://localhost:3000/static/js/bundle.js');
  assert.equal(requests.length, count + 1, 'then once, and the map only when the script changed');
});

test('a server that cannot be reached is asked again only after a while', async (t) => {
  let calls = 0;
  const h = harness(['/work'], async () => {
    calls++;
    throw new Error('ECONNREFUSED');
  });
  t.after(() => h.loader.dispose());
  h.index.scriptLoaded('http://localhost:3000/app.js');
  h.index.scriptLoaded('https://example.com/app.js');
  assert.equal(await h.lookup('http://localhost:3000/app.js'), undefined);
  h.later(3000);
  await h.lookup('http://localhost:3000/app.js');
  assert.equal(calls, 1);
  assert.equal(await h.lookup('https://example.com/app.js'), undefined, 'never off this machine');
  assert.equal(calls, 1);
});

test('reset forgets every map, and a disposed loader asks for nothing', async (t) => {
  const root = workspace(t);
  const compiled = path.join(root, 'out', 'cart.js');
  writeFileSync(compiled, 'a();\nb();\n//# sourceMappingURL=cart.js.map\n');
  writeFileSync(path.join(root, 'out', 'cart.js.map'), map('../src/cart.ts', 12));
  const h = harness([root]);
  assert.equal((await h.lookup(compiled))?.line, 12);
  const changes = h.changes();
  h.loader.reset();
  assert.equal(h.index.size, 0);
  assert.equal(h.changes(), changes + 1);
  h.loader.dispose();
  assert.equal(h.index.onMissing, undefined);
  assert.equal(await h.lookup(compiled), undefined);
});

test('the map reference, data URLs, and source paths are read as bundlers write them', () => {
  assert.equal(mappingUrl('x();\n//# sourceMappingURL=a.js.map\n'), 'a.js.map');
  assert.equal(mappingUrl('x();\n//@ sourceMappingURL=a.js.map'), 'a.js.map');
  assert.equal(mappingUrl('x();\n/*# sourceMappingURL=a.css.map */'), 'a.css.map');
  assert.equal(
    mappingUrl('//# sourceMappingURL=old.map\nx();\n//# sourceMappingURL=new.map'),
    'new.map',
    'the last one counts',
  );
  assert.equal(mappingUrl('const s = "sourceMappingURL=fake.map";'), undefined, 'only in a comment');
  assert.equal(mappingUrl('x();'), undefined);

  assert.equal(dataUrl(`data:application/json;base64,${Buffer.from('{"a":1}').toString('base64')}`), '{"a":1}');
  assert.equal(dataUrl('data:application/json,%7B%22a%22%3A1%7D'), '{"a":1}');
  assert.equal(dataUrl('data:application/json'), undefined);
  assert.equal(dataUrl('data:application/json,%E0%A4%A'), undefined);

  const dir = path.join(path.sep, 'app', 'out');
  assert.equal(fileSource('../src/a.ts', dir), path.resolve(dir, '../src/a.ts'));
  assert.equal(fileSource('webpack://app/./src/a.ts?3f2a', dir), 'src/a.ts');
  assert.equal(fileSource('webpack:///webpack/bootstrap', dir), undefined, "a bundler's own runtime");
  assert.equal(fileSource('https://example.com/a.ts', dir), undefined);

  const roots = [path.join(path.sep, 'work')];
  const at = 'http://localhost:5173/src/App.tsx.map';
  assert.equal(servedSource('App.tsx', at, roots), 'src/App.tsx');
  assert.equal(servedSource('/src/App.tsx', at, roots), 'src/App.tsx');
  assert.equal(
    servedSource(path.join(path.sep, 'work', 'src', 'App.tsx'), at, roots),
    path.join(path.sep, 'work', 'src', 'App.tsx'),
  );
  assert.equal(servedSource('/@fs/work/lib/x.ts', at, roots), path.normalize('/work/lib/x.ts'));
  assert.equal(servedSource('webpack://shop/./src/index.js', at, roots), 'src/index.js');
  assert.equal(servedSource('data:text/plain,x', at, roots), undefined);
});

test('a source a served map names that cannot be a path is left out alone', () => {
  if (process.platform !== 'win32')
    assert.equal(servedSource('file://buildhost/app/util.ts', 'http://localhost:3000/a.js.map', []), undefined);
  assert.equal(servedSource('/src/App.tsx', 'http://localhost:3000/a.js.map', []), 'src/App.tsx');
});
