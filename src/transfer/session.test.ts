import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import test from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { extractExceptions } from '../core/errors/exceptions';
import { parseLogLine } from '../core/log-event';
import type { Span } from '../core/otel/otlp';
import type { LogEvent, SessionSummary } from '../core/types';
import { fuzz } from '../test/fuzz';
import { planSession, SessionCleaner, sessionChunks, type SessionLimits, type SessionSource } from './session-export';
import { SESSION_LIMITS, SESSION_VERSION } from './session-file';
import { READ_LIMITS, SessionReader, type ReadLimits, type SessionRecord } from './session-import';

const FOLDERS = { workspace: ['/Users/alice/shop'], home: ['/Users/alice'] };
const TRACE = 'a'.repeat(32);
const AT = 1_700_000_000_000;

function event(id: number, raw: string, more: Partial<LogEvent> = {}): LogEvent {
  return {
    ...parseLogLine(raw, 'stdout', id, new Date(AT + id)),
    serverId: 'api',
    server: 'api',
    sessionId: 'run-1',
    ...more,
  };
}

function span(more: Partial<Span> = {}): Span {
  return {
    traceId: TRACE,
    spanId: 'b'.repeat(16),
    name: 'GET /cart',
    kind: 2,
    startMs: AT,
    endMs: AT + 12.5,
    service: 'api',
    attributes: { 'http.route': '/cart', nested: { ok: [1, 'two', null] } },
    events: [{ timeMs: AT + 1, name: 'cache', attributes: { hit: false } }],
    status: { code: 2, message: 'boom' },
    sessionId: 'otel-run',
    ...more,
  };
}

function source(events: LogEvent[], more: Partial<SessionSource> = {}): SessionSource {
  return { events, run: () => undefined, spans: () => [], app: '1.30.0', madeAt: new Date(AT), ...more };
}

async function write(
  from: SessionSource,
  options: { limits?: Partial<SessionLimits>; fields?: string[]; replacement?: string } = {},
) {
  const cleaner = new SessionCleaner({ enabled: false, ...options }, FOLDERS);
  const plan = await planSession(from, cleaner, undefined, { ...SESSION_LIMITS, ...options.limits });
  const chunks: Uint8Array[] = [];
  for await (const chunk of sessionChunks(plan, cleaner)) chunks.push(chunk);
  return { plan, bytes: Buffer.concat(chunks) };
}

async function* inChunks(bytes: Uint8Array, size = 1000) {
  for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size);
}

async function read(bytes: Uint8Array, limits: Partial<ReadLimits> = {}, size?: number) {
  const reader = new SessionReader({ ...READ_LIMITS, ...limits });
  const records: SessionRecord[] = [];
  for await (const record of reader.read(inChunks(bytes, size))) records.push(record);
  return {
    reader,
    header: reader.header!,
    events: records.flatMap((record) => (record.kind === 'event' ? [record.event] : [])),
    spans: records.flatMap((record) => (record.kind === 'span' ? [record.span] : [])),
  };
}

const lines = (...records: unknown[]) => gzipSync(records.map((record) => JSON.stringify(record)).join('\n') + '\n');
const HEADER = { logline: 'session', version: SESSION_VERSION, app: '1.30.0', madeAt: '' };
const EVENT = { id: 1, level: 'info', message: 'hello', serverId: 'api', sessionId: 'run' };

