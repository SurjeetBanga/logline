import assert from 'node:assert/strict';
import test from 'node:test';
import { LineReader } from '../capture/line-reader';
import { formatDetails } from './format-details';
import { parseLogLine } from './log-event';
import { LogStore } from './log-store';
import type { LogEvent } from './types';

test('detail formatting preserves whitespace inside strings and large numeric IDs', () => {
  const raw = '{"message":"a  b", "id":9007199254740993,"empty":{},"list":[1,true]}';
  assert.match(formatDetails(raw), /"id": 9007199254740993/);
  assert.equal(JSON.parse(formatDetails(raw)).message, 'a  b');
  assert.equal(formatDetails('{"a":[1,2]}'), JSON.stringify({ a: [1, 2] }, null, 2));
});

test('deep detail expansion has a bounded output size', () => {
  const raw = '['.repeat(10000) + '1' + ']'.repeat(100000);
  assert.ok(formatDetails(raw, 8).length < 263000);
});

test('a million incoming events retain only the newest 100,000', () => {
  const store = new LogStore();
  for (let id = 1; id <= 1000000; id++) {
    store.add({ id, raw: `event ${id}`, message: `event ${id}`, level: 'info' });
  }
  assert.equal(store.size, 100000);
  assert.equal(store.total, 1000000);
  assert.equal(store.discarded, 900000);
  assert.ok(store.bytes <= store.maxBytes);
  assert.equal(store.find(900000), undefined);
  assert.equal(store.find(900001)!.id, 900001);
  assert.equal(store.page().events.length, 1000);
  assert.equal(store.page().events.at(-1)!.id, 1000000);
});

test('byte budget evicts before the row budget and releases references', () => {
  const store = new LogStore(5000, 4096);
  for (let id = 1; id <= 1000; id++) store.add({ id, raw: 'x'.repeat(1000), level: 'info' });
  assert.equal(store.size, 1);
  assert.ok(store.bytes <= 4096);
  assert.equal(store.slots.filter(Boolean).length, 1);
  store.clear();
  assert.equal(store.bytes, 0);
  assert.equal(store.total, 0);
  assert.equal(store.slots.filter(Boolean).length, 0);
});

test('oversized records cannot exceed the storage budget', () => {
  const store = new LogStore(10, 1024);
  // id/level are irrelevant here — the record is rejected for its size before
  // either is ever read.
  store.add({ raw: 'x'.repeat(2000) } as LogEvent);
  assert.equal(store.discarded, 1);
  assert.equal(store.bytes, 0);
});

test('retention accounts for flattened field storage even without raw text', () => {
  const store = new LogStore(100, 4096);
  for (let id = 1; id <= 5; id++) store.add({ id, level: 'info', fields: { payload: 'x'.repeat(1000) } });
  assert.equal(store.size, 1);
  assert.equal(String(store.find(5)?.fields?.payload).length, 1000);
  assert.ok(store.bytes >= 2000 && store.bytes <= 4096);
  store.add({ id: 6, level: 'info', fields: { payload: 'x'.repeat(4096) } });
  assert.equal(store.find(6), undefined);
  assert.equal(store.size, 1);
});

test('case-insensitive server selection exposes fields from every matching identity', () => {
  const store = new LogStore();
  store.add({ id: 1, level: 'info', serverId: 'API', fields: { first: 1, common: true } });
  store.add({ id: 2, level: 'info', serverId: 'api', fields: { second: 2, common: true } });
  store.add({ id: 3, level: 'info', serverId: 'worker', fields: { unrelated: true } });
  assert.equal(store.page({ serverId: 'Api' }).matched, 2);
  assert.deepEqual(store.columnFields('Api'), ['common', 'first', 'second']);
  assert.ok(store.fieldSuggestions('sec', 'Api').fields.includes('second'));
  assert.ok(!store.columnFields('Api').includes('unrelated'));
});

test('server and session counts stay correct across wrapping, resize, mixed case ids, and clear', () => {
  const store = new LogStore(5);
  store.add({ id: 1, serverId: 'API', sessionId: 'one', level: 'info' });
  store.add({ id: 2, serverId: 'api', sessionId: 'one', level: 'info' });
  store.add({ id: 3, serverId: 'api', sessionId: 'two', level: 'info' });
  store.add({ id: 4, serverId: 'worker', sessionId: 'w', level: 'info' });
  store.add({ id: 5, serverId: 'api', sessionId: 'two', level: 'info' });
  assert.equal(store.sessionEventCount('API', 'one'), 1);
  store.add({ id: 6, serverId: 'worker', sessionId: 'w2', level: 'info' });
  assert.equal(store.sessionEventCount('api', 'one'), 1);
  assert.equal(store.sessionEventCount('api', 'two'), 2);
  assert.deepEqual(store.sessionIds('api').sort(), ['one', 'two']);
  assert.deepEqual(
    store.all({ serverId: 'Api' }).map((event) => event.id),
    [2, 3, 5],
  );
  assert.deepEqual(
    store.exportEvents({ serverId: 'Api', sessionIds: ['two'] }).map((event) => event.id),
    [3, 5],
  );
  store.resize(2, store.maxBytes);
  assert.equal(store.sessionEventCount('api', 'two'), 1);
  assert.equal(store.sessionEventCount('worker', 'w2'), 1);
  store.clear();
  assert.equal(store.sessionEventCount('api', 'two'), 0);
  assert.deepEqual(store.sessionIds(), []);
});

test('server indexes release evicted records under the memory budget', () => {
  const store = new LogStore(5000, 8192);
  for (let id = 1; id <= 3000; id++) {
    const serverId = id < 10 ? `finished-${id}` : 'api';
    store.add({ id, raw: 'x'.repeat(1000), level: 'info', serverId, fields: { serverId } });
  }
  const referenced = [...store.serverIndex.values()].flatMap((index) =>
    index.items.filter((slot) => slot !== undefined),
  );
  assert.equal(referenced.length, store.size);
  assert.ok(referenced.every((slot) => store.find(slot.event.id) === slot.event));
  assert.deepEqual([...store.serverIndex.keys()], ['api'], 'empty server indexes are removed');
});

test('search, level filtering, history pages and frozen boundaries', () => {
  const store = new LogStore();
  for (let id = 1; id <= 350; id++) {
    store.add({ id, raw: `request ${id}`, level: id % 2 ? 'error' : 'info' });
  }
  assert.equal(store.page({ levels: ['error'] }).matched, 175);
  assert.equal(store.page({ query: 'REQUEST 350' }).events[0].id, 350);
  assert.equal(store.page({ page: 1 }).events.at(-1)!.id, 350);
  assert.equal(store.page({ before: 100 }).events.at(-1)!.id, 100);
});

