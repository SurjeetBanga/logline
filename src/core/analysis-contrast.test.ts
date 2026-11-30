import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeEvents } from './log-analysis';
import type { LogEvent } from './types';

const start = Date.parse('2026-10-04T12:00:00Z');
let nextId = 0;
function event(fields: Record<string, unknown>, extra: { level?: string; at?: number; message?: string } = {}) {
  return {
    id: ++nextId,
    level: extra.level ?? 'info',
    message: extra.message ?? `event ${nextId}`,
    raw: '',
    timestamp: '',
    timestampMs: start + (extra.at ?? nextId) * 1000,
    fields,
  } as LogEvent;
}

function events(count: number, make: (index: number) => LogEvent): LogEvent[] {
  return Array.from({ length: count }, (_, index) => make(index));
}

test('the errors are contrasted with the rest by the values far more common among them', () => {
  const errors = events(20, (index) =>
    event({ region: index < 18 ? 'eu-west' : 'us-east', tier: 'free' }, { level: 'error' }),
  );
  const rest = events(80, (index) => event({ region: index < 8 ? 'eu-west' : 'us-east', tier: 'free' }));
  const contrast = analyzeEvents([...errors, ...rest]).contrast!;
  assert.equal(contrast.focus, 'errors');
  assert.equal(contrast.focusCount, 20);
  // `tier` is on every log, so it sets nothing apart; `us-east` is commoner outside the errors.
  assert.deepEqual(contrast.items, [
    {
      field: 'region',
      label: 'region',
      value: 'eu-west',
      focusShare: 0.9,
      restShare: 0.1,
      lift: 9,
      query: 'region:"eu-west"',
    },
  ]);
});

test('a window is contrasted with the logs outside it, by level too', () => {
  const inside = events(10, (index) => event({ pod: 'web-2' }, { at: 100 + index, level: 'warn' }));
  const outside = events(40, (index) => event({ pod: index % 2 ? 'web-1' : 'web-3' }, { at: 200 + index }));
  const contrast = analyzeEvents([...inside, ...outside], {
    focus: { from: start + 100_000, to: start + 109_000 },
  }).contrast!;
  assert.equal(contrast.focus, 'window');
  assert.equal(contrast.focusCount, 10);
  assert.deepEqual(
    contrast.items.map((item) => [item.field, item.value, item.focusShare, item.restShare, item.lift, item.query]),
    [
      ['level', 'warn', 1, 0, 100, 'level:"warn"'],
      ['pod', 'web-2', 1, 0, 100, 'pod:"web-2"'],
    ],
  );
  // Without a window the errors are the focus, and there are none.
  assert.equal(analyzeEvents([...inside, ...outside]).contrast, undefined);
});

test('a value must be on 30% and 5 of the focus events, and twice as common there as elsewhere', () => {
  const errors = events(20, (index) =>
    event(
      {
        // 25%: too rare among the errors.
        rare: index < 5 ? 'yes' : 'no',
        // 100% of errors but 60% elsewhere: not twice as common.
        common: index < 20 ? 'yes' : 'no',
        // 35%, three times as common.
        zone: index < 7 ? 'b' : `z${index}`,
      },
      { level: 'error' },
    ),
  );
  const rest = events(100, (index) =>
    event({ rare: 'no', common: index < 60 ? 'yes' : 'no', zone: index < 10 ? 'b' : 'a' }),
  );
  const items = analyzeEvents([...errors, ...rest]).contrast!.items;
  assert.deepEqual(
    items.map((item) => `${item.field}=${item.value}`),
    ['zone=b'],
  );
  assert.deepEqual([items[0].focusShare, items[0].restShare, items[0].lift], [0.35, 0.1, 3.5]);
  // Four errors with a value never seen elsewhere are too few.
  const few = analyzeEvents([
    ...events(4, () => event({ host: 'db-9' }, { level: 'error' })),
    ...events(4, () => event({ host: 'db-1' }, { level: 'error' })),
    ...events(50, () => event({ host: 'db-1' })),
  ]);
  assert.equal(few.contrast, undefined);
});