test('a session read back has the same rows, runs, times, levels, and traces', async () => {
  const run: SessionSummary = {
    id: 'run-1',
    serverId: 'api',
    server: 'api',
    status: 'failed',
    startedAt: AT - 500,
    endedAt: AT + 900,
    exitCode: 2,
    events: 0,
    command: 'npm run dev',
    sourceKind: 'terminal',
    cwd: '/Users/alice/shop/api',
  };
  const events = [
    event(4, `{"level":"warn","message":"slow","traceId":"${TRACE.toUpperCase()}","order":12345678901234567890}`),
    event(5, 'plain \u001b[31mtext\u001b[0m', { stream: 'stderr', level: 'error', truncated: true }),
    event(9, 'Error: x\n    at a (/Users/alice/shop/src/a.ts:3:4)', {
      attachedTo: 5,
      location: { file: '/Users/alice/shop/src/a.ts', line: 3, column: 4 },
      serverId: 'web',
      server: 'web',
      sessionId: 'run-2',
      dependencies: ['db'],
      taskName: 'build',
    }),
  ];
  const { plan, bytes } = await write(
    source(events, {
      run: (id) => (id === run.id ? run : undefined),
      spans: (traceId) => (traceId === TRACE ? [span()] : []),
      search: { query: 'level:>=warn', levels: ['warn', 'error'], source: 'api' },
    }),
  );
  const back = await read(bytes);
  assert.equal(back.reader.cut, undefined);
  assert.equal(back.reader.skipped, 0);
  assert.deepEqual(back.header, JSON.parse(JSON.stringify(plan.header)));
  assert.deepEqual(back.header.counts, { events: 3, spans: 1, sources: 2, runs: 2 });
  assert.deepEqual(back.header.search, { query: 'level:>=warn', levels: ['warn', 'error'], source: 'api' });
  assert.deepEqual([back.header.from, back.header.to], [AT + 4, AT + 9]);
  assert.deepEqual(back.header.runs[0], {
    id: 'run-1',
    serverId: 'api',
    name: 'npm run dev',
    kind: 'terminal',
    status: 'failed',
    startedAt: AT - 500,
    endedAt: AT + 900,
    exitCode: 2,
    cwd: './api',
  });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;
  assert.deepEqual(plain(back.events.slice(0, 2)), plain(events.slice(0, 2)));
  assert.match(back.events[0].raw!, /12345678901234567890/, 'a long number keeps its digits');
  assert.deepEqual(back.events[2].location, { file: './src/a.ts', line: 3, column: 4 });
  assert.equal(back.events[2].attachedTo, 5);
  assert.deepEqual(extractExceptions(back.events[2])[0].lines[1].source, { file: './src/a.ts', line: 3, column: 4 });
  assert.deepEqual(back.spans, [span()]);
});

test('a Node crash still reads as one when its path starts at the workspace folder', async () => {
  const crash = [
    '/Users/alice/shop/src/cart.js:3',
    '  throw new TypeError("no cart")',
    '  ^',
    '',
    'TypeError: no cart',
    '    at charge (/Users/alice/shop/src/cart.js:3:9)',
    '',
    'Node.js v22.1.0',
  ].join('\n');
  const { bytes } = await write(source([event(1, crash)]));
  const [back] = (await read(bytes)).events;
  assert.match(back.raw!, /^\.\/src\/cart\.js:3\n/);
  const [block] = extractExceptions(back);
  assert.deepEqual(
    block.lines.flatMap((line) => line.source ?? []),
    [
      { file: './src/cart.js', line: 3, column: 1 },
      { file: './src/cart.js', line: 3, column: 9 },
    ],
  );
});

test('no secret reaches any record, even with redaction turned off, and each is counted once', async () => {
  // Built here, so no scanner takes the test for a leak.
  const secrets = {
    github: `gh${'p'}_${'Z9'.repeat(18)}`,
    aws: `AK${'IA'}${'Q7'.repeat(8)}`,
    jwt: ['eyJ' + 'hbGciOi1', 'eyJ' + 'zdWIiOi1', 'c2lnbmF0dXJl'].join('.'),
    password: ['hunter', 'two', 'x9'].join('-'),
    card: ['cust', '4417'].join('-'),
  };
  const { github, aws, jwt, password, card } = secrets;
  const url = `postgres://app:${password}@db/shop`;
  const hidden = event(1, JSON.stringify({ message: `login ${github}`, password, customer: card, [`key ${aws}`]: 1 }), {
    serverId: `terminal:token=${password}`,
    server: `psql ${url}`,
    sessionId: `run ${jwt}`,
    taskName: `deploy --token=${password}`,
    taskType: github,
    exitReason: `Bearer ${jwt}`,
    dependencies: [`seed ${url}`],
    location: { file: `/tmp/${github}/a.ts`, line: 1 },
    timestamp: github,
    level: github,
  });
  hidden.fields!.traceId = TRACE;
  const { plan, bytes } = await write(
    source([hidden, event(2, `plain password=${password} ${aws}`), event(3, 'nothing here')], {
      run: (id) => ({
        id,
        serverId: 'x',
        server: 'x',
        status: 'exited',
        startedAt: 1,
        events: 0,
        command: `curl -H "Authorization: Bearer ${jwt}" ${url}`,
        exitReason: github,
        cwd: `/tmp/${github}`,
      }),
      spans: () => [
        span({
          name: `GET ${url}`,
          service: github,
          scope: aws,
          sessionId: `run ${jwt}`,
          status: { code: 2, message: `token=${password}` },
          attributes: {
            'http.request.header.authorization': jwt,
            customer: card,
            'db.url': url,
            deep: { list: [github, { password }] },
            [`attr ${github}`]: 1,
            'gen_ai.input.messages': JSON.stringify([{ role: 'user', content: `my key is ${github}` }]),
          },
          events: [{ timeMs: AT, name: aws, attributes: { 'exception.message': `password=${password}` } }],
        }),
      ],
      search: { query: `token:${password} "${github}"`, source: `terminal:token=${password}` },
    }),
    { fields: ['customer'], replacement: 'gone "for" good' },
  );
  const text = gunzipSync(bytes).toString('utf8');
  for (const [name, secret] of Object.entries(secrets)) assert.ok(!text.includes(secret), `${name} is in the file`);
  for (const record of text.trim().split('\n')) assert.doesNotThrow(() => JSON.parse(record) as unknown);
  assert.ok(!/[\uE000-\uF8FF]/.test(text), 'no mark is left behind');
  assert.equal(plan.prompts, true);
  const back = await read(bytes);
  // The level was a secret, so it is no level, and the event is not one Logline can show.
  assert.deepEqual(
    back.events.map((item) => item.raw),
    ['plain password=gone "for" good gone "for" good', 'nothing here'],
  );

  const counted = await write(source([event(1, JSON.stringify({ message: 'm', password })), event(2, `x ${github}`)]));
  assert.equal(counted.plan.header.redacted, 2, 'the raw line counts, not the fields and message read from it');
});