test('reversePage reads as many as a caller asks for, up to five thousand', () => {
  const store = new LogStore(10000, 64 * 1024 * 1024);
  for (let id = 1; id <= 6000; id++) store.add({ id, level: 'info', message: `event ${id}` });
  assert.equal(store.reversePage({}, 2000).events.length, 2000);
  const most = store.reversePage({}, 9000);
  assert.equal(most.events.length, 5000);
  assert.equal(most.events.at(-1)!.id, 1001);
  assert.equal(most.hasMore, true);
});

test('reversePage returns newest matches without materializing the full result set', () => {
  const store = new LogStore(1000, 10 * 1024 * 1024);
  for (let id = 1; id <= 500; id++)
    store.add({ id, serverId: id % 2 ? 'api' : 'web', level: id % 3 ? 'info' : 'error', message: `event ${id}` });
  const page = store.reversePage({ serverId: 'api', levels: ['error'] }, 3);
  assert.deepEqual(
    page.events.map((event) => event.id),
    [495, 489, 483],
  );
  assert.equal(page.matched, 83);
  assert.equal(page.hasMore, true);
});

test('line reader handles split UTF-8, CRLF and a final unterminated line', () => {
  const output: { line: string; truncated: boolean }[] = [];
  const reader = new LineReader((line, truncated) => output.push({ line, truncated }));
  const input = Buffer.from('hi 😀\r\nlast');
  for (const byte of input) reader.write(Buffer.from([byte]));
  reader.end();
  assert.deepEqual(output, [
    { line: 'hi 😀', truncated: false },
    { line: 'last', truncated: false },
  ]);
});

test('newline-free output is bounded and parsing recovers after a truncated line', () => {
  const output: { line: string; truncated: boolean }[] = [];
  const reader = new LineReader((line, truncated) => output.push({ line, truncated }), 16);
  for (let i = 0; i < 10000; i++) reader.write(Buffer.from('x'.repeat(1024)));
  assert.equal(reader.pending.length, 16);
  reader.write(Buffer.from('\n{"ok":true}\n'));
  reader.end();
  assert.deepEqual(output, [
    { line: 'x'.repeat(16), truncated: true },
    { line: '{"ok":true}', truncated: false },
  ]);
});

test('a line whose callback throws is not glued onto the next line', () => {
  const output: string[] = [];
  const reader = new LineReader((line) => {
    if (line === 'poison') throw new Error('rejected');
    output.push(line);
  });
  assert.throws(() => reader.write(Buffer.from('poison\n')), /rejected/);
  reader.write(Buffer.from('after\n'));
  assert.deepEqual(output, ['after']);
});

test('messages preserve repeated spaces and Pino numeric levels', () => {
  const event = parseLogLine('{"level":50,"msg":"a  b    c"}', 'stdout', 1, new Date());
  assert.equal(event.message, 'a  b    c');
  assert.equal(event.level, 'error');
});

test('columns prefers known fields in a fixed order and caps at six', () => {
  const store = new LogStore();
  store.add({ id: 1, raw: '{}', level: 'info', fields: { host: 'h', service: 'api', junk: 'x' } });
  store.add({
    id: 2,
    raw: '{}',
    level: 'info',
    fields: { status: 200, method: 'GET', path: '/', durationMs: 5, environment: 'prod', traceId: 't' },
  });
  assert.deepEqual(store.columns(), ['service', 'traceId', 'method', 'path', 'status', 'durationMs']);
});

test('columns show a nested field once, by its bare alias or its dotted name', () => {
  const store = new LogStore();
  store.add(parseLogLine('{"message":"m","http":{"status_code":504},"region":"eu"}', 'stdout', 1, new Date()));
  const columns = store.columns();
  assert.equal(columns.filter((column) => column.endsWith('status_code')).length, 1, columns.join());
  assert.ok(columns.includes('region'));
});

test('the large-store fast path agrees with the general search path', () => {
  const store = new LogStore();
  for (let id = 1; id <= 20000; id++) {
    store.add({ id, raw: `event ${id}`, message: `event ${id}`, level: id % 5 === 0 ? 'error' : 'info' });
  }
  const fast = store.page();
  const general = store.page({ before: store.total, levels: ['info', 'error'] });
  assert.deepEqual(fast.events, general.events.slice(0, 1000));
  assert.equal(fast.matched, general.matched);
  assert.equal(fast.matched, store.size);
});

test('the per-server fast path agrees with the general search path', () => {
  const store = new LogStore();
  for (let id = 1; id <= 20000; id++) {
    const serverId = id % 3 === 0 ? 'api' : 'web';
    store.add({ id, raw: `event ${id}`, message: `event ${id}`, level: 'info', serverId, fields: { serverId } });
  }
  const fast = store.page({ query: 'serverId:api' });
  const general = store.page({ query: 'serverId:api', before: store.total, levels: ['info'] });
  assert.deepEqual(fast.events, general.events.slice(0, 1000));
  assert.equal(fast.matched, general.matched);
  assert.equal(fast.matched, Math.floor(20000 / 3));
});

test('server searches preserve substring, case and regex matching across live and history views', () => {
  const store = new LogStore();
  const servers = ['api', 'api-worker', 'API', 'web', '/api/'];
  for (let id = 1; id <= 20000; id++) {
    const serverId = servers[id % servers.length];
    store.add({ id, level: 'info', serverId, fields: { serverId } });
  }
  for (const query of [
    'serverId:api',
    'serverId:API',
    'serverId:worker',
    'serverId:/api/',
    'serverId:/api/g',
    '-serverId:api',
  ]) {
    const live = store.page({ query });
    const history = store.page({ query, before: store.total });
    assert.deepEqual(live, history, query);
  }
  assert.equal(store.page({ query: 'serverId:api' }).matched, 16000);
  assert.equal(store.page({ query: 'serverId:worker' }).matched, 4000);
});

test('the per-server fast path stays correct after evictions and a resize', () => {
  const store = new LogStore(30000, 1024 * 1024 * 1024);
  for (let id = 1; id <= 40000; id++) {
    const serverId = id % 2 ? 'a' : 'b';
    store.add({ id, raw: `event ${id}`, message: `event ${id}`, level: 'info', serverId, fields: { serverId } });
  }
  let fast = store.page({ query: 'serverId:b' });
  let general = store.page({ query: 'serverId:b', before: store.total });
  assert.deepEqual(fast.events, general.events.slice(0, 1000));
  assert.equal(fast.matched, general.matched);
  store.resize(12000, 1024 * 1024 * 1024);
  fast = store.page({ query: 'serverId:b' });
  general = store.page({ query: 'serverId:b', before: store.total });
  assert.deepEqual(fast.events, general.events.slice(0, 1000));
  assert.equal(fast.matched, general.matched);
});

test('a level filter on a large store reports the filtered match count, not the total', () => {
  const store = new LogStore();
  for (let id = 1; id <= 20000; id++) {
    store.add({ id, raw: `event ${id}`, message: `event ${id}`, level: id % 5 === 0 ? 'error' : 'info' });
  }
  const result = store.page({ levels: ['error'] });
  assert.equal(result.matched, 4000);
  assert.equal(result.pages, 4);
});

