import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { UsageCache } from './usage-cache';

const days = (tokens: number) => ({
  '2026-12-18': {
    tokens,
    models: { opus: { input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 } },
  },
});

async function withFile(run: (file: string, dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'logline-usage-cache-'));
  try {
    await run(join(dir, 'storage', 'usage-claude.json'), dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
async function opened(file: string): Promise<UsageCache> {
  const cache = new UsageCache(file);
  await cache.load();
  return cache;
}

test('totals are saved for the next start, for files that have not changed since', async () => {
  await withFile(async (file) => {
    const cache = await opened(file);
    cache.set('/a.jsonl', { size: 10, mtimeMs: 5, days: days(7) });
    cache.set('/b.jsonl', { size: 20, mtimeMs: 6, days: {} });
    await cache.save();
    assert.deepEqual(await readdir(join(file, '..')), ['usage-claude.json'], 'nothing staged is left behind');
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600, 'only the user can read it');

    const next = await opened(file);
    assert.deepEqual(next.get('/a.jsonl', 10, 5), days(7));
    assert.deepEqual(next.get('/b.jsonl', 20, 6), {}, 'a file with nothing in it is not read again either');
    assert.equal(next.get('/a.jsonl', 11, 5), undefined, 'it grew');
    assert.equal(next.get('/a.jsonl', 10, 6), undefined, 'it was written to');
    assert.equal(next.get('/c.jsonl', 10, 5), undefined);

    next.keep(new Set(['/b.jsonl']));
    await next.save();
    assert.equal((await opened(file)).get('/a.jsonl', 10, 5), undefined);
    next.keep(new Set());
    await next.save();
    await assert.rejects(stat(file), 'an empty cache leaves no file');
  });
});

test('a cache is written only when something changed', async () => {
  await withFile(async (file) => {
    const cache = await opened(file);
    cache.keep(new Set(['/a.jsonl']));
    await cache.save();
    await assert.rejects(stat(file));
  });
});

test('a damaged cache, or one of another version, is an empty one', async () => {
  await withFile(async (_, dir) => {
    const file = join(dir, 'usage.json');
    const good = { size: 1, mtimeMs: 1, days: days(1) };
    const spent = days(1)['2026-12-18'];
    for (const text of [
      '{"version":1,"files":{"/a',
      'null',
      '{"version":1}',
      JSON.stringify({ version: 2, files: { '/a': good } }),
      ...[
        null,
        { ...good, size: '1' },
        { ...good, days: null },
        { ...good, days: { yesterday: spent } },
        { ...good, days: { '2026-12-18': { tokens: 1 } } },
        { ...good, days: { '2026-12-18': { tokens: 1, models: { opus: { input: 'many' } } } } },
      ].map((entry) => JSON.stringify({ version: 1, files: { '/a': entry } })),
    ]) {
      await writeFile(file, text);
      assert.equal((await opened(file)).get('/a', 1, 1), undefined, text);
    }
    await writeFile(file, JSON.stringify({ version: 1, files: { '/a': good, '/b': null } }));
    assert.deepEqual((await opened(file)).get('/a', 1, 1), days(1), 'one bad entry does not lose the others');
  });
});

test('a cache that cannot be saved is no trouble', async () => {
  await withFile(async (_, dir) => {
    await writeFile(join(dir, 'taken'), 'a file where the folder should be');
    const cache = await opened(join(dir, 'taken', 'usage.json'));
    cache.set('/a.jsonl', { size: 1, mtimeMs: 1, days: {} });
    await cache.save();
    assert.equal(await readFile(join(dir, 'taken'), 'utf8'), 'a file where the folder should be');
  });
});
