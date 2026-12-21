import assert from 'node:assert/strict';
import test from 'node:test';
import { formatLabel, parseLogLine } from './log-event';
import { compileParsers } from './text-parsers';
import { LogStore } from './log-store';
import { dateTime, matchTextFormat } from './text-formats';

// Noon on 20 December in this machine's zone, so times without a zone read the same everywhere.
const receivedAt = new Date(2026, 11, 20, 12, 0, 0);
const local = (h: number, m: number, s: number, ms = 0, day = 20) => new Date(2026, 11, day, h, m, s, ms).getTime();
const parse = (line: string, stream = 'terminal') => parseLogLine(line, stream, 1, receivedAt);

test('combined access logs become requests with a time, a level by status, and fields', () => {
  const event = parse(
    '203.0.113.9 - frank [20/Dec/2026:10:01:02 +0000] "GET /orders?page=2 HTTP/1.1" 503 2326 "https://shop.test/" "curl/8.4.0"',
  );
  assert.equal(event.level, 'error');
  assert.equal(event.timestampMs, Date.parse('2026-12-20T10:01:02Z'));
  assert.equal(event.message, '"GET /orders?page=2 HTTP/1.1" 503 2326 "https://shop.test/" "curl/8.4.0"');
  assert.deepEqual(event.fields, {
    clientIp: '203.0.113.9',
    user: 'frank',
    method: 'GET',
    path: '/orders?page=2',
    status: 503,
    protocol: 'HTTP/1.1',
    bytes: 2326,
    referrer: 'https://shop.test/',
    userAgent: 'curl/8.4.0',
  });
  assert.equal(event.isJson, false);
  assert.match(event.raw!, /^203\.0\.113\.9/);
});

test('common access logs, Python http.server, and Django runserver lines are read too', () => {
  const common = parse('127.0.0.1 - - [20/Dec/2026:10:01:02 -0700] "POST /login HTTP/1.0" 404 -');
  assert.equal(common.level, 'warn');
  assert.equal(common.timestampMs, Date.parse('2026-12-20T10:01:02-07:00'));
  assert.deepEqual(common.fields, {
    clientIp: '127.0.0.1',
    method: 'POST',
    path: '/login',
    status: 404,
    protocol: 'HTTP/1.0',
  });

  const python = parse('127.0.0.1 - - [20/Dec/2026 10:01:02] "GET / HTTP/1.1" 200 -');
  assert.equal(python.timestampMs, local(10, 1, 2));
  assert.equal(python.level, 'info');

  const django = parse('[20/Dec/2026 10:01:02] "GET /api/items HTTP/1.1" 200 1234');
  assert.equal(django.timestampMs, local(10, 1, 2));
  assert.equal(django.message, '"GET /api/items HTTP/1.1" 200 1234');
  assert.deepEqual(django.fields, {
    method: 'GET',
    path: '/api/items',
    status: 200,
    protocol: 'HTTP/1.1',
    bytes: 1234,
  });
});