test('levels filters to exactly the checked set, in any combination', () => {
  const store = new LogStore();
  const levels = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];
  for (let id = 1; id <= 60; id++)
    store.add({ id, raw: `e${id}`, message: `e${id}`, level: levels[id % levels.length] });
  const warnOnly = store.page({ levels: ['warn'] });
  const warnAndFatal = store.page({ levels: ['warn', 'fatal'] });
  const none = store.page({ levels: [] });
  const all = store.page({});
  assert.equal(warnOnly.matched, 10);
  assert.equal(warnAndFatal.matched, 20, 'a combination that skips levels in between');
  assert.equal(none.matched, 0, 'an empty selection matches nothing, unlike omitting levels entirely');
  assert.equal(all.matched, 60, 'omitting levels applies no filter');
  assert.ok(warnOnly.events.every((event) => event.level === 'warn'));
});

test('all returns filtered retained events chronologically for exports', () => {
  const store = new LogStore();
  store.add({ id: 1, level: 'info', message: 'one', serverId: 'api', server: 'API' });
  store.add({ id: 2, level: 'error', message: 'two', serverId: 'web', server: 'Web' });
  store.add({ id: 3, level: 'error', message: 'three', serverId: 'api', server: 'API' });
  const events = store.all({ query: 'serverId:api', levels: ['error'] });
  assert.deepEqual(
    events.map((event) => event.id),
    [3],
  );
  assert.deepEqual(
    store.all({ serverId: 'api' }).map((event) => event.id),
    [1, 3],
  );
  assert.deepEqual(store.serverIds(), ['api', 'web']);
  assert.equal(store.serverLabel('api'), 'API');
});

test('analysis helpers provide arbitrary sorting, groups and charts', () => {
  const store = new LogStore();
  const add = (
    id: number,
    level: string,
    message: string,
    fields: Record<string, string | number | boolean>,
    timestampMs: number,
  ) =>
    store.add({
      id,
      level,
      message,
      timestampMs,
      timestamp: new Date(timestampMs).toISOString(),
      fields,
      sessionId: id < 3 ? 'one' : 'two',
    });
  add(1, 'error', 'timeout for user 123', { service: 'api', statusCode: 500, durationMs: 80 }, 1000);
  add(2, 'error', 'timeout for user 456', { service: 'api', statusCode: 500, durationMs: 100 }, 1100);
  add(3, 'info', 'ok', { service: 'web', statusCode: 200, durationMs: 20 }, 1200);
  assert.deepEqual(
    store.page({ sort: 'durationMs', sortDirection: 'desc' }).events.map((event) => event.id),
    [2, 1, 3],
  );
  assert.equal(store.fieldSuggestions('ser').fields.includes('service'), true);
  const analysis = store.analysis();
  assert.equal(analysis.errorGroups[0].count, 2);
  assert.equal(analysis.statusCodes.find((value) => value.code === '500')?.count, 2);
  assert.equal(analysis.patterns.find((pattern) => pattern.message === 'timeout for user 123')?.count, 2);
  assert.equal(store.all({ from: 1100, to: 1200 }).length, 2);
});

test('page and all restrict results to one capture session', () => {
  const store = new LogStore();
  store.add({ id: 1, level: 'info', message: 'a', sessionId: 'run1' });
  store.add({ id: 2, level: 'info', message: 'b', sessionId: 'run2' });
  store.add({ id: 3, level: 'info', message: 'c', sessionId: 'run1' });
  assert.deepEqual(
    store.page({ sessionId: 'run1' }).events.map((event) => event.id),
    [1, 3],
  );
  assert.deepEqual(
    store.all({ sessionId: 'run1' }).map((event) => event.id),
    [1, 3],
  );
  assert.equal(store.page({ sessionId: 'nope' }).matched, 0);
});

/** The 20 most frequent values of `field` among retained events that start with `prefix`, ties first seen first. */
function bruteSuggestions(store: LogStore, field: string, prefix: string, serverId?: string) {
  const counts = new Map<string, number>();
  for (const event of store.all())
    if (serverId === undefined || event.serverId?.toLowerCase() === serverId.toLowerCase()) {
      const value = event.fields?.[field];
      if (value !== undefined) counts.set(String(value), (counts.get(String(value)) ?? 0) + 1);
    }
  return [...counts]
    .filter(([value]) => value.toLowerCase().startsWith(prefix))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([value, count]) => ({ value, count }));
}

test('value suggestions are the 20 most frequent matches, equal counts in the order first seen', () => {
  const store = new LogStore(10000, 100 * 1024 * 1024);
  // Values seen in a scattered order with counts that tie, so order and ties both matter.
  for (let i = 0; i < 3000; i++) {
    const name = `${['alpha', 'Beta', 'gamma'][i % 3]}-${(i * 7919) % 97}`;
    store.add({ id: i + 1, level: 'info', message: 'x', fields: { service: name } });
  }
  // Each prefix twice: once just after the counts were taken, once ranked with nothing new.
  for (const prefix of ['', 'b', 'beta-1', 'gamma-9', 'nothing', 'nothing', 'b', ''])
    assert.deepEqual(
      store.fieldSuggestions(`service:${prefix}`).values,
      bruteSuggestions(store, 'service', prefix),
      prefix,
    );
});

test('value suggestions follow logs as they stream in and are evicted', () => {
  const store = new LogStore(500, 100 * 1024 * 1024);
  // Counts that never tie: value v appears with weight v, so the expected order is unambiguous.
  const valueOf = (i: number) => `req-${Math.floor(Math.sqrt(i * 2.3)) % 60}`;
  let id = 0;
  const add = () => store.add({ id: ++id, level: 'info', message: 'x', fields: { requestId: valueOf(id) } });
  for (let i = 0; i < 400; i++) add();
  const same = (prefix: string) => {
    const got = store.fieldSuggestions(`requestId:${prefix}`).values;
    const want = bruteSuggestions(store, 'requestId', prefix);
    assert.deepEqual(
      new Map(got.map((item) => [item.value, item.count])),
      new Map(want.map((item) => [item.value, item.count])),
    );
    assert.deepEqual(
      got.map((item) => item.count),
      want.map((item) => item.count),
      'most frequent first',
    );
  };
  for (let round = 0; round < 40; round++) {
    for (let i = 0; i < 37; i++) add(); // past the ring's 500, so values are evicted too
    for (const prefix of ['r', 'req-1', 'req-4']) same(prefix);
  }
  // A ring's worth of logs with no one asking drops the counts; they are taken again when asked.
  for (let i = 0; i < 1200; i++) add();
  same('req-');
  // Removing a source or clearing takes its values with it.
  store.removeSessions(new Set(['none']));
  store.clear();
  assert.deepEqual(store.fieldSuggestions('requestId:').values, []);
});

