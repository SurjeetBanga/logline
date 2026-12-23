import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SplunkConnection } from '../../core/connections/connections';
import { matchesQuery, parseQuery } from '../../core/query/query';
import { parseLogLine } from '../../core/log-event';
import { CONTRACT_START, describeConnector, type ContractLog } from '../../test/connector-contract';
import { startFakeSplunk, type FakeEvent, type FakeSplunkOptions } from '../../test/fake-splunk';
import type { Fetch } from './http';
import { SplunkConnector, splunkLine } from './splunk';

// Built at runtime: token-shaped literals look like leaked secrets to scanners.
const TOKEN = ['splunk', 'test', 'token'].join('-');

const connection = (url: string, extra: Partial<SplunkConnection> = {}): SplunkConnection => ({
  id: 'prod',
  label: 'prod',
  type: 'splunk',
  url,
  ...extra,
});

const asEvents = (logs: ContractLog[]): FakeEvent[] =>
  logs.map(({ timeMs, level, message, service, traceId }) => ({
    timeMs,
    raw: JSON.stringify({ level, msg: message, service, traceId }),
  }));

describeConnector('splunk', async (logs) => {
  const fake = await startFakeSplunk({ events: asEvents(logs), password: TOKEN });
  const connector = new SplunkConnector(connection(fake.url), TOKEN, () => 5000);
  return { connector, rateLimit: () => (fake.state.busy = 1), close: fake.close };
});

async function withSplunk(
  options: FakeSplunkOptions,
  extra: Partial<SplunkConnection>,
  use: (connector: SplunkConnector, fake: Awaited<ReturnType<typeof startFakeSplunk>>) => Promise<void>,
) {
  const fake = await startFakeSplunk(options);
  try {
    await use(new SplunkConnector(connection(fake.url, extra), options.password, () => 5000), fake);
  } finally {
    await fake.close();
  }
}

const at = Date.parse('2026-10-30T12:00:00.123Z');
const row = (raw: string, extra = {}) => ({
  _raw: raw,
  _time: '2026-10-30T12:00:00.123+00:00',
  logline_time: '1793361600.123000',
  host: 'web-1',
  source: '/var/log/app.log',
  sourcetype: 'app',
  index: 'web',
  _cd: '7:64',
  ...extra,
});
const where = { host: 'web-1', source: '/var/log/app.log', sourcetype: 'app', index: 'web', 'splunk.cd': '7:64' };
const read = (raw: string, extra = {}) => JSON.parse(splunkLine(row(raw, extra)).line) as Record<string, unknown>;

test('a search finds every log Logline would, whichever name a field has and with or without a message field', async () => {
  const raws = [
    '2026-10-30 12:00:00 payment timeout',
    '{"level":"error","msg":"timeout","req":{"method":"POST","url":"/pay"},"res":{"statusCode":500},"hostname":"pod-9"}',
    '{"event":"timeout","http.request.method":"POST","url.path":"/pay","serviceName":"cart","request_id":"r-1"}',
    '{"msg":"served","status":200,"res":{"statusCode":500},"uri_path":"/pay"}',
    'level=warn msg="slow timeout" status=503 path=/pay method=GET',
  ];
  const events = raws.map((raw, index): FakeEvent => ({ timeMs: at + index, raw }));
  await withSplunk({ events, password: TOKEN }, {}, async (connector) => {
    const search = async (query: string) =>
      (await connector.fetchLogs({ query, fromMs: at - 1000, toMs: at + 1000, limit: 50, order: 'asc' })).records;
    const all = await search('');
    assert.equal(all.length, raws.length);
    for (const field of ['message:timeout', 'status:500', 'method:POST', 'path:/pay', 'service:cart', 'requestId:r-1'])
      for (const query of [field, `-${field}`, `exists:${field.split(':')[0]}`, `-exists:${field.split(':')[0]}`]) {
        const matches = parseQuery(query);
        const wanted = all.filter(({ line }) => matchesQuery(parseLogLine(line, 'remote', 0, new Date(at)), matches));
        const found = new Set((await search(query)).map(({ line }) => line));
        for (const { line } of wanted) assert.ok(found.has(line), `${query} misses ${line}`);
        if (!query.includes('-') && !query.startsWith('exists')) assert.ok(wanted.length, query);
      }
    assert.ok((await search('-status:500')).length < raws.length, 'a log that surely matches is still left out');
  });
});