test('a timestamp, level, and logger at the start of a line become the event time, level, and fields', () => {
  const cases: [string, number, string, Record<string, string | number>, string][] = [
    // Python's logging with dashes between its parts.
    [
      '2026-12-20 10:01:02,114 - app.orders - INFO - Order 8812 shipped',
      local(10, 1, 2, 114),
      'info',
      { logger: 'app.orders' },
      'Order 8812 shipped',
    ],
    // Logback and Log4j with the thread first.
    [
      '2026-12-20 10:01:02.114 [main] WARN  com.example.App - Pool exhausted',
      local(10, 1, 2, 114),
      'warn',
      { thread: 'main', logger: 'com.example.App' },
      'Pool exhausted',
    ],
    // A logger name after the level, with a colon.
    [
      '2026-12-20T10:01:02.114Z ERROR app.db: connection refused',
      Date.parse('2026-12-20T10:01:02.114Z'),
      'error',
      { logger: 'app.db' },
      'connection refused',
    ],
    // Bracketed levels, in any case, and a zone after a space.
    [
      '2026-12-20 10:01:02.114 +01:00 [INF] Now listening',
      Date.parse('2026-12-20T10:01:02.114+01:00'),
      'info',
      {},
      'Now listening',
    ],
    ['[2026-12-20T10:01:02] [warning] disk at 91%', local(10, 1, 2), 'warn', {}, 'disk at 91%'],
    // A framework's environment before the level.
    [
      '[2026-12-20 10:01:02] local.ERROR: Undefined variable $user',
      local(10, 1, 2),
      'error',
      { environment: 'local' },
      'Undefined variable $user',
    ],
    // No level: the time alone, as Go's standard logger writes it.
    ['2026/12/20 10:01:02 listening on :8080', local(10, 1, 2), 'unclassified', {}, 'listening on :8080'],
  ];
  for (const [line, time, level, fields, message] of cases) {
    const event = parse(line);
    assert.equal(event.timestampMs, time, line);
    assert.equal(event.level, level, line);
    assert.deepEqual(event.fields, fields, line);
    assert.equal(event.message, message, line);
  }
});

test('Spring Boot lines give their process, application, thread, and logger', () => {
  const current = parse(
    '2026-12-20T10:01:02.114+00:00  INFO 12345 --- [orders] [           main] c.e.orders.Application   : Started Application in 2.1 seconds',
  );
  assert.equal(current.level, 'info');
  assert.equal(current.timestampMs, Date.parse('2026-12-20T10:01:02.114Z'));
  assert.equal(current.message, 'Started Application in 2.1 seconds');
  assert.deepEqual(current.fields, { pid: 12345, service: 'orders', thread: 'main', logger: 'c.e.orders.Application' });

  const older = parse(
    '2026-12-20 10:01:02.114 ERROR 12345 --- [nio-8080-exec-1] o.a.c.c.C.[.[.[/].[dispatcherServlet] : Servlet failed',
  );
  assert.equal(older.level, 'error');
  assert.deepEqual(older.fields, {
    pid: 12345,
    thread: 'nio-8080-exec-1',
    logger: 'o.a.c.c.C.[.[.[/].[dispatcherServlet]',
  });
});

test('times of day are read on the day the line arrived, or the day before when that would be later', () => {
  const logback = parse('10:01:02.114 [main] INFO  com.example.App - Started');
  assert.equal(logback.timestampMs, local(10, 1, 2, 114));
  assert.deepEqual(logback.fields, { thread: 'main', logger: 'com.example.App' });
  assert.equal(logback.message, 'Started');

  const serilog = parse('[10:01:02 WRN] Retrying in 5 s');
  assert.equal(serilog.level, 'warn');
  assert.equal(serilog.timestampMs, local(10, 1, 2));
  assert.equal(serilog.message, 'Retrying in 5 s');

  const vite = parse('10:01:02 PM [vite] hmr update /src/App.tsx');
  assert.equal(vite.timestampMs, local(22, 1, 2, 0, 19), 'ten at night, read at noon, was yesterday');
  assert.deepEqual(vite.fields, { logger: 'vite' });
  assert.equal(vite.message, 'hmr update /src/App.tsx');
});

test('uvicorn and Python default lines give their level, and an access line its request', () => {
  const started = parse('INFO:     Started server process [4242]', 'stderr');
  assert.equal(started.level, 'info', 'a level in the line wins over the stream');
  assert.equal(started.message, 'Started server process [4242]');

  const access = parse('INFO:     127.0.0.1:52341 - "GET /items/5 HTTP/1.1" 500 Internal Server Error');
  assert.equal(access.level, 'info');
  assert.deepEqual(access.fields, { clientIp: '127.0.0.1', method: 'GET', path: '/items/5', status: 500 });

  const root = parse('WARNING:root:cache is cold');
  assert.equal(root.level, 'warn');
  assert.deepEqual(root.fields, { logger: 'root' });
  assert.equal(root.message, 'cache is cold');
});