test('value suggestions of one source match its id without case, and leave other sources out', () => {
  const store = new LogStore(1000, 100 * 1024 * 1024);
  let id = 0;
  for (let i = 0; i < 300; i++)
    for (const serverId of ['Api', 'api', 'worker'])
      store.add({
        id: ++id,
        serverId,
        level: 'info',
        message: 'x',
        fields: { route: `${serverId}-${i % (7 + serverId.length)}` },
      });
  assert.deepEqual(store.fieldSuggestions('route:', 'API').values, bruteSuggestions(store, 'route', '', 'API'));
  assert.ok(store.fieldSuggestions('route:', 'API').values.every((item) => !item.value.startsWith('worker')));
  store.removeSource('worker');
  store.add({ id: ++id, serverId: 'api', level: 'info', message: 'x', fields: { route: 'api-new' } });
  assert.deepEqual(store.fieldSuggestions('route:api-n', 'api').values, [{ value: 'api-new', count: 1 }]);
  assert.deepEqual(store.fieldSuggestions('route:worker').values, [], 'a removed source leaves no values');
});

test('fieldSuggestions autocompletes a value for the field typed before the colon', () => {
  const store = new LogStore();
  store.add({ id: 1, level: 'info', message: 'x', fields: { service: 'api' } });
  store.add({ id: 2, level: 'info', message: 'x', fields: { service: 'api' } });
  store.add({ id: 3, level: 'info', message: 'x', fields: { service: 'worker' } });
  const suggestions = store.fieldSuggestions('service:ap');
  assert.deepEqual(suggestions.values, [{ value: 'api', count: 2 }]);
  assert.equal(store.fieldSuggestions('service:worker').values[0]?.count, 1);
  assert.equal(store.fieldSuggestions('nomatch:xyz').values.length, 0);
});

test('fieldNames lists builtin fields plus every observed payload field, sorted', () => {
  const store = new LogStore();
  store.add({ id: 1, level: 'info', message: 'x', fields: { zebra: 1, apple: 2 } });
  const names = store.fieldNames();
  assert.ok(names.includes('traceId'), 'builtin fields are always offered');
  assert.ok(names.includes('zebra') && names.includes('apple'), 'observed payload fields are included');
  assert.deepEqual(
    [...names].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    names,
    'the list is sorted',
  );
});

test('log patterns cluster every retained event, any level, by normalized message template', () => {
  const store = new LogStore();
  const add = (id: number, level: string, message: string, timestampMs: number) =>
    store.add({ id, level, message, timestampMs, timestamp: new Date(timestampMs).toISOString() });
  add(1, 'info', 'user 1 logged in', 0);
  add(2, 'info', 'user 2 logged in', 500);
  add(3, 'info', 'user 3 logged in', 900);
  add(4, 'warn', 'cache miss for key abc', 950);
  const patterns = store.patterns();
  assert.equal(patterns[0].message, 'user 1 logged in');
  assert.equal(patterns[0].count, 3);
  assert.equal(patterns[0].level, 'info');
  assert.equal(
    patterns[0].trend.reduce((sum, value) => sum + value, 0),
    3,
  );
  const cacheMiss = patterns.find((pattern) => pattern.message === 'cache miss for key abc');
  assert.equal(cacheMiss?.count, 1);
  assert.equal(cacheMiss?.level, 'warn');
});

test('log patterns are capped at the top 20 by volume', () => {
  const store = new LogStore();
  const base = [
    'alpha',
    'bravo',
    'charlie',
    'delta',
    'echo',
    'foxtrot',
    'golf',
    'hotel',
    'india',
    'juliet',
    'kilo',
    'lima',
    'mike',
    'november',
    'oscar',
  ];
  const words = [...base, ...base.slice(0, 10).map((word) => `${word}-again`)];
  let id = 0;
  for (let template = 0; template < words.length; template++) {
    for (let occurrence = 0; occurrence <= template; occurrence++) {
      store.add({
        id: ++id,
        level: 'info',
        message: `${words[template]} pattern occurred`,
        timestampMs: id,
        timestamp: new Date(id).toISOString(),
      });
    }
  }
  const patterns = store.patterns();
  assert.equal(patterns.length, 20);
  assert.equal(patterns[0].message, 'juliet-again pattern occurred');
});

test('analysis flags rate buckets that spike against the series baseline, not raw counts alone', () => {
  const store = new LogStore();
  for (let i = 0; i < 20; i++)
    store.add({
      id: i + 1,
      level: 'info',
      message: 'heartbeat',
      timestampMs: i * 100,
      timestamp: new Date(i * 100).toISOString(),
    });
  const burstStart = 2900;
  for (let i = 0; i < 30; i++)
    store.add({
      id: 1000 + i,
      level: 'info',
      message: 'burst',
      timestampMs: burstStart + i,
      timestamp: new Date(burstStart + i).toISOString(),
    });
  const analysis = store.analysis();
  const peak = Math.max(...analysis.rate.map((bucket) => bucket.count));
  const spike = analysis.rate.find((bucket) => bucket.count === peak);
  assert.equal(spike?.anomalous, true);
  const quiet = analysis.rate.filter((bucket) => bucket.count > 0 && bucket.count < peak);
  assert.ok(quiet.length > 0);
  assert.ok(quiet.every((bucket) => bucket.anomalous === false));
});

test('error groups fingerprint by exception type and originating stack frame, not raw message text', () => {
  const store = new LogStore();
  const raw = (payload: unknown) => JSON.stringify(payload);
  store.add({
    id: 1,
    level: 'error',
    isJson: true,
    message: 'Failed to charge card ending 4242',
    raw: raw({
      message: 'Failed to charge card ending 4242',
      err: {
        type: 'PaymentError',
        message: 'card declined',
        stack: 'PaymentError: card declined\n    at charge (/work/billing.ts:55:3)',
      },
    }),
  });
  store.add({
    id: 2,
    level: 'error',
    isJson: true,
    message: 'Failed to charge card ending 9999 for premium plan',
    raw: raw({
      message: 'Failed to charge card ending 9999 for premium plan',
      err: {
        type: 'PaymentError',
        message: 'insufficient funds',
        stack: 'PaymentError: insufficient funds\n    at charge (/work/billing.ts:55:3)',
      },
    }),
  });
  store.add({
    id: 3,
    level: 'error',
    isJson: true,
    message: 'Failed to charge card ending 1111',
    raw: raw({
      message: 'Failed to charge card ending 1111',
      err: {
        type: 'PaymentError',
        message: 'card declined',
        stack: 'PaymentError: card declined\n    at charge (/work/refund.ts:80:5)',
      },
    }),
  });
  const groups = store.errorGroups();
  assert.equal(groups.length, 2);
  const billing = groups.find((group) => group.location === '/work/billing.ts:55');
  assert.equal(billing?.count, 2, 'differently-worded messages from the same call site should still merge');
  const refund = groups.find((group) => group.location === '/work/refund.ts:80');
  assert.equal(refund?.count, 1, 'the same exception type/message from a different call site should not merge');
});

