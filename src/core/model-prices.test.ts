import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PRICES_AS_OF,
  addTokens,
  costOf,
  costParts,
  dollars,
  modelKey,
  modelTotal,
  priceTable,
  pricesNote,
  pricing,
  providerOf,
  readCostSettings,
  tokensCost,
  type PricedTokens,
} from './model-prices';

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
  assert.deepEqual(price('gpt-5.4-codex-max'), price('gpt-5.4'));
  assert.deepEqual(price('gpt-5.4-codex-mini'), price('gpt-5.4-mini'), 'a mini one costs what the base’s mini does');
  assert.equal(price('gpt-5.2-codex-mini'), undefined, 'never the full model’s price');
  // Bedrock's global and government profiles, under the bundled price and the person's own.
  assert.deepEqual(price('global.anthropic.claude-opus-4-8-v1:0'), price('claude-opus-4-8'));
  assert.deepEqual(price('us-gov.anthropic.claude-sonnet-4-5-20250929-v1:0'), price('claude-sonnet-4-5'));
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

test('the newest Claude models have a price', () => {
  const price = priceTable();
  assert.deepEqual(price('claude-opus-5-6[1m]'), {
    input: 4,
    output: 20,
    cacheRead: 0.2,
    cacheWrite: 5,
    cacheWrite1h: 8,
  });
  assert.deepEqual(price('us.anthropic.claude-sonnet-5-6'), {
    input: 2,
    output: 10,
    cacheRead: 0.1,
    cacheWrite: 2.5,
    cacheWrite1h: 4,
  });
});

test('OpenAI charges for cache writes from GPT-5.6 on', () => {
  const price = priceTable();
  assert.deepEqual(price('gpt-6.3-astra'), {
    input: 8,
    output: 40,
    cacheRead: 0.4,
    cacheWrite: 10,
    cacheWrite1h: 20,
  });
  assert.equal(price('gpt-5.6-sol')?.cacheWrite, 6.25);
  assert.equal(price('gpt-6-luna')?.cacheWrite, 0.125);
  assert.equal(price('gpt-5.5')?.cacheWrite, 5, 'a write costs no more than other input before then');
});

test('OpenAI caches earlier models without a write charge, and a model with no cached price bills cached input in full', () => {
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

test('a discount comes off the published prices, by provider or for all, but not off prices the person set', () => {
  const all = priceTable({}, 25)('claude-opus-5-5')!;
  assert.deepEqual(all, { input: 3, output: 15, cacheRead: 0.15000000000000002, cacheWrite: 3.75, cacheWrite1h: 6 });
  const price = priceTable({ 'gpt-5.2': { input: 1, output: 2 } }, { anthropic: 50, '*': 10 });
  assert.equal(price('claude-sonnet-5-5')?.output, 5);
  assert.equal(price('gpt-5.5')?.output, 27, 'the rest take the * discount');
  assert.equal(price('gpt-5.2')?.output, 2, 'a price the person set is used as it is');
  assert.equal(priceTable({}, { anthropic: 50 })('gpt-5.5')?.output, 30, 'without *, other providers pay in full');
  assert.equal(priceTable({}, 150)('claude-opus-5-5')?.output, 0, 'a discount is at most everything');
  assert.deepEqual(['claude-x', 'gpt-5', 'o3', 'chatgpt-4o-latest', 'gemini-3'].map(providerOf), [
    'anthropic',
    'openai',
    'openai',
    'openai',
    undefined,
  ]);
});

test('cost settings keep what is valid, and say where prices came from', () => {
  assert.deepEqual(readCostSettings(true, {}, 0), {});
  assert.deepEqual(readCostSettings(false, null, -5), { showCost: false });
  assert.deepEqual(
    readCostSettings(
      undefined,
      { good: { input: 1, output: 2 }, bad: { input: 1 }, worse: 'x' },
      { anthropic: 120, openai: 'x', x: 0 },
    ),
    { prices: { good: { input: 1, output: 2 } }, discount: { anthropic: 100 } },
  );
  assert.deepEqual(readCostSettings(undefined, [], 15), { discount: 15 });
  const shown = pricing();
  assert.deepEqual([shown.show, shown.custom], [true, false]);
  assert.equal(pricesNote(shown), `At API prices of ${PRICES_AS_OF}`);
  assert.deepEqual([pricing({ discount: 5 }).custom, pricing({ showCost: false }).show], [true, false]);
  assert.match(
    pricesNote(pricing({ prices: { a: { input: 1, output: 1 } } })),
    /^At your prices and discounts, and API prices of/,
  );
});

test('a cost is given by kind of token, and tokens of an unpriced model are counted apart', () => {
  const opus = priceTable()('claude-opus-5-5')!;
  assert.deepEqual(costParts({ input: 1e6, output: 1e6, cacheRead: 1e6, cacheWrite: 1e6, cacheWrite1h: 1e6 }, opus), {
    input: 4,
    output: 20,
    cacheRead: 0.2,
    cacheWrite: 13,
  });
  const total = tokensCost(
    { 'claude-opus-5-5': { input: 1e6, output: 0 }, mystery: { input: 5, output: 5, cacheRead: 5 } },
    priceTable(),
  );
  assert.deepEqual(total, { cost: 4, unpriced: 15, input: 4, output: 0, cacheRead: 0, cacheWrite: 0 });
  const models = {};
  addTokens(models, 'm', { input: 1, output: 2 });
  addTokens(models, 'm', { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cacheWrite1h: 5 });
  assert.deepEqual(models, { m: { input: 2, output: 4, cacheRead: 3, cacheWrite: 4, cacheWrite1h: 5 } });
});

test('a model named __proto__ is an entry of its own, and nothing reaches Object.prototype', () => {
  const models: Record<string, Required<PricedTokens>> = {};
  addTokens(models, '__proto__', { input: 3, output: 1 });
  addTokens(models, '__proto__', { input: 2, output: 0 });
  assert.deepEqual(Object.keys(models), ['__proto__']);
  assert.equal(modelTotal(models, '__proto__').input, 5);
  assert.equal(Object.getPrototypeOf(models), Object.prototype);
  assert.equal(({} as { input?: number }).input, undefined);
});