test('ids, timestamps, and prose are not compared, nor fields on few of the focus events', () => {
  const errors = events(60, (index) =>
    event(
      {
        requestId: `req-${index}`,
        user: `user-${index}`,
        note: 'x'.repeat(90),
        sometimes: index < 6 ? 'set' : undefined,
      },
      { level: 'error' },
    ),
  );
  for (const error of errors) if (error.fields!.sometimes === undefined) delete error.fields!.sometimes;
  const rest = events(60, () => event({ requestId: 'req-x', user: 'someone', note: 'short' }));
  // `user` has 60 values among the errors, `note` is prose, `requestId` is an id, and `sometimes` is on 10%.
  assert.equal(analyzeEvents([...errors, ...rest]).contrast, undefined);
});

test('the values that differ most come first, at most eight, with operations and sources among them', () => {
  const errors = events(30, (index) => {
    const fields: Record<string, unknown> = { method: 'POST', path: '/checkout' };
    for (let field = 0; field < 10; field++) fields[`f${field}`] = index < 30 - field * 2 ? 'on' : 'off';
    const item = event(fields, { level: 'error', message: 'POST /checkout failed' });
    item.serverId = 'worker';
    item.server = 'Worker';
    return item;
  });
  const rest = events(90, (index) => {
    const fields: Record<string, unknown> = { method: 'GET', path: '/home' };
    for (let field = 0; field < 10; field++) fields[`f${field}`] = 'off';
    const item = event(fields, { message: 'GET /home' });
    item.serverId = index < 9 ? 'worker' : 'api';
    item.server = item.serverId === 'worker' ? 'Worker' : 'API';
    return item;
  });
  const contrast = analyzeEvents([...errors, ...rest]).contrast!;
  assert.equal(contrast.items.length, 8);
  const differences = contrast.items.map((item) => item.focusShare - item.restShare);
  assert.deepEqual(
    differences,
    [...differences].sort((a, b) => b - a),
  );
  const source = contrast.items.find((item) => item.field === 'serverId')!;
  assert.deepEqual(
    [source.label, source.value, source.valueLabel, source.restShare, source.query],
    ['Source', 'worker', 'Worker', 0.1, 'serverId:"worker"'],
  );
  const operation = contrast.items.find((item) => item.field === 'operation')!;
  assert.deepEqual([operation.value, operation.query, operation.restShare], ['POST /checkout', 'path:/checkout', 0]);
  // `f4` to `f9` are on fewer of the errors than the eight listed.
  assert.ok(!contrast.items.some((item) => ['f4', 'f9'].includes(item.field)));
});

test('nothing is contrasted when every event is in the focus', () => {
  const errors = events(10, () => event({ region: 'eu' }, { level: 'error' }));
  assert.equal(analyzeEvents(errors).contrast, undefined);
});

test('among many other logs, a field is measured on a sample of them that a cycle in the logs does not skew', () => {
  // Four facets take Top values' places, so `build` is measured on a sample. It is on every tenth other log.
  const facets = (index: number) => ({
    service: `s${index % 2}`,
    path: `/p${index % 2}`,
    method: index % 2 ? 'GET' : 'POST',
    host: `h${index % 3}`,
  });
  const rest = events(9000, (index) => event({ ...facets(index), build: index % 10 ? `b${index % 60}` : 'b7' }));
  const errors = events(30, (index) =>
    event({ ...facets(index), build: index < 24 ? 'b7' : `b${index}` }, { level: 'error' }),
  );
  // The errors sit among the other logs, and the sample steps over them.
  const mixed = [...rest.slice(0, 4000), ...errors, ...rest.slice(4000)];
  const item = analyzeEvents(mixed).contrast!.items.find((entry) => entry.field === 'build')!;
  assert.equal(item.focusShare, 0.8);
  // One in ten, and one in sixty of the rest: 0.117.
  assert.ok(Math.abs(item.restShare - 0.117) < 0.025, `measured ${item.restShare}`);
});

test('a nested field is compared once, under its bare name', () => {
  const errors = events(10, () => event({ 'cloud.region': 'eu', region: 'eu' }, { level: 'error' }));
  const rest = events(40, () => event({ 'cloud.region': 'us', region: 'us' }));
  assert.deepEqual(
    analyzeEvents([...errors, ...rest]).contrast!.items.map((item) => item.field),
    ['region'],
  );
});