test('paths are shortened in every record, inside JSON as well, which stays JSON', async () => {
  const raw = JSON.stringify({
    message: 'failed at /Users/alice/shop/src/a.ts:1:2',
    '/Users/alice/shop/src/b.ts': 'C:\\Users\\alice\\x',
    inner: JSON.stringify({ file: 'C:\\Users\\alice\\x' }),
  });
  const { bytes } = await write(
    source([event(1, raw, { serverId: 'file:/Users/alice/logs/a.log', server: '/Users/alice/logs/a.log' })], {
      search: { query: '"/Users/alice/shop/src"', source: 'file:/Users/alice/logs/a.log' },
    }),
  );
  assert.doesNotMatch(gunzipSync(bytes).toString('utf8'), /alice/);
  const { events, header } = await read(bytes);
  assert.deepEqual(JSON.parse(events[0].raw!), {
    message: 'failed at ./src/a.ts:1:2',
    './src/b.ts': '~\\x',
    inner: JSON.stringify({ file: '~\\x' }),
  });
  assert.equal(events[0].message, 'failed at ./src/a.ts:1:2');
  assert.equal(events[0].serverId, 'file:~/logs/a.log');
  assert.equal(header.sources[0].id, 'file:~/logs/a.log');
  assert.deepEqual(header.search, { query: '"./src"', source: 'file:~/logs/a.log' });
});

test('what does not fit is left out, oldest first, and the header says how much', async () => {
  const events = Array.from({ length: 20 }, (_, index) => event(index + 1, `line ${index + 1} ${'x'.repeat(100)}`));
  const byCount = await write(source(events), { limits: { events: 5 } });
  assert.deepEqual(byCount.plan.header.omitted, { events: 15, spans: 0 });
  assert.deepEqual(
    (await read(byCount.bytes)).events.map((item) => item.id),
    [16, 17, 18, 19, 20],
  );
  const bySize = await write(source(events), { limits: { bytes: 2000 } });
  assert.ok(bySize.plan.header.counts.events > 0 && bySize.plan.header.counts.events < 20);
  assert.equal(bySize.plan.events.at(-1)!.id, 20);
  assert.equal(bySize.plan.header.omitted.events, 20 - bySize.plan.header.counts.events);
  const long = await write(source([event(1, 'y'.repeat(5000)), event(2, 'short')]), { limits: { record: 2000 } });
  assert.deepEqual(
    long.plan.events.map((item) => item.id),
    [2],
    'one event too large to read back does not take the others with it',
  );

  const traced = [event(1, JSON.stringify({ message: 'm', trace_id: TRACE }))];
  const spans = Array.from({ length: 6 }, (_, index) => span({ spanId: String(index).repeat(16) }));
  const few = await write(source(traced, { spans: () => spans }), { limits: { spans: 4 } });
  assert.deepEqual(few.plan.header.omitted, { events: 0, spans: 2 });
  const small = await write(source(traced, { spans: () => spans }), { limits: { spanText: 1000 } });
  assert.ok(small.plan.header.counts.spans < 6 && small.plan.header.omitted.spans > 0);
});