test('formatDetails marks output truncated at the byte limit', () => {
  const raw = '[' + Array.from({ length: 5000 }, (_, i) => `${i}`).join(',') + ']';
  const output = formatDetails(raw, 2, 100);
  assert.ok(output.endsWith('[Formatted preview truncated]'));
  assert.ok(output.length < 200);
});

test('formatDetails clamps indentation width to 1-8 spaces', () => {
  assert.equal(formatDetails('{"a":1}', 1), '{\n "a": 1\n}');
  assert.equal(formatDetails('{"a":1}', 20), '{\n        "a": 1\n}');
});

test('formatDetails passes through a top-level scalar unchanged', () => {
  assert.equal(formatDetails('"just a string"'), '"just a string"');
  assert.equal(formatDetails('42'), '42');
});

const event = (id: number, level: string, message: string) =>
  parseLogLine(JSON.stringify({ level, message }), 'stdout', id, new Date());

test('find locates events by id across the whole retained ring', () => {
  const store = new LogStore(50, 1024 * 1024);
  for (let i = 1; i <= 120; i++) store.add(event(i, 'info', `line ${i}`));
  assert.equal(store.find(71)!.message, 'line 71');
  assert.equal(store.find(120)!.message, 'line 120');
  assert.equal(store.find(1), undefined, 'evicted ids are not found');
  assert.equal(store.find(999), undefined, 'unseen ids are not found');
});

test('resize applies new retention limits to already retained events', () => {
  const store = new LogStore(100, 1024 * 1024);
  for (let i = 1; i <= 100; i++) store.add(event(i, 'info', `line ${i}`));
  const before = store.total;
  store.resize(10, 1024 * 1024);
  assert.equal(store.size, 10);
  assert.equal(store.total, before, 'the received counter survives a resize');
  assert.equal(store.find(100)!.message, 'line 100', 'the newest events are the ones kept');
  assert.equal(store.find(90), undefined);
  assert.ok(store.bytes <= store.maxBytes);
  store.add(event(101, 'info', 'line 101'));
  assert.equal(store.size, 10, 'the new row budget still holds after a resize');
  assert.equal(store.find(101)!.message, 'line 101');
});

test('a resize that raises the limits keeps every retained event', () => {
  const store = new LogStore(10, 1024 * 1024);
  for (let i = 1; i <= 10; i++) store.add(event(i, 'info', `line ${i}`));
  store.resize(1000, 4 * 1024 * 1024);
  assert.equal(store.size, 10);
  assert.equal(store.find(1)!.message, 'line 1');
  assert.equal(store.find(10)!.message, 'line 10');
});

test('a repeated query keeps counting correctly as events arrive and are evicted', () => {
  // The incremental match cache only rescans the tail, so the retained set has
  // to keep agreeing with a cold scan of the same filter after every change.
  const store = new LogStore(50, 1024 * 1024);
  const cold = (query: string) => {
    const fresh = new LogStore(50, 1024 * 1024);
    for (let i = 0; i < store.size; i++) fresh.add(store.slots[(store.head + i) % store.maxRows]!.event);
    return fresh.page({ query });
  };
  for (let id = 1; id <= 200; id++) {
    store.add(event(id, id % 3 === 0 ? 'error' : 'info', id % 5 === 0 ? `boom ${id}` : `ok ${id}`));
    const warm = store.page({ query: 'boom' });
    const reference = cold('boom');
    assert.equal(warm.matched, reference.matched, `match count after event ${id}`);
    assert.deepEqual(
      warm.events.map((e) => e.id),
      reference.events.map((e) => e.id),
      `page rows after event ${id}`,
    );
  }
  assert.equal(store.page({ query: 'boom' }).matched, 10, 'only the retained window is counted');
});

test("switching filters and paging does not serve another query's cached matches", () => {
  const store = new LogStore(5000, 8 * 1024 * 1024);
  for (let id = 1; id <= 2500; id++) store.add(event(id, id % 2 ? 'info' : 'error', `line ${id}`));
  assert.equal(store.page({ query: 'line' }).matched, 2500);
  assert.equal(store.page({ query: 'line', levels: ['error'] }).matched, 1250);
  assert.equal(store.page({ query: 'nothing' }).matched, 0);
  assert.equal(store.page({ query: 'line' }).matched, 2500, 'the earlier filter is recomputed, not reused');
  const first = store.page({ query: 'line', page: 0 });
  const second = store.page({ query: 'line', page: 1 });
  assert.equal(first.pages, 3);
  assert.equal(first.events.at(-1)!.id, 2500, 'page zero ends at the newest event');
  assert.equal(second.events.at(-1)!.id, 1500, 'page one is the window just before it');
  assert.equal(store.page({ query: 'line', page: 1 }).events.at(-1)!.id, 1500, 'a cached repeat pages identically');
});

test('a relative time query is re-evaluated rather than served from the cache', () => {
  const store = new LogStore(100, 1024 * 1024);
  const old = event(1, 'info', 'stale');
  old.timestampMs = Date.now() - 3600_000;
  store.add(old);
  const recent = event(2, 'info', 'fresh');
  recent.timestampMs = Date.now();
  store.add(recent);
  assert.deepEqual(
    store.page({ query: 'last:5m' }).events.map((e) => e.id),
    [2],
  );
  const later = event(3, 'info', 'newer');
  later.timestampMs = Date.now();
  store.add(later);
  assert.deepEqual(
    store.page({ query: 'last:5m' }).events.map((e) => e.id),
    [2, 3],
  );
});

test('field suggestions stay scoped to the selected server', () => {
  const store = new LogStore(100, 1024 * 1024);
  const api = parseLogLine(JSON.stringify({ message: 'a', route: '/x' }), 'stdout', 1, new Date());
  api.serverId = 'api';
  const worker = parseLogLine(JSON.stringify({ message: 'b', queue: 'jobs' }), 'stdout', 2, new Date());
  worker.serverId = 'worker';
  store.add(api);
  store.add(worker);
  assert.equal(store.fieldSuggestions('rou', 'api').fields.includes('route'), true);
  assert.equal(
    store.fieldSuggestions('que', 'api').fields.includes('queue'),
    false,
    "another server's fields stay out",
  );
  assert.equal(store.fieldSuggestions('que', 'worker').fields.includes('queue'), true);
  assert.equal(store.fieldSuggestions('qu').fields.includes('queue'), true, 'with no server every field is offered');
});

