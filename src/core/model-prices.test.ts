import assert from 'node:assert/strict';
import { test } from 'node:test';
import { costOf, dollars, modelKey, priceTable } from './model-prices';

test('a model is found under the names providers and agents give it', () => {
  assert.deepEqual(
    [
      'claude-opus-4-8',
      'us.anthropic.claude-opus-4-8-20260101-v1:0',
      'anthropic.claude-opus-4-8-v1:0',
      'anthropic/claude-opus-4.8',
      'claude-opus-4-8[1m]',
      'Claude-Opus-4-8@20260101',
      'claude-opus-4-8-latest',
    ].map(modelKey),
    Array(7).fill('claude-opus-4-8'),
  );
  assert.equal(modelKey('claude-haiku-4-5-20251001'), 'claude-haiku-4-5');
  assert.equal(modelKey('gpt-4o-2024-08-06'), 'gpt-4o');
  assert.equal(modelKey('openai/gpt-5.3-codex'), 'gpt-5-3-codex');
});

test('a model without a price of its own has none, and a Codex variant costs its base model', () => {
  const price = priceTable();
  assert.equal(price('claude-opus-4-9'), undefined);
  assert.equal(price('claude-opus-4-1')?.input, 15);
  assert.equal(price('claude-opus-4')?.input, 15);
  assert.equal(price(undefined), undefined);
  assert.equal(price('gpt-5.3-codex')?.output, 14);
  assert.deepEqual(price('gpt-5.5-codex'), price('gpt-5.5'));
  assert.deepEqual(price('gpt-5.4-codex-mini'), price('gpt-5.4'));
});

test('Claude pays more to write its cache, and an hour costs more than five minutes', () => {
  const opus = priceTable()('claude-opus-5-5')!;
  assert.deepEqual(opus, { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8 });
  const cost = costOf(
    { input: 1_000_000, output: 100_000, cacheRead: 2_000_000, cacheWrite: 1_000_000, cacheWrite1h: 500_000 },
    opus,
  );
  // 4 + 2 + 0.4 + 5 + 4
  assert.equal(cost.toFixed(6), '15.400000');
});

test('OpenAI caches without a write charge, and a model with no cached price bills cached input in full', () => {
  const price = priceTable();
  assert.deepEqual(price('gpt-5.2'), {
    input: 1.75,
    output: 14,
    cacheRead: 0.175,
    cacheWrite: 1.75,
    cacheWrite1h: 1.75,
  });
  assert.equal(price('gpt-5.5-pro')?.cacheRead, 30);
});

test('the person’s prices win, need input and output, and default the cache to the input price', () => {
  const price = priceTable({
    'claude-opus-4.8': { input: 1, output: 2 },
    'my-local-model': { input: 0, output: 0 },
    'half-set': { input: 3 },
    'bad-value': { input: -1, output: 2 },
    'gpt-5.2': { input: 1, output: 8, cacheRead: 0.1, cacheWrite: 1.5 },
  });
  assert.deepEqual(price('claude-opus-4-8'), { input: 1, output: 2, cacheRead: 1, cacheWrite: 1, cacheWrite1h: 1 });
  assert.equal(price('my-local-model')?.output, 0);
  assert.equal(price('half-set'), undefined);
  assert.equal(price('bad-value'), undefined);
  assert.deepEqual(price('gpt-5.2'), { input: 1, output: 8, cacheRead: 0.1, cacheWrite: 1.5, cacheWrite1h: 1.5 });
  assert.equal(price('claude-sonnet-5-5')?.input, 2);
});

test('a cost shows enough digits to compare and none that look precise', () => {
  assert.deepEqual([0, 0.00004, 0.0042, 0.0099, 0.31, 4.2, 9.996, 43.4, 999.4, 1234, 12_000].map(dollars), [
    '$0',
    '<$0.0001',
    '$0.0042',
    '$0.0099',
    '$0.31',
    '$4.20',
    '$10',
    '$43',
    '$999',
    '$1.2k',
    '$12k',
  ]);
});