test('a session shared on keeps the names its sources had where they were captured', async () => {
  const { bytes } = await write(
    source([event(1, 'x', { serverId: 'shared:0a1b:api', server: 'Shared · api', sessionId: 'shared:0a1b:run-1' })]),
  );
  const { events } = await read(bytes);
  assert.deepEqual([events[0].serverId, events[0].server, events[0].sessionId], ['api', 'api', 'run-1']);
});

test('saving stops when it is cancelled, while measuring and while writing', async () => {
  const cleaner = new SessionCleaner({}, FOLDERS);
  const from = source([event(1, 'x')]);
  await assert.rejects(
    planSession(from, cleaner, () => true),
    /cancelled/,
  );
  const plan = await planSession(from, cleaner);
  await assert.rejects(async () => {
    for await (const chunk of sessionChunks(plan, cleaner, () => true)) assert.ok(chunk);
  }, /cancelled/);
});

test('any logs come back as they were, however the file is split', async () => {
  const text = fc
    .array(
      fc.oneof(
        fc.string({ maxLength: 8, unit: 'binary' }),
        fc.constantFrom('"', '\n', '\\', '{', '[', '😀', '\u2028', '\u001b[31m', ' /Users/bob/x', ' C:\\Users\\bob\\'),
      ),
      { minLength: 1, maxLength: 6 },
    )
    .map((parts) => parts.join(''))
    .filter((value) => value.trim() !== '' && !/\p{Surrogate}/u.test(value));
  const value = fc.oneof(text, fc.integer(), fc.boolean(), fc.constant(null), fc.array(text, { maxLength: 2 }));
  const line = fc.oneof(
    text,
    fc
      .record({ message: text, level: fc.constantFrom('info', 'warn', 'error'), extra: fc.dictionary(text, value) })
      .map(({ extra, ...rest }) => JSON.stringify({ ...extra, ...rest })),
  );
  await fc.assert(
    fc.asyncProperty(fc.array(line, { maxLength: 6 }), fc.integer({ min: 1, max: 200 }), async (raws, size) => {
      const events = raws.map((raw, index) => event(index + 1, raw));
      const cleaner = new SessionCleaner({}, FOLDERS);
      const expected = events.map((item) => JSON.parse(JSON.stringify(cleaner.event(item))) as LogEvent);
      const { bytes } = await write(source(events));
      assert.doesNotMatch(gunzipSync(bytes).toString('utf8'), /Users[\\/]+bob/);
      const { reader, events: back } = await read(bytes, {}, size);
      assert.equal(reader.cut, undefined);
      assert.equal(reader.skipped, 0);
      assert.deepEqual(JSON.parse(JSON.stringify(back)), expected);
      for (const item of back) if (item.isJson) JSON.parse(item.raw!);
    }),
    fuzz(60),
  );
});

test('a file cut anywhere gives a prefix of its events, says so, and never fails once its header is read', async () => {
  const events = Array.from({ length: 200 }, (_, index) => event(index + 1, `line ${index} ${Math.sin(index)}`));
  const { bytes } = await write(source(events));
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 0, max: bytes.length - 1 }), async (length) => {
      let result;
      try {
        result = await read(bytes.subarray(0, length));
      } catch (error) {
        assert.match((error as Error).message, /not a Logline session/);
        return;
      }
      // The last few bytes can go without taking any record with them.
      if (result.reader.cut === undefined) assert.equal(result.events.length, events.length);
      else assert.equal(result.reader.cut, 'damaged');
      assert.equal(result.reader.skipped, 0);
      result.events.forEach((item, index) => assert.equal(item.id, index + 1));
    }),
    fuzz(40),
  );
  const half = await read(bytes.subarray(0, Math.floor(bytes.length / 2)));
  assert.ok(half.events.length > 20, `only ${half.events.length} events were kept`);
});