test('field names are released on eviction, remain while referenced, and reset on resize/clear', () => {
  const store = new LogStore(3);
  store.add({ id: 1, level: 'info', serverId: 'api', fields: { old: true, shared: 1 } });
  store.add({ id: 2, level: 'info', serverId: 'api', fields: { shared: 2 } });
  store.add({ id: 3, level: 'info', serverId: 'worker', fields: { shared: 3 } });
  assert.ok(store.fieldNames().includes('old'));
  store.add({ id: 4, level: 'info', serverId: 'api', fields: { fresh: true } });
  assert.ok(!store.fieldNames().includes('old'));
  assert.ok(store.fieldSuggestions('sha', 'api').fields.includes('shared'));
  store.add({ id: 5, level: 'info', serverId: 'api' });
  assert.ok(!store.fieldSuggestions('sha', 'api').fields.includes('shared'));
  assert.ok(store.fieldSuggestions('sha', 'worker').fields.includes('shared'));
  store.resize(1, store.maxBytes);
  assert.equal(store.columnCache.size, 0);
  for (let id = 6; id <= 10005; id++) store.add({ id, level: 'info', fields: { [`field${id}`]: id } });
  assert.deepEqual([...store.columnCache], ['field10005']);
  store.clear();
  assert.ok(!store.fieldNames().includes('field10005'));
});

test('sorted pages keep natural ordering, missing values and cache invalidation correct', () => {
  const store = new LogStore(2000);
  for (let id = 1; id <= 1500; id++)
    store.add({ id, level: id % 2 ? 'info' : 'error', fields: { requestId: `req-${1501 - id}` } });
  const ids = (options: Parameters<LogStore['page']>[0]) => store.page(options).events.map((event) => event.id);
  const asc = { sort: 'requestId', sortDirection: 'asc' as const };
  assert.deepEqual(
    ids(asc),
    Array.from({ length: 1000 }, (_, i) => 1500 - i),
  );
  assert.equal(ids({ ...asc, page: 1 })[0], 500);
  assert.equal(ids({ ...asc, sortDirection: 'desc' })[0], 1);
  assert.ok(ids({ ...asc, levels: ['error'] }).every((id) => id % 2 === 0));
  assert.equal(ids(asc)[0], 1500);
  store.add({ id: 1501, level: 'info', fields: { requestId: 'req-0' } });
  assert.equal(ids(asc)[0], 1501);
  store.resize(2, store.maxBytes);
  assert.deepEqual(ids(asc), [1501, 1500]);
  store.add({ id: 1502, level: 'info' });
  assert.deepEqual(ids(asc), [1501, 1502], 'missing values sort last');
  store.add({ id: 1503, level: 'info', fields: { requestId: 'req-9' } });
  assert.deepEqual(ids(asc), [1503, 1502], 'an evicted cached row disappears');
  store.clear();
  assert.deepEqual(ids(asc), []);
});

test('repeated sorted pages reuse comparisons until data changes; relative filters expire', (t) => {
  let reads = 0;
  const store = new LogStore(10);
  for (let id = 1; id <= 5; id++)
    store.add({
      id,
      level: 'info',
      timestampMs: 100000,
      fields: {
        get requestId() {
          reads++;
          return `req-${id}`;
        },
      },
    });
  const options = { sort: 'requestId' };
  store.page(options);
  const initial = reads;
  store.page(options);
  assert.equal(reads, initial, 'an unchanged page does not repeat string comparisons');
  store.add({ id: 6, level: 'info', fields: { requestId: 'req-0' } });
  assert.equal(store.page(options).events[0].id, 6);
  assert.equal(reads, initial, 'a new event is merged in without reading the retained events again');
  t.mock.method(Date, 'now', () => 100000);
  assert.equal(store.page({ ...options, query: 'last:1s' }).matched, 5);
  t.mock.method(Date, 'now', () => 102000);
  assert.equal(store.page({ ...options, query: 'last:1s' }).matched, 0);
});

test('eviction releases cached payload references even without another page request', () => {
  const store = new LogStore(2);
  store.add({ id: 1, level: 'info', message: 'match' });
  store.add({ id: 2, level: 'info', message: 'match' });
  store.page({ query: 'match', sort: 'id' });
  store.add({ id: 3, level: 'info', message: 'new' });
  store.add({ id: 4, level: 'info', message: 'new' });
  const caches = store as unknown as { pageCache: { matches: (LogEvent | undefined)[] }; sortedCache?: unknown };
  assert.ok(caches.pageCache.matches.every((event) => event === undefined));
  assert.equal(caches.sortedCache, undefined);
  assert.equal(store.page({ query: 'match' }).matched, 0);
});

test('analysis and patterns handle 200k timestamps without argument-limit failures', () => {
  const store = new LogStore(200000);
  for (let id = 1; id <= 200000; id++) store.add({ id, level: 'info', message: 'done', timestampMs: 200001 - id });
  const analysis = store.analysis();
  assert.deepEqual(analysis.range, { from: 1, to: 200000 });
  assert.equal(
    analysis.rate.reduce((sum, bucket) => sum + bucket.count, 0),
    200000,
  );
  assert.equal(analysis.patterns[0].count, 200000);
  assert.equal(store.patterns()[0].count, 200000);
  const filtered = store.analysis({ from: 10, to: 20 });
  assert.deepEqual(filtered.range, { from: 10, to: 20 });
  assert.equal(filtered.patterns[0].count, 11);
  store.clear();
  assert.deepEqual(store.analysis().range, { from: undefined, to: undefined });
});

test('columns discover arbitrary JSON and scope choices to the selected server', () => {
  const store = new LogStore();
  const api = parseLogLine(
    '{"message":"job","job":{"queue":"fast","attempt":2},"customer":"a"}',
    'stdout',
    1,
    new Date(),
  );
  api.serverId = 'api';
  store.add(api);
  const worker = parseLogLine('{"message":"work","workerPool":"batch"}', 'stdout', 2, new Date());
  worker.serverId = 'worker';
  store.add(worker);
  assert.deepEqual(store.columns('API'), ['customer', 'job.attempt', 'job.queue']);
  assert.deepEqual(store.columns('worker'), ['workerPool']);
  assert.ok(store.columnFields('api').includes('job.queue'));
  assert.ok(!store.columnFields('api').includes('workerPool'));
});

test('ECS, Pino HTTP and Log4j alias fields are discovered as useful columns and searchable', () => {
  const fixtures = [
    {
      message: 'ecs',
      'service.name': 'api',
      'log.logger': 'main',
      'trace.id': 'abc',
      'http.response.status_code': 503,
    },
    {
      msg: 'pino',
      service_name: 'api',
      req: { method: 'GET', url: '/jobs', id: 'r1' },
      res: { statusCode: 503 },
      responseTime: 12,
    },
    { message: 'log4j', logger_name: 'main', contextMap: { serviceName: 'api', trace_id: 'abc', status_code: 503 } },
  ];
  for (const fixture of fixtures) {
    const store = new LogStore();
    store.add(parseLogLine(JSON.stringify(fixture), 'stdout', 1, new Date()));
    assert.ok(store.columns().length >= 3);
    assert.equal(store.page({ query: 'service:api status:503' }).matched, 1);
  }
});

