import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { startOfDay } from '../core/agents/codex-usage';
import type { UsageHistory } from '../core/agents/usage-ledger';
import { ClaudeUsageReader } from './claude-usage-reader';
import { CODEX_SCAN_MS, CodexUsageReader } from './codex-usage-reader';
import { JsonlTail } from './jsonl-tail';
import { UsageCache } from './usage-cache';
import { UsageFiles } from './usage-files';

// How the readers follow a longer period than today: both use UsageFiles, so what one shows holds for the other.

// Noon on the 20th, so the month and the last 7 days both hold days before today.
const NOW = new Date(2026, 11, 20, 12).getTime();
const on = (month: number, day: number) => new Date(2026, month - 1, day, 12).getTime();

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function folder(): string {
  roots.push(mkdtempSync(join(tmpdir(), 'logline-usage-files-')));
  return roots.at(-1)!;
}
function write(file: string, text: string, at: number): string {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
  utimesSync(file, new Date(at), new Date(at));
  return file;
}
const reply = (id: string, at: number, output = 10) =>
  `${JSON.stringify({ type: 'assistant', timestamp: new Date(at).toISOString(), message: { id, usage: { output_tokens: output } } })}\n`;
const turn = (at: number, tokens: number, percent = 10) =>
  `${JSON.stringify({
    timestamp: new Date(at).toISOString(),
    payload: {
      type: 'token_count',
      info: { last_token_usage: { total_tokens: tokens } },
      rate_limits: { primary: { used_percent: percent, window_minutes: 300, resets_at: NOW / 1000 + 3600 } },
    },
  })}\n`;

/** The files each read opened, by name, and how to stop listening. */
function opened() {
  const names: string[] = [];
  const read = JsonlTail.prototype.read;
  JsonlTail.prototype.read = function (this: JsonlTail, ...args) {
    names.push(this.file.split(/[\\/]/).at(-1)!);
    return read.apply(this, args);
  };
  return { take: () => names.splice(0).sort(), stop: () => void (JsonlTail.prototype.read = read) };
}

function claude(root: string, options: { history?: UsageHistory; cache?: boolean; dirs?: string[] } = {}) {
  const state = { now: NOW, history: options.history ?? 'month', removed: new Set<string>() };
  const reader = new ClaudeUsageReader({
    claudeDirs: async () => options.dirs ?? [root],
    window: () => ({ history: state.history, monthStart: 1 }),
    removed: () => state.removed,
    ...(options.cache === false ? {} : { cache: new UsageCache(join(root, 'storage', 'usage-claude.json')) }),
    now: () => state.now,
  });
  /** What was spent since the first of the month. */
  const month = async (from = '2026-12-01') => {
    await reader.poll();
    return (reader as unknown as { tally: { totals(now: number, from: string): { tokens: number } } }).tally.totals(
      state.now,
      from,
    ).tokens;
  };
  return { reader, state, month };
}

test('files are read back over the period, each day counted, and older files are not opened', async () => {
  const root = folder();
  const shop = join(root, 'projects', '-shop');
  write(join(shop, 'today.jsonl'), reply('a', on(12, 19), 1) + reply('b', NOW, 2), NOW);
  write(join(shop, 'early.jsonl'), reply('c', on(12, 2), 4), on(12, 2));
  write(join(shop, 'november.jsonl'), reply('d', on(11, 25), 8), on(11, 25));
  write(join(shop, 'old.jsonl'), reply('e', on(11, 10), 16), on(11, 10));
  const files = opened();
  try {
    const { reader, state, month } = claude(root);
    assert.equal(await month(), 7);
    assert.deepEqual(files.take(), ['early.jsonl', 'today.jsonl']);
    const usage = await reader.poll();
    assert.equal(usage.tokens, 2, 'its own count is still of today');
    assert.deepEqual(
      Object.entries(usage.periods!).map(([period, total]) => [period, total.tokens]),
      [
        ['today', 2],
        ['week', 3],
        ['month', 7],
      ],
    );
    assert.equal(usage.reading, undefined);
    assert.deepEqual(files.take(), ['today.jsonl'], 'a file that is done is left alone');
    // The setting applies at once, not at the next scan.
    state.history = '30days';
    assert.equal(await month('2026-11-01'), 15);
    assert.deepEqual(files.take(), ['november.jsonl', 'today.jsonl']);
    state.history = 'today';
    assert.equal(await month('2026-11-01'), 3, "a file of today's still has its own earlier days");
  } finally {
    files.stop();
  }
});

test('a restart counts older files by their saved totals, and reads the ones that changed', async () => {
  const root = folder();
  const shop = join(root, 'projects', '-shop');
  write(join(shop, 'today.jsonl'), reply('a', NOW, 1), NOW);
  write(join(shop, 'done.jsonl'), reply('b', on(12, 5), 2), on(12, 5));
  const grown = write(join(shop, 'grown.jsonl'), reply('c', on(12, 6), 4), on(12, 6));
  const files = opened();
  try {
    assert.equal(await claude(root).month(), 7);
    assert.deepEqual(files.take(), ['done.jsonl', 'grown.jsonl', 'today.jsonl']);

    const again = claude(root);
    assert.equal(await again.month(), 7);
    assert.deepEqual(files.take(), ['today.jsonl']);

    // A saved file that is written to again is read whole, and not on top of what was saved.
    appendFileSync(grown, reply('d', NOW, 8));
    utimesSync(grown, new Date(NOW), new Date(NOW));
    again.state.now += CODEX_SCAN_MS;
    assert.equal(await again.month(), 15);
    assert.deepEqual(files.take(), ['grown.jsonl', 'today.jsonl']);
    assert.equal(await claude(root).month(), 15);
    assert.deepEqual(files.take(), ['grown.jsonl', 'today.jsonl']);

    rmSync(join(shop, 'done.jsonl'));
    assert.equal(await claude(root).month(), 13, 'a deleted transcript takes its saved days with it');
  } finally {
    files.stop();
  }
});