test('Express and Next.js request lines give their method, path, status, duration, and size', () => {
  assert.deepEqual(parse('GET /api/users 200 12.345 ms - 1234').fields, {
    method: 'GET',
    path: '/api/users',
    status: 200,
    durationMs: 12.345,
    bytes: 1234,
  });
  assert.deepEqual(parse('POST /api/orders 201 512 - 3.5 ms').fields, {
    method: 'POST',
    path: '/api/orders',
    status: 201,
    durationMs: 3.5,
    bytes: 512,
  });
  const next = parse(' GET /dashboard 500 in 1245ms');
  assert.equal(next.level, 'error');
  assert.equal(next.message, 'GET /dashboard 500 in 1245ms', 'a request line is already its own summary');
  assert.deepEqual(next.fields, { method: 'GET', path: '/dashboard', status: 500, durationMs: 1245 });
});

test('Ruby Logger and Rails lines give their process, request id, and request', () => {
  const id = '0b5a7c2e-1d2f-4a3b-9c8d-7e6f5a4b3c2d';
  const started = parse(
    `I, [2026-12-20T10:01:02.114567 #1234]  INFO -- : [${id}] Started GET "/orders/7" for 127.0.0.1 at 2026-12-20 10:01:02 +0000`,
  );
  assert.equal(started.level, 'info');
  assert.equal(started.timestampMs, local(10, 1, 2, 114));
  assert.equal(started.message, 'Started GET "/orders/7" for 127.0.0.1 at 2026-12-20 10:01:02 +0000');
  assert.deepEqual(started.fields, {
    pid: 1234,
    requestId: id,
    method: 'GET',
    path: '/orders/7',
    clientIp: '127.0.0.1',
  });

  const completed = parse(
    `E, [2026-12-20T10:01:03.000000 #1234] ERROR -- app: Completed 500 Internal Server Error in 87ms`,
  );
  assert.equal(completed.level, 'error');
  assert.deepEqual(completed.fields, { pid: 1234, logger: 'app', status: 500, durationMs: 87 });

  // Without Ruby's prefix, Rails' own lines still give their request.
  assert.deepEqual(parse('Completed 200 OK in 12ms (Views: 3.1ms | ActiveRecord: 2.0ms)').fields, {
    status: 200,
    durationMs: 12,
  });
});

test('syslog lines give their host, program, and process, in this year or the last', () => {
  const event = parse('Dec 20 10:01:02 web-1 nginx[812]: worker process exited');
  assert.equal(event.timestampMs, local(10, 1, 2));
  assert.equal(event.message, 'worker process exited');
  assert.deepEqual(event.fields, { host: 'web-1', service: 'nginx', pid: 812 });
  const january = matchTextFormat('Dec 31 23:00:00 web-1 cron: ran', new Date(2027, 0, 1, 1));
  assert.equal(january?.timeMs, new Date(2026, 11, 31, 23).getTime());
});

test('ASP.NET Core console logs take their message from the indented line under the header', () => {
  const event = parse('info: Microsoft.Hosting.Lifetime[14]\n      Now listening on: http://localhost:5000');
  assert.equal(event.level, 'info');
  assert.equal(event.message, 'Now listening on: http://localhost:5000');
  assert.deepEqual(event.fields, { category: 'Microsoft.Hosting.Lifetime', eventId: 14 });
  const failure = parse(
    'fail: Microsoft.AspNetCore.Server.Kestrel[13]\n      Connection id "0HN1" request failed\n      System.InvalidOperationException: boom',
  );
  assert.equal(failure.level, 'error');
  assert.equal(failure.message, 'Connection id "0HN1" request failed');
  assert.equal(parse('warn: App.Startup[0]').message, 'App.Startup', 'a header alone keeps its category');
});