test('indexed history pages match filtered capture order across gaps, wrapping and frozen boundaries', () => {
  const store = new LogStore(4200);
  for (let id = 2; id <= 12000; id += 2) store.add({ id, level: 'info', serverId: id % 6 ? 'api' : 'worker' });
  for (const serverId of [undefined, 'API', 'missing']) {
    for (const before of [Infinity, 11991, 8000, 3599]) {
      const expected = store.all({ serverId, before });
      for (const requestedPage of [0, 1, 4, -1, NaN, 1.5]) {
        const result = store.page({ serverId, before, page: requestedPage });
        const pages = Math.max(1, Math.ceil(expected.length / 1000));
        const page = Math.max(0, Math.min(pages - 1, Number.isInteger(requestedPage) ? requestedPage : 0));
        const end = expected.length - page * 1000;
        assert.equal(result.matched, expected.length);
        assert.equal(result.pages, pages);
        assert.equal(result.page, page);
        assert.deepEqual(
          result.events.map((event) => event.id),
          expected.slice(Math.max(0, end - 1000), end).map((event) => event.id),
        );
      }
    }
  }
});

test('server index shortcuts preserve combined filters, case variants and numeric queries', () => {
  const store = new LogStore();
  for (let id = 1; id <= 15000; id++)
    store.add({ id, level: 'info', serverId: ['api', 'API', 'worker', '123', '234'][id % 5] });
  const options = [
    { serverId: 'api' },
    { serverId: 'worker', query: 'serverId:api' },
    { serverId: 'api', query: 'serverId:worker' },
    { query: 'serverId:>200' },
  ];
  for (const option of options) {
    const expected = store.all(option);
    const result = store.page(option);
    assert.equal(result.matched, expected.length, JSON.stringify(option));
    assert.deepEqual(
      result.events.map((event) => event.id),
      expected.slice(-1000).map((event) => event.id),
    );
  }
});

test('history paging and nearby context read bounded portions of retained history', () => {
  const store = new LogStore(50000);
  for (let id = 1; id <= 50000; id++) store.add({ id, level: 'info', serverId: 'api', sessionId: 'run' });
  let reads = 0;
  const countReads = <T>(items: T[]) =>
    new Proxy(items, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, receiver);
      },
    });
  store.slots = countReads(store.slots);
  for (const index of store.serverIndex.values()) index.items = countReads(index.items);
  for (const option of [{ page: 12 }, { page: 12, before: 40000 }, { page: 12, before: 40000, serverId: 'api' }]) {
    reads = 0;
    assert.equal(store.page(option).events.length, 1000);
    assert.ok(reads < 1100, `paging read ${reads} entries`);
  }
  reads = 0;
  assert.deepEqual(
    store.context(45000).events.map((event) => event.id),
    Array.from({ length: 51 }, (_, i) => 44975 + i),
  );
  assert.ok(reads < 100, `context read ${reads} entries`);
});

test('sorted pages merge streamed events and drop evicted ones without a full re-sort', () => {
  const store = new LogStore(200);
  const reference = new LogStore(200);
  const add = (id: number) => {
    const event = {
      id,
      level: id % 3 ? 'info' : 'error',
      message: `m${id}`,
      fields: { durationMs: (id * 37) % 50, service: `svc-${id % 4}` },
    };
    store.add(event);
    reference.add({ ...event, fields: { ...event.fields } });
  };
  for (let id = 1; id <= 150; id++) add(id);
  for (const [sort, sortDirection] of [
    ['durationMs', 'desc'],
    ['service', 'asc'],
  ] as const) {
    for (let round = 0; round < 12; round++) {
      const options = { sort, sortDirection, query: 'level:info' };
      const ids = (pages: ReturnType<LogStore['page']>) => pages.events.map((event) => event.id);
      const cached = store.page(options);
      // A fresh store has no cache, so it always sorts from scratch.
      const fresh = new LogStore(200);
      for (const event of reference.all()) fresh.add(event);
      assert.deepEqual(ids(cached), ids(fresh.page(options)));
      assert.equal(cached.matched, fresh.page(options).matched);
      for (let i = 0; i < 25; i++) add(150 + round * 25 + i + (sort === 'service' ? 1000 : 0));
    }
  }
});

test('fieldSuggestions value counts refresh when events arrive or are evicted', () => {
  const store = new LogStore(3);
  store.add({ id: 1, level: 'info', message: 'x', fields: { service: 'api' } });
  store.add({ id: 2, level: 'info', message: 'x', fields: { service: 'api' } });
  assert.deepEqual(store.fieldSuggestions('service:a').values, [{ value: 'api', count: 2 }]);
  assert.deepEqual(store.fieldSuggestions('service:ap').values, [{ value: 'api', count: 2 }]);
  store.add({ id: 3, level: 'info', message: 'x', fields: { service: 'auth' } });
  assert.deepEqual(store.fieldSuggestions('service:a').values, [
    { value: 'api', count: 2 },
    { value: 'auth', count: 1 },
  ]);
  store.add({ id: 4, level: 'info', message: 'x', fields: { service: 'auth' } });
  assert.deepEqual(store.fieldSuggestions('service:a').values, [
    { value: 'auth', count: 2 },
    { value: 'api', count: 1 },
  ]);
  store.clear();
  assert.deepEqual(store.fieldSuggestions('service:a').values, []);
});

test('removing a source drops its events and container sources, keeps the rest in order, and keeps the totals', () => {
  const store = new LogStore(10, 1024 * 1024);
  const add = (id: number, serverId: string, sessionId = 'run', fields?: Record<string, string>) =>
    store.add({ id, raw: `e${id}`, message: `e${id}`, level: 'info', serverId, server: serverId, sessionId, fields });
  add(1, 'api', 'run', { route: '/a' });
  add(2, 'worker', 'w1', { queue: 'jobs' });
  add(3, 'api::db', 'run');
  add(4, 'api-gateway');
  add(5, 'api', 'run', { route: '/b' });
  const before = store.stats();
  assert.equal(store.removeSource('api'), 3);
  assert.deepEqual(
    store.all().map((event) => event.id),
    [2, 4],
    'api-gateway is a different source, not a container of api',
  );
  assert.deepEqual(store.serverIds().sort(), ['api-gateway', 'worker']);
  assert.equal(store.find(5), undefined);
  assert.equal(store.find(4)?.id, 4, 'the ring still finds events by id');
  assert.equal(store.stats().total, before.total);
  assert.equal(store.stats().discarded, before.discarded, 'removed events were not discarded for space');
  assert.ok(store.stats().bytes < before.bytes);
  assert.ok(!store.fieldNames().includes('route'), 'fields only the removed source had are gone');
  assert.ok(store.fieldNames().includes('queue'));
  assert.equal(store.removeSource('missing'), 0);
  add(6, 'worker', 'w2');
  assert.equal(store.removeSessions(new Set(['w1'])), 1, 'removing a run keeps the other runs of its source');
  assert.deepEqual(
    store.all().map((event) => event.id),
    [4, 6],
  );
  for (let id = 7; id <= 21; id++) add(id, 'worker', 'w1');
  assert.equal(store.size, 10, 'the compacted ring keeps its size limit');
  assert.equal(store.all().at(-1)?.id, 21);
});