test("a day that ends is saved with its file, and the next day's start does not read it again", async () => {
  const root = folder();
  write(join(root, 'projects', '-shop', 'a.jsonl'), reply('a', NOW, 1), NOW);
  const { state, month } = claude(root);
  assert.equal(await month(), 1);
  state.now = on(12, 21);
  assert.equal(await month(), 1);
  const files = opened();
  try {
    const next = claude(root);
    next.state.now = on(12, 21);
    assert.equal(await next.month(), 1);
    assert.deepEqual(files.take(), []);
  } finally {
    files.stop();
  }
});

test('a removed session leaves the period, and is counted by its saved totals once restored', async () => {
  const root = folder();
  const gone = write(join(root, 'projects', '-shop', 'a.jsonl'), reply('a', on(12, 5), 1), on(12, 5));
  write(join(root, 'projects', '-shop', 'b.jsonl'), reply('b', on(12, 6), 2), on(12, 6));
  const { state, month } = claude(root);
  assert.equal(await month(), 3);
  const files = opened();
  try {
    state.removed = new Set([gone]);
    assert.equal(await month(), 2);
    state.now += CODEX_SCAN_MS;
    assert.equal(await month(), 2);
    state.removed = new Set();
    state.now += CODEX_SCAN_MS;
    assert.equal(await month(), 3);
    assert.deepEqual(files.take(), []);
  } finally {
    files.stop();
  }
});

test('a project folder linked into a second account is counted once', async (t) => {
  const root = folder();
  const first = join(root, 'one');
  const second = join(root, 'two');
  write(join(first, 'projects', '-shop', 'a.jsonl'), reply('a', on(12, 5), 1), on(12, 5));
  mkdirSync(join(second, 'projects'), { recursive: true });
  try {
    symlinkSync(join(first, 'projects', '-shop'), join(second, 'projects', '-shop'), 'junction');
  } catch {
    return t.skip('links are not allowed here');
  }
  assert.equal(await claude(root, { dirs: [first, second] }).month(), 1);
});

test('without a place to save them, totals are read from the files', async () => {
  const root = folder();
  write(join(root, 'projects', '-shop', 'a.jsonl'), reply('a', on(12, 5), 1), on(12, 5));
  assert.equal(await claude(root, { cache: false }).month(), 1);
});

test('a poll stops at its budget with the newest files read, and the next goes on', async () => {
  const root = folder();
  const older = write(join(root, 'older.jsonl'), 'one\n', on(12, 5));
  const newer = write(join(root, 'newer.jsonl'), 'two\n', NOW);
  const lines: string[] = [];
  const tally = { forget: () => undefined, days: () => ({}), restore: () => undefined };
  const files = new UsageFiles({ tally, onLine: (line) => lines.push(line) });
  await files.scan([older, newer, join(root, 'missing.jsonl')], on(12, 1), startOfDay(NOW), NOW);
  await files.read(1, startOfDay(NOW), NOW);
  assert.deepEqual(lines, ['two']);
  assert.deepEqual(files.reading(), { newest: on(12, 5), share: 0.5 });
  await files.read(1, startOfDay(NOW), NOW);
  assert.deepEqual(lines, ['two', 'one']);
  assert.equal(files.reading(), undefined);
  // A file that cannot be read any more is not waited for.
  writeFileSync(older, 'one\nmore\n');
  await files.scan([older, newer], on(12, 1), startOfDay(NOW), NOW);
  rmSync(older);
  await files.read(1, startOfDay(NOW), NOW);
  assert.equal(files.reading(), undefined);
});

test('Codex sessions are found in the folders of the period, and in the newest ones before it', async () => {
  const root = folder();
  const session = (day: string, name: string, text: string, at: number) =>
    write(join(root, 'sessions', ...day.split('-'), name), text, at);
  session('2026-12-20', 'today.jsonl', turn(NOW, 1, 40), NOW);
  session('2026-12-02', 'early.jsonl', turn(on(12, 2), 2), on(12, 2));
  // Began in November and was still used in December.
  session('2026-11-28', 'long.jsonl', turn(on(11, 28), 100) + turn(on(12, 3), 4), on(12, 3));
  session('2026-11-27', 'over.jsonl', turn(on(11, 27), 100), on(11, 27));
  const files = opened();
  const start = () =>
    new CodexUsageReader({
      codexDir: root,
      window: () => ({ history: 'month', monthStart: 1 }),
      cache: new UsageCache(join(root, 'storage', 'usage-codex.json')),
      now: () => NOW,
    });
  const month = (reader: CodexUsageReader) =>
    (reader as unknown as { tally: { totals(now: number, from: string): { tokens: number } } }).tally.totals(
      NOW,
      '2026-12-01',
    ).tokens;
  try {
    const reader = start();
    assert.equal((await reader.poll()).tokens, 1);
    assert.equal(month(reader), 7);
    assert.deepEqual(files.take(), ['early.jsonl', 'long.jsonl', 'today.jsonl']);
    const again = start();
    assert.equal((await again.poll()).limits[0].usedPercent, 40);
    assert.equal(month(again), 7);
    assert.deepEqual(files.take(), ['today.jsonl']);
    // With nothing used today, the newest session is still read itself, for the plan's limits.
    rmSync(join(root, 'sessions', '2026', '12', '20'), { recursive: true });
    assert.equal((await start().poll()).limits.length, 1);
    assert.deepEqual(files.take(), ['early.jsonl']);
  } finally {
    files.stop();
  }
});