test('prose, JSON, and logfmt are left as they were', () => {
  for (const line of [
    'Compiled successfully in 2.1s',
    'Error connecting to the database',
    '12 files changed',
    'info something happened',
    'GET is a method',
    'Server listening at http://localhost:3000',
    '[nodemon] restarting due to changes...',
  ]) {
    assert.equal(matchTextFormat(line, receivedAt), undefined, line);
    assert.deepEqual(parse(line).fields, {}, line);
  }
  // A lower-case word after a time is prose, not a level.
  const prose = parse('2026-12-20 10:01:02 error connecting to db');
  assert.equal(prose.message, 'error connecting to db');
  assert.deepEqual(prose.fields, {});
  assert.deepEqual(parse('{"level":"info","msg":"ok","status":200}').fields, { status: 200 });
  assert.deepEqual(parse('level=warn msg=slow durationMs=3').fields, { durationMs: 3 });
});

test('fields from a known format are searchable and the level filter sees them', () => {
  const store = new LogStore();
  store.add(parse('127.0.0.1 - - [20/Dec/2026:10:01:02 +0000] "GET /a HTTP/1.1" 200 12'));
  store.add({ ...parse('127.0.0.1 - - [20/Dec/2026:10:01:03 +0000] "GET /b HTTP/1.1" 502 12'), id: 2 });
  assert.deepEqual(
    store.page({ query: 'status:5xx path:/b' }).events.map((event) => event.id),
    [2],
  );
  assert.deepEqual(
    store.page({ levels: ['error'] }).events.map((event) => event.id),
    [2],
  );
});

test('dates as loggers print them are read with or without a zone and fraction', () => {
  assert.equal(dateTime('2026-12-20T10:01:02Z'), Date.parse('2026-12-20T10:01:02Z'));
  assert.equal(dateTime('2026-12-20 10:01:02,5'), local(10, 1, 2, 500));
  assert.equal(dateTime('2026-12-20 10:01:02.123456789 -0500'), Date.parse('2026-12-20T10:01:02.123-05:00'));
  assert.equal(dateTime('2026-13-45 10:01:02'), undefined);
  assert.equal(dateTime('yesterday'), undefined);
});

test('the inspector names the format a line was read from, or none for JSON and prose', () => {
  assert.equal(formatLabel('127.0.0.1 - - [20/Dec/2026:10:01:02 +0000] "GET / HTTP/1.1" 200 1'), 'Access log');
  assert.equal(formatLabel('info: App[1]\n      started'), 'ASP.NET Core console');
  assert.equal(formatLabel('level=info msg=ok'), 'logfmt');
  assert.equal(formatLabel('{"msg":"ok"}'), undefined);
  assert.equal(formatLabel('hello there'), undefined);
  const { parsers } = compileParsers([{ name: 'mine', pattern: '^(?<word>hello) ' }]);
  assert.equal(formatLabel('hello there', parsers), 'Parsing rule "mine"');
});

test('a long line is read for its format in a bounded time, and keeps its whole message', () => {
  const started = performance.now();
  for (const line of [
    `2026-12-20 10:01:02 INFO 1 --- [${' '.repeat(60_000)}x`,
    `2026-12-20 10:01:02${' '.repeat(60_000)}\u2028`,
    `INFO [${' '.repeat(60_000)}x`,
  ])
    parse(line);
  assert.ok(performance.now() - started < 1000, 'no expression runs over the whole line');
  const long = matchTextFormat(`2026-12-20 10:01:02 ERROR ${'ab '.repeat(5000)}end`, receivedAt)!;
  assert.equal(long.level, 'error');
  assert.equal(long.message, `${'ab '.repeat(5000)}end`);
});

test('an elapsed time at the start of a line is not a time of day', () => {
  const build = parse('00:00:12 Compiling module');
  assert.equal(build.timestampMs, receivedAt.getTime());
  assert.equal(build.message, '00:00:12 Compiling module');
  assert.equal(parse('11:59:58 listening on :8080').timestampMs, local(11, 59, 58), 'close to its arrival, it is one');
  assert.equal(parse('10:01:02 ERROR failed').timestampMs, local(10, 1, 2), 'as is one with a level');
});