test('an event becomes a log: JSON and key=value events are the log, any other its text, with where Splunk had it', () => {
  assert.equal(splunkLine(row('x')).timeMs, at);
  assert.equal(splunkLine(row('x', { logline_time: undefined })).timeMs, at, 'a time written out');
  assert.deepEqual(read('{"level":"error","msg":"declined","service":"checkout","host":"pod-9","time":"yesterday"}'), {
    timestamp: '2026-10-30T12:00:00.123Z',
    level: 'error',
    msg: 'declined',
    service: 'checkout',
    time: 'yesterday',
    ...where,
    host: 'pod-9',
  });
  assert.deepEqual(read('level=warn status=503 route=/pay'), {
    timestamp: '2026-10-30T12:00:00.123Z',
    level: 'warn',
    status: 503,
    route: '/pay',
    message: 'level=warn status=503 route=/pay',
    service: 'app',
    ...where,
  });
  const nested = read('{"service":{"name":"cart"},"message":"hi"}');
  assert.deepEqual(nested.service, { name: 'cart' });
  // A stack stays whole, and its first line says the level.
  const stack = read('2026-10-30 12:00:00 ERROR Payment failed\n\tat Shop.pay(Shop.java:42)');
  assert.equal(stack.level, 'error');
  assert.equal(stack.message, '2026-10-30 12:00:00 ERROR Payment failed\n\tat Shop.pay(Shop.java:42)');
  const access = read('10.0.0.1 - - [30/Oct/2026:12:00:00 +0000] "GET /pay HTTP/1.1" 502 12 "-" "curl/8"');
  assert.equal(access.level, 'error');
  assert.equal(access.status, 502);
  assert.equal(read('{broken').message, '{broken');
});

test('a search reads the chosen indexes, counts every match when cut short, and keeps those Logline would', async () => {
  const lines = [
    '{"level":"error","msg":"card declined","status":500}',
    '{"level":"info","error":null,"msg":"paid"}',
    '2026-10-30 12:00:02 ERROR card declined twice',
    '10.0.0.1 - - [30/Oct/2026:12:00:03 +0000] "GET /pay HTTP/1.1" 502 12 "-" "curl/8"',
    '{"severity":"ERROR","msg":"no level"}',
    'just text',
  ];
  const events = lines.map((raw, i) => ({ timeMs: CONTRACT_START + i * 1000, raw, index: i === 5 ? 'other' : 'web' }));
  await withSplunk(
    { events, user: 'reader', password: 'pw' },
    { user: 'reader', indexes: ['web'] },
    async (splunk, fake) => {
      const range = { fromMs: CONTRACT_START, toMs: CONTRACT_START + 60000, order: 'desc' as const };
      const all = await splunk.fetchLogs({ query: '', limit: 100, ...range });
      assert.equal(all.records.length, 5);
      assert.equal(all.statement, 'search index=web');
      const errors = await splunk.fetchLogs({ query: 'level:error', limit: 100, ...range });
      assert.deepEqual(
        errors.records.map(({ timeMs }) => (timeMs! - CONTRACT_START) / 1000),
        [4, 3, 2, 0],
        'by field, by the level a text log starts with, and by an access log’s status',
      );
      const cut = await splunk.fetchLogs({ query: '', limit: 2, countTotal: true, ...range });
      assert.deepEqual([cut.records.length, cut.total], [2, 5]);
      // Whatever Splunk leaves out, Logline would have left out too.
      for (const query of [
        'declined',
        '"card declined"',
        '-declined',
        '-"card declined"',
        'level:error',
        '-level:error',
        'status:5xx',
        'status:>=500',
        'level:error OR paid',
        'service:app',
        '-service:app',
        'exists:severity',
        '-exists:severity',
        'exists:status',
        '-exists:msg',
        '-exists:status',
        'msg:card*',
        'host:WEB',
      ]) {
        const filter = parseQuery(query);
        const wanted = all.records.filter(({ line }) =>
          matchesQuery(parseLogLine(line, 'remote', 1, new Date()), filter, CONTRACT_START),
        );
        const got = new Set((await splunk.fetchLogs({ query, limit: 100, ...range })).records.map(({ line }) => line));
        for (const { line } of wanted) assert.ok(got.has(line), `${query} finds ${line}`);
      }
      const sent = new URLSearchParams(fake.requests[0].text);
      assert.equal(sent.get('earliest_time'), (CONTRACT_START / 1000).toFixed(3));
      assert.equal(sent.get('latest_time'), ((CONTRACT_START + 60001) / 1000).toFixed(3));
      assert.equal(sent.get('output_mode'), 'json');
    },
  );
});

