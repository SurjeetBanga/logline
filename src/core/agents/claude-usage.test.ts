import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ClaudeUsageTally, readClaudeUsageLine, type ClaudeUsageRecord } from './claude-usage';

// Local times, as the tally's day is the local day.
const NOON = new Date(2026, 10, 15, 12).getTime();
const YESTERDAY = new Date(2026, 10, 14, 23).getTime();
const TOMORROW = new Date(2026, 10, 16, 9).getTime();

const line = (
  at: number,
  extra: object = {},
  usage: object | null = {
    input_tokens: 10,
    cache_creation_input_tokens: 5,
    cache_read_input_tokens: 100,
    output_tokens: 20,
  },
) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: new Date(at).toISOString(),
    message: { id: 'msg_1', ...(usage ? { usage } : {}) },
    ...extra,
  });
const record = (id: string, at: number, input = 15, output = 20, cached = 100): ClaudeUsageRecord => ({
  id,
  at,
  input,
  output,
  cached,
});

test('an assistant line gives its reply id, time, and tokens', () => {
  assert.deepEqual(readClaudeUsageLine(line(NOON)), {
    id: 'msg_1',
    at: NOON,
    input: 15,
    output: 20,
    cached: 100,
    written: 5,
  });
  // Without a message id the request id stands in.
  const request = JSON.stringify({
    type: 'assistant',
    requestId: 'req_9',
    timestamp: new Date(NOON).toISOString(),
    message: { usage: { output_tokens: 3 } },
  });
  assert.deepEqual(readClaudeUsageLine(request), { id: 'req_9', at: NOON, input: 0, output: 3, cached: 0 });
});

test('lines that are not an assistant reply with usage and a time are skipped', () => {
  assert.equal(readClaudeUsageLine('not json "usage" "assistant"'), undefined);
  assert.equal(
    readClaudeUsageLine(JSON.stringify({ type: 'user', message: { usage: {}, note: 'assistant' } })),
    undefined,
  );
  assert.equal(readClaudeUsageLine(line(NOON, {}, null)), undefined);
  assert.equal(readClaudeUsageLine(JSON.stringify({ type: 'assistant', message: { usage: 'usage' } })), undefined);
  assert.equal(readClaudeUsageLine(line(NOON, { timestamp: 'later' })), undefined);
  assert.equal(
    readClaudeUsageLine(
      JSON.stringify({ type: 'assistant', timestamp: new Date(NOON).toISOString(), message: { usage: {} } }),
    ),
    undefined,
    'no id',
  );
});

test('the tally counts each reply once, per file, and today unless asked for more', () => {
  const tally = new ClaudeUsageTally();
  assert.deepEqual(tally.totals(NOON), { tokens: 0, cachedShare: 0, models: {} });
  tally.add(record('a', NOON), 'one.jsonl', NOON);
  tally.add(record('a', NOON), 'one.jsonl', NOON);
  tally.add(record('b', NOON, 5, 5, 0), 'two.jsonl', NOON);
  tally.add(record('old', YESTERDAY), 'one.jsonl', NOON);
  // The same reply in a copy of the file, in another Claude Code folder.
  tally.add(record('b', NOON, 5, 5, 0), 'copy/two.jsonl', NOON);
  const totals = tally.totals(NOON);
  assert.equal(totals.tokens, 15 + 100 + 20 + 10);
  assert.equal(totals.cachedShare, 100 / 120);
  tally.forget('two.jsonl');
  assert.equal(tally.totals(NOON).tokens, 145);
  tally.forget('copy/two.jsonl');
  assert.equal(tally.totals(NOON).tokens, 135);
  // A new day starts again.
  assert.deepEqual(tally.totals(TOMORROW), { tokens: 0, cachedShare: 0, models: {} });
  tally.add(record('c', TOMORROW, 1, 1, 0), 'one.jsonl', TOMORROW);
  assert.equal(tally.totals(TOMORROW).tokens, 2);
});