test('damaged bytes and arbitrary files are told apart from sessions', async () => {
  const { bytes } = await write(
    source(Array.from({ length: 5000 }, (_, index) => event(index + 1, `line ${index} ${Math.sin(index)}`))),
  );
  const broken = Buffer.from(bytes);
  broken.fill(0xff, broken.length - 5000, broken.length - 4000);
  const { reader, events } = await read(broken);
  assert.equal(reader.cut, 'damaged');
  assert.ok(events.length > 0 && events.length < 5000);
  for (const file of [
    Buffer.from('not gzip at all'),
    Buffer.alloc(0),
    gzipSync(''),
    gzipSync('hello\n'),
    lines({ event: EVENT }),
    lines({ logline: 'session' }),
    lines([HEADER]),
  ])
    await assert.rejects(read(file), /not a Logline session file/);
  await fc.assert(
    fc.asyncProperty(fc.uint8Array({ maxLength: 200 }), async (bytes) => {
      await assert.rejects(read(gzipSync(bytes)), /not a Logline session file/);
    }),
    fuzz(30),
  );
  await assert.rejects(async () => {
    const failing = async function* () {
      yield bytes.subarray(0, 100);
      throw new Error('disk gone');
    };
    for await (const record of new SessionReader().read(failing())) assert.ok(record);
  }, /disk gone/);
});

test('a newer format is refused with the version that wrote it', async () => {
  await assert.rejects(
    read(lines({ ...HEADER, version: SESSION_VERSION + 1, app: '9.0.0' }, { event: EVENT })),
    /newer Logline \(9\.0\.0, format 2\).*Update Logline/,
  );
});

test('a file is read up to limits, whatever it claims', async () => {
  const many = lines(HEADER, ...Array.from({ length: 50 }, (_, index) => ({ event: { ...EVENT, id: index } })));
  const capped = await read(many, { events: 10 });
  assert.equal(capped.events.length, 10);
  assert.equal(capped.reader.cut, 'limit');

  // 64 MiB of nothing in a few dozen kilobytes.
  const bomb = gzipSync(
    Buffer.concat([Buffer.from(JSON.stringify(HEADER) + '\n'), Buffer.alloc(64 * 1024 * 1024, 32)]),
  );
  assert.ok(bomb.length < 100_000);
  const { reader } = await read(bomb, { bytes: 1024 * 1024 });
  assert.equal(reader.cut, 'limit');

  const sources = lines(
    HEADER,
    ...Array.from({ length: 20 }, (_, index) => ({ event: { ...EVENT, id: index, serverId: `s${index % 6}` } })),
    ...Array.from({ length: 5 }, (_, index) => ({ event: { ...EVENT, id: 20 + index, sessionId: `r${index}` } })),
    { end: {} },
  );
  const few = await read(sources, { sources: 3, runs: 5 });
  assert.equal(new Set(few.events.map((item) => item.serverId)).size, 3);
  assert.ok(new Set(few.events.map((item) => `${item.serverId} ${item.sessionId}`)).size <= 5);
  assert.equal(few.events.length + few.reader.skipped, 25);

  const long = await read(
    lines(HEADER, { event: { ...EVENT, message: 'x'.repeat(5000) } }, { event: EVENT }, { end: {} }),
    { record: 1000 },
  );
  assert.deepEqual([long.events.length, long.reader.skipped], [1, 1]);

  const traced = { ...EVENT, fields: { traceId: TRACE } };
  const spans = Array.from({ length: 6 }, (_, index) => ({ span: span({ spanId: String(index).repeat(16) }) }));
  assert.equal((await read(lines(HEADER, { event: traced }, ...spans), { spans: 4 })).spans.length, 4);
  assert.equal((await read(lines(HEADER, { event: traced }, ...spans), { spanText: 600 })).reader.cut, 'limit');
});

test('the links from a span to its producers are kept, but not to a trace the file does not have', async () => {
  const producer = 'd'.repeat(32);
  const kept = { traceId: producer, spanId: 'e'.repeat(16) };
  const consumer = span({ kind: 5, links: [kept, { traceId: 'f'.repeat(32), spanId: 'e'.repeat(16) }] });
  const events = [TRACE, producer].map((traceId, id) => event(id + 1, JSON.stringify({ message: 'm', traceId })));
  const { bytes } = await write(source(events, { spans: (traceId) => (traceId === TRACE ? [consumer] : []) }));
  assert.deepEqual((await read(bytes)).spans, [{ ...consumer, links: [kept] }]);

  const traced = { ...EVENT, fields: { traceId: TRACE } };
  const link = { traceId: TRACE.toUpperCase(), spanId: 'C1' };
  const crafted = [null, 'x', {}, { traceId: 'no', spanId: 'c1' }, { traceId: TRACE, spanId: 1 }];
  const linksOf = async (links: unknown) =>
    (await read(lines(HEADER, { event: traced }, { span: { ...span(), links } }, { end: {} }))).spans[0].links;
  assert.deepEqual(await linksOf([...crafted, link]), [{ traceId: TRACE, spanId: 'c1' }]);
  assert.equal((await linksOf(Array(500).fill(link)))!.length, 64);
  for (const none of [crafted, 'x', undefined]) assert.equal(await linksOf(none), undefined);
});