test('services are those of the newest logs, by how many they logged', async () => {
  const events = asEvents(
    ['cart', 'api', 'api'].map((service, i) => ({
      timeMs: CONTRACT_START + i,
      level: 'info',
      message: 'hi',
      service,
      traceId: 't',
    })),
  );
  events.push({ timeMs: CONTRACT_START, raw: 'plain', sourcetype: 'syslog' });
  await withSplunk({ events }, {}, async (splunk) => {
    const services = await splunk.services(CONTRACT_START, CONTRACT_START + 1000);
    assert.equal(services[0].name, 'api');
    assert.deepEqual(services.map(({ name }) => name).sort(), ['api', 'cart', 'syslog']);
  });
});

test('a test says which Splunk answered, and an old one is searched through its first API', async () => {
  await withSplunk({ password: TOKEN }, {}, async (splunk, fake) => {
    assert.equal(await splunk.test(), `Splunk 9.4.1 · ${new URL(fake.url).host}`);
  });
  await withSplunk({ old: true, events: [{ timeMs: CONTRACT_START, raw: 'x' }] }, {}, async (splunk, fake) => {
    const request = { query: '', fromMs: CONTRACT_START, toMs: CONTRACT_START, limit: 5, order: 'desc' as const };
    assert.equal((await splunk.fetchLogs(request)).records.length, 1);
    await splunk.fetchLogs(request);
    assert.deepEqual(
      fake.requests.map(({ path }) => path.includes('/v2/')),
      [true, false, false],
      'the newer API is tried once',
    );
  });
});

test('a failure says what is wrong in Splunk’s own words, and what to do', async () => {
  const request = { query: '', fromMs: CONTRACT_START, toMs: CONTRACT_START + 1000, limit: 5, order: 'desc' as const };
  await withSplunk({ password: TOKEN }, {}, async (splunk, fake) => {
    const wrong = new SplunkConnector(connection(fake.url), 'wrong', () => 5000);
    await assert.rejects(wrong.test(), {
      message: 'Splunk refused the credentials (401: call not properly authenticated).',
    });
    await assert.rejects(
      splunk.fetchLogs({ ...request, native: '(a' }),
      /Splunk could not run the search: .*unbalanced/,
    );
    fake.state.messages.push({ type: 'FATAL', text: 'Search quota reached for this role' });
    await assert.rejects(splunk.fetchLogs(request), (error: Error & { retryAfterMs?: number }) => {
      assert.match(error.message, /as many searches as it allows: Search quota/);
      return error.retryAfterMs! > 0;
    });
    fake.state.messages.push({ type: 'ERROR', text: 'Lookup table is empty' });
    await assert.rejects(splunk.fetchLogs(request), {
      message: 'Splunk could not run the search: Lookup table is empty',
    });
    // The web app's port answers everything with a page.
    const web = new SplunkConnector(connection(`${fake.url}/web`), TOKEN, () => 5000);
    await assert.rejects(web.test(), /web page, not the Splunk API.*8089/);
  });
  // Logs that arrived before a failure are kept.
  await withSplunk({ events: [{ timeMs: CONTRACT_START, raw: 'x' }] }, {}, async (splunk, fake) => {
    fake.state.messages.push({ type: 'WARN', text: 'Search results may be incomplete: peer idx-2 is down' });
    const result = await splunk.fetchLogs(request);
    assert.equal(result.records.length, 1);
    assert.match(result.partial ?? '', /idx-2 is down/);
  });
  const failing =
    (cause: string): Fetch =>
    async () => {
      throw new TypeError('fetch failed', { cause: new Error(cause) });
    };
  const reach = (url: string, cause: string) =>
    new SplunkConnector(connection(url), TOKEN, () => 5000, failing(cause)).test();
  await assert.rejects(
    reach('https://localhost:8089', 'self-signed certificate in certificate chain'),
    /computer trusts/,
  );
  await assert.rejects(reach('https://acme.splunkcloud.com:8089', 'connect ETIMEDOUT'), /allows your network/);
  await assert.rejects(reach('https://splunk.acme.dev:8089', 'connect ECONNREFUSED'), {
    message: 'Could not reach Splunk at https://splunk.acme.dev:8089: connect ECONNREFUSED',
  });
  for (const [status, message] of [
    [403, 'This Splunk user may not run searches (403: no).'],
    [500, 'Splunk answered 500: no.'],
  ] as const) {
    const refusing = new SplunkConnector(
      connection('https://x.dev'),
      '',
      () => 5000,
      async () => new Response('no', { status }),
    );
    await assert.rejects(refusing.fetchLogs(request), { message });
  }
  const slow = new SplunkConnector(
    connection('https://x.dev'),
    '',
    () => 5000,
    async () => new Response('', { status: 429, headers: { 'retry-after': '7' } }),
  );
  await assert.rejects(
    slow.fetchLogs(request),
    (error: Error & { retryAfterMs?: number }) => error.retryAfterMs === 7000,
  );
});