test('removing from a ring that has wrapped leaves the store as if the removed events were never added', () => {
  const make = (id: number) => {
    const serverId = ['api', 'worker', 'web'][id % 3];
    return {
      id,
      raw: `e${id}`,
      message: `e${id}`,
      level: id % 5 ? 'info' : 'error',
      serverId,
      server: serverId,
      sessionId: `${serverId}-${id % 2}`,
      fields: id % 4 ? { [`${serverId}Field`]: id, shared: 'x' } : { shared: 'y' },
    } as LogEvent;
  };
  const store = new LogStore(40, 1024 * 1024);
  for (let id = 1; id <= 95; id++) store.add(make(id));
  assert.ok(store.head > 0, 'the ring has wrapped');
  const kept = store.all().map((event) => event.id);
  assert.equal(store.removeSessions(new Set(['worker-1'])), kept.filter((id) => id % 3 === 1 && id % 2).length);
  assert.ok(store.removeSource('web') > 0);
  const expected = new LogStore(40, 1024 * 1024);
  for (const id of kept) if (id % 3 === 0 || (id % 3 === 1 && id % 2 === 0)) expected.add(make(id));
  const view = (target: LogStore) => ({
    all: target.all().map((event) => event.id),
    sources: target.serverIds().sort(),
    bytes: target.stats().bytes,
    fields: target.fieldNames(),
    columns: ['api', 'worker', 'web'].map((serverId) => target.columnFields(serverId)),
    pages: ['api', 'worker', 'web'].map((serverId) => target.page({ serverId }).events.map((event) => event.id)),
    errors: target.page({ levels: ['error'] }).events.map((event) => event.id),
    context: target.context(kept.find((id) => id % 3 === 1 && id % 2 === 0)!).events.map((event) => event.id),
  });
  assert.deepEqual(view(store), view(expected));
  // Adding more evicts in the right order from the compacted ring.
  for (let id = 96; id <= 140; id++) {
    store.add(make(id));
    expected.add(make(id));
  }
  assert.deepEqual(view(store), view(expected));
});

test('field names stay known while any retained event of a source has them, however its shapes vary', () => {
  const store = new LogStore(8);
  let id = 0;
  const add = (serverId: string | undefined, fields: Record<string, string | number>) =>
    store.add({ id: ++id, raw: 'x', message: 'x', level: 'info', serverId, fields } as LogEvent);
  // More shapes than a source keeps as recent, in turn, so shapes are found again by name.
  for (let round = 0; round < 2; round++)
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f']) add('api', { [name]: round, common: 1 });
  assert.equal(store.size, 8);
  // The newest 8 are e and f of the first round and all six of the second.
  assert.deepEqual(store.columnFields('api'), ['a', 'b', 'c', 'common', 'd', 'e', 'f']);
  // The same keys in another order are another shape, and a source named '' is not "no source".
  add('', { common: 2, a: 3 });
  add(undefined, { loose: 1 });
  assert.deepEqual(store.columnFields(''), ['a', 'common']);
  assert.ok(store.fieldNames().includes('loose'));
  // Once the last event with a field is evicted, the field is forgotten, for the store and the source.
  for (let i = 0; i < 8; i++) add('web', { other: i });
  assert.deepEqual(store.columnFields('api'), []);
  assert.deepEqual(store.columnFields('web'), ['other']);
  assert.ok(!store.fieldNames().includes('loose'));
  assert.ok(!store.fieldNames().includes('common'));
  // Removing a source rebuilds what is known from the rest.
  add('api', { back: 1 });
  store.removeSource('web');
  assert.deepEqual(store.columnFields('api'), ['back']);
  assert.deepEqual(store.columnFields(), ['back']);
});

test('value suggestions are the 20 most frequent matches, ties in the order first seen', () => {
  const store = new LogStore(1000);
  let id = 0;
  const add = (route: string, times = 1) => {
    for (let i = 0; i < times; i++) store.add({ id: ++id, level: 'info', raw: 'x', fields: { route } } as LogEvent);
  };
  for (let n = 0; n < 30; n++) add(`/r${n}`);
  add('/R7', 3);
  add('/r3', 2);
  add('/other', 9);
  const values = store.fieldSuggestions('route:/r').values;
  assert.equal(values.length, 20);
  assert.deepEqual(
    values.slice(0, 5).map((value) => [value.value, value.count]),
    [
      ['/r3', 3],
      ['/R7', 3],
      ['/r0', 1],
      ['/r1', 1],
      ['/r2', 1],
    ],
  );
  assert.equal(values.at(-1)!.value, '/r18', 'equal counts keep the order they were first seen');
  assert.ok(!values.some((value) => value.value === '/other'));
});

test("the Analyze tab's analysis lists a page of each long section unless asked for more", () => {
  const store = new LogStore(1000, 10 * 1024 * 1024);
  for (let id = 1; id <= 200; id++)
    store.add({
      id,
      level: 'error',
      message: `failure${'x'.repeat(id % 60)}`,
      raw: '',
      timestamp: '',
      fields: { service: `svc-${id % 9}` },
    } as LogEvent);
  const first = store.analysis();
  assert.equal(first.errorGroups.length, 20);
  assert.equal(first.patterns.length, 20);
  assert.equal(first.topValues![0].values.length, 5);
  assert.deepEqual(first.totals, { patterns: 60, errorGroups: 60, newErrorGroups: 0, operations: 0 });
  const more = store.analysis({ more: { errorGroups: 40, patterns: 60, values: 9 } });
  assert.equal(more.errorGroups.length, 40);
  assert.equal(more.patterns.length, 60);
  assert.equal(more.topValues![0].values.length, 9);
});

test('clearing all but some events keeps them in order, with their indexes and counts', () => {
  const store = new LogStore(1000, 100 * 1024 * 1024);
  const add = (id: number, serverId: string, sessionId: string) =>
    store.add({ id, serverId, sessionId, level: 'info', message: `m${id}`, fields: { at: serverId } });
  add(1, 'api', 'a');
  add(2, 'agent:codex', 's');
  add(3, 'api', 'a');
  add(4, 'agent:codex', 's');
  store.clearExcept((event) => event.serverId === 'agent:codex');
  assert.deepEqual(
    store.all().map((event) => event.id),
    [2, 4],
  );
  assert.deepEqual(store.serverIds(), ['agent:codex']);
  assert.equal(store.sessionEventCount('agent:codex', 's'), 2);
  assert.equal(store.sessionEventCount('api', 'a'), 0);
  assert.equal(store.stats().total, 2);
  assert.equal(store.find(4)?.message, 'm4');
  assert.deepEqual(store.fieldSuggestions('at:').values, [{ value: 'agent:codex', count: 2 }]);
  add(5, 'api', 'a');
  assert.deepEqual(
    store.all().map((event) => event.id),
    [2, 4, 5],
  );
  store.clearExcept(() => false);
  assert.equal(store.all().length, 0);
});