test('every record is validated: wrong types are left out, and what is no record is counted', async () => {
  const { events, reader, spans } = await read(
    lines(
      HEADER,
      {
        event: {
          id: 7,
          level: 'ERROR',
          message: 'kept',
          raw: '{"a":1}',
          isJson: true,
          timestampMs: 'soon',
          timestamp: 12,
          fields: { ok: 'yes', n: 1, nested: { a: 1 }, list: [1], none: null, constructor: 'text' },
          serverId: 'api\u0007\u202e\nlive',
          server: { toString: 'x' },
          location: { file: 'a.ts', line: 0 },
          dependencies: ['a', 5],
          attachedTo: -1,
          persist: true,
          extra: 'dropped',
        },
      },
      { event: { ...EVENT, level: 'x"><script>' } },
      { event: { ...EVENT, id: 'one' } },
      { event: { id: 1, level: 'info' } },
      { event: null },
      { setting: { 'logline.redactExports': false } },
      'text',
      42,
      { span: span({ traceId: 'f'.repeat(32) }) },
      { event: { ...EVENT, id: 8, fields: { trace_id: TRACE } } },
      { span: span() },
      { span: { ...span(), spanId: '../x' } },
      { span: { ...span(), startMs: null } },
      {
        span: {
          ...span(),
          spanId: 'c1',
          endMs: 0,
          events: [{ timeMs: 'x' }],
          status: null,
          attributes: [],
          service: 4,
        },
      },
      { end: {} },
      { event: EVENT },
    ),
  );
  assert.deepEqual(events[0], {
    id: 7,
    level: 'error',
    message: 'kept',
    isJson: true,
    raw: '{"a":1}',
    fields: { ok: 'yes', n: 1, constructor: 'text' },
    serverId: 'api live',
    server: 'api live',
    dependencies: ['a'],
  });
  assert.equal(events.length, 2, 'nothing after the closing record is read');
  assert.equal(reader.skipped, 10);
  assert.equal(reader.cut, undefined);
  assert.deepEqual(
    spans.map((item) => [item.spanId, item.endMs - item.startMs, item.service]),
    [
      ['b'.repeat(16), 12.5, 'api'],
      ['c1', 0, 'unknown_service'],
    ],
  );

  const deep = `${'{"a":'.repeat(40)}1${'}'.repeat(40)}`;
  const proto = '{"__proto__":{"polluted":1},"constructor":"c"}';
  const crafted = gzipSync(
    [
      JSON.stringify(HEADER),
      `{"event":{"id":1,"level":"info","message":"m","fields":{"__proto__":"x","traceId":"${TRACE}"}}}`,
      `{"span":{"traceId":"${TRACE}","spanId":"d1","startMs":1,"endMs":2,"attributes":{"deep":${deep},"p":${proto}}}}`,
      '{"end":{}}',
    ].join('\n'),
  );
  const result = await read(crafted);
  assert.equal(({} as { polluted?: number }).polluted, undefined);
  assert.equal(Object.getPrototypeOf(result.events[0].fields), Object.prototype);
  assert.ok(JSON.stringify(result.spans[0].attributes).length < 200, 'nesting stops at a depth');
});

test('lines longer than this window keeps are cut, and no longer pass for JSON', async () => {
  const raw = JSON.stringify({ message: 'z'.repeat(3000) });
  const { bytes } = await write(source([event(1, raw)]));
  const [back] = (await read(bytes, { line: 1024 })).events;
  assert.equal(back.raw!.length, 1024);
  assert.equal(back.truncated, true);
  assert.equal(back.isJson, false);
});

test('any JSON records after the header are read without failing', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(fc.jsonValue(), { maxLength: 8 }), fc.jsonValue(), async (values, header) => {
      const wrapped = values.flatMap((value) => [value, { event: value }, { span: value }]);
      const { events } = await read(
        lines({ ...HEADER, search: header, runs: [header], sources: [header], counts: header }, ...wrapped),
      );
      for (const item of events) assert.equal(typeof item.level, 'string');
    }),
    fuzz(60),
  );
});