test('a day that ended keeps its sums, with each reply still counted once', () => {
  const tally = new ClaudeUsageTally();
  tally.add({ ...record('a', NOON, 15, 20, 100), model: 'opus', written: 5 }, 'one.jsonl', NOON);
  tally.add(record('b', NOON, 5, 5, 0), 'one.jsonl', NOON);
  tally.add(record('b', NOON, 5, 5, 0), 'copy/one.jsonl', NOON);
  const before = tally.totals(NOON);
  // Midnight passes, and the last reply of the day is written once more, longer.
  assert.equal(tally.totals(TOMORROW).tokens, 0);
  assert.deepEqual(tally.totals(TOMORROW, '2026-11-15'), before);
  tally.add(record('b', NOON, 5, 9, 0), 'one.jsonl', TOMORROW);
  assert.equal(tally.totals(TOMORROW, '2026-11-15').tokens, before.tokens + 4);
  tally.add(record('c', TOMORROW, 1, 1, 0), 'one.jsonl', TOMORROW);
  assert.equal(tally.totals(TOMORROW, '2026-11-15').tokens, before.tokens + 6);
  assert.equal(tally.totals(TOMORROW).tokens, 2);
  tally.forget('one.jsonl');
  assert.equal(tally.totals(TOMORROW, '2026-11-15').tokens, 0);
});

test('replies of past days are counted once though each part repeats them, back to the oldest day kept', () => {
  const tally = new ClaudeUsageTally();
  const first = new Date(2026, 9, 16, 1).getTime();
  const tooOld = new Date(2026, 9, 15, 23).getTime();
  tally.add(record('older', tooOld), 'one.jsonl', NOON);
  tally.add(record('a', first, 1, 1, 0), 'one.jsonl', NOON);
  tally.add(record('a', first, 1, 1, 0), 'one.jsonl', NOON);
  tally.add(record('b', YESTERDAY, 2, 1, 2), 'one.jsonl', NOON);
  tally.add(record('b', YESTERDAY, 2, 6, 2), 'one.jsonl', NOON);
  assert.deepEqual(tally.totals(NOON, '2026-01-01'), {
    tokens: 12,
    cachedShare: 2 / 5,
    models: { '': { input: 3, output: 7, cacheRead: 2, cacheWrite: 0, cacheWrite1h: 0 } },
  });
  assert.equal(tally.totals(NOON, '2026-11-14').tokens, 10);
  assert.equal(tally.totals(NOON).tokens, 0);
  // A day later the oldest day is dropped.
  assert.equal(tally.totals(TOMORROW, '2026-01-01').tokens, 10);
});

test('a reply keeps its model and its cache writes for five minutes and for an hour, to price the day', () => {
  const opus = line(
    NOON,
    {},
    {
      input_tokens: 10,
      cache_creation_input_tokens: 50,
      cache_creation: { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 30 },
      cache_read_input_tokens: 100,
      output_tokens: 20,
    },
  ).replace('"id":"msg_1"', '"id":"msg_1","model":"claude-opus-5-5"');
  const reply = readClaudeUsageLine(opus)!;
  assert.deepEqual(reply, {
    id: 'msg_1',
    at: NOON,
    input: 60,
    output: 20,
    cached: 100,
    model: 'claude-opus-5-5',
    written: 20,
    written1h: 30,
  });
  // A reply Claude Code wrote itself names no model.
  const synthetic = line(NOON).replace('"id":"msg_1"', '"id":"msg_2","model":"<synthetic>"');
  assert.equal(readClaudeUsageLine(synthetic)?.model, undefined);
  const tally = new ClaudeUsageTally();
  tally.add(reply, 'one.jsonl', NOON);
  tally.add(readClaudeUsageLine(synthetic)!, 'one.jsonl', NOON);
  assert.deepEqual(tally.totals(NOON).models, {
    'claude-opus-5-5': { input: 10, output: 20, cacheRead: 100, cacheWrite: 20, cacheWrite1h: 30 },
    '': { input: 10, output: 20, cacheRead: 100, cacheWrite: 5, cacheWrite1h: 0 },
  });
});
