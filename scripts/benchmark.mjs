// Performance benchmarks for the extension host's hot paths.
//
//   node --expose-gc scripts/benchmark.mjs                 print a table for this build
//   node --expose-gc scripts/benchmark.mjs --root <dir>    measure the build in <dir>/out
//   node --expose-gc scripts/benchmark.mjs --json <file>   also write the results as JSON
//   node --expose-gc scripts/benchmark.mjs --only a,b      measure only these cases
//   node scripts/benchmark.mjs --list                      print the cases, in order, as JSON: [{ name, weight }]
//
// scripts/perf-compare.mjs runs this against two builds on the same machine and fails on regressions.
// Each case is independent: one that cannot load in an older build is reported as unavailable.
import assert from 'node:assert/strict';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({
  options: {
    root: { type: 'string', default: '.' },
    json: { type: 'string' },
    only: { type: 'string' },
    list: { type: 'boolean', default: false },
  },
});
const root = path.resolve(args.root);
const only = args.only ? new Set(args.only.split(',')) : undefined;
// core/ and vscode/ modules sit in feature folders (core/query/query.js). Builds from before that change keep them flat
// (core/query.js), and CI runs this script against them, so a missing file falls back to the flat path. Remove the
// fallback once .github/performance-baseline points past the change.
const flat = (module) => module.replace(/^(core|vscode)\/[a-z]+\/(?=[^/]+$)/, '$1/');
const load = (module) => {
  const built = path.join(root, 'out', module);
  return import(pathToFileURL(existsSync(built) ? built : path.join(root, 'out', flat(module))).href);
};
const gc = globalThis.gc ?? (() => {});

const RETAINED = 50000;
const receivedAt = new Date('2026-09-14T12:00:00Z');
// A credential-shaped value, built at runtime: secret-shaped literals are refused by push protection.
const bearer = ['Bearer', 'synthetic'.repeat(3)].join(' ');
const line = (id) =>
  JSON.stringify({
    level: id % 50 ? 'info' : 'error',
    message: `request ${id}`,
    service: 'api',
    status: id % 50 ? 200 : 500,
    durationMs: id % 200,
    token: 'synthetic-secret',
    requestId: `req-${id}`,
    traceId: (id % 100).toString(16).padStart(32, '0'),
  });

/**
 * Time one operation: warm it up, repeat it in batches of at least 10 ms so fast operations are measurable,
 * and return the median time per operation over the batches.
 */
function time(operation) {
  const warmUntil = performance.now() + 50;
  let calls = 0;
  while (calls < 3 || performance.now() < warmUntil) {
    operation();
    calls++;
  }
  let start = performance.now();
  operation();
  const single = Math.max(performance.now() - start, 0.001);
  const perBatch = Math.max(1, Math.ceil(10 / single));
  const batches = Math.max(5, Math.min(15, Math.floor(1000 / (single * perBatch))));
  const samples = [];
  for (let batch = 0; batch < batches; batch++) {
    start = performance.now();
    for (let i = 0; i < perBatch; i++) operation();
    samples.push((performance.now() - start) / perBatch);
  }
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)];
}

// How long each case takes to run in its own process, less the process's startup, in units of about 100 ms on a laptop;
// a case not listed weighs 1. perf-compare.mjs uses these to split the cases evenly across CI's shards, so update them
// when a case gets much slower or faster to run (not to measure): time `--only <case>` against `--only heap`.
const WEIGHTS = {
  usage: 11,
  'regex-literal': 9,
  'regex-native': 6,
  analysis: 5,
  'analysis-expanded': 5,
  'analysis-zoomed': 4,
  'analysis-operations': 4,
  'analysis-contrast': 4,
  'analysis-series': 5,
  'elastic-logs': 4,
  'gcp-logs': 4,
  'azure-logs': 4,
  sort: 4,
  'agent-search': 4,
  'agent-analyze': 4,
  'service-map-search': 4,
  'datadog-logs': 3,
  'cloudwatch-logs': 3,
  'loki-logs': 3,
  'splunk-logs': 3,
  'ci-logs': 3,
  'sites-shared': 3,
  copy: 3,
  traces: 3,
  requests: 3,
  stream: 3,
  'remote-rows': 2,
  'remote-sql': 2,
  'ai-calls': 2,
  sites: 2,
  page: 2,
  query: 2,
  'suggest-live': 2,
  snapshot: 2,
  'snapshot-highlight': 2,
};

const results = {};
const cases = [];
/** A timed case: `prepare` loads modules and builds fixtures, and returns the operation to time. */
const timed = (name, label, prepare, options = {}) =>
  cases.push({ name, label, unit: 'ms', prepare, measure: time, ...options });
/** A size case: `measure` returns a deterministic quantity, such as bytes sent or memory retained. */
const sized = (name, label, unit, measure, options = {}) =>
  cases.push({ name, label, unit, prepare: async () => measure, measure: (value) => value(), ...options });

/** The shared fixture: 50,000 parsed events retained in a store. */
let fixture;
async function retained() {
  if (fixture) return fixture;
  const { LogStore } = await load('core/log-store.js');
  const { parseLogLine } = await load('core/log-event.js');
  gc();
  gc();
  const heapBefore = process.memoryUsage().heapUsed;
  const store = new LogStore(RETAINED, 100 * 1024 * 1024);
  for (let id = 1; id <= RETAINED; id++) {
    const event = parseLogLine(line(id), 'stdout', id, receivedAt);
    event.serverId = 'api';
    store.add(event);
  }
  gc();
  gc();
  const heap = process.memoryUsage().heapUsed - heapBefore;
  assert.equal(store.size, RETAINED);
  fixture = { store, heap, parseLogLine, next: RETAINED };
  return fixture;
}

async function snapshotSources() {
  const { store } = await retained();
  const { SessionRegistry } = await load('capture/session-registry.js');
  const { RuntimeState } = await load('capture/runtime-state.js');
  const { buildSnapshot } = await load('vscode/snapshot.js');
  const sources = {
    store,
    config: { get: (_key, fallback) => fallback },
    registry: new SessionRegistry(),
    state: new RuntimeState(() => {}),
    ingestion: { sequence: fixture.next },
    persistence: { persistDropped: 0 },
    searches: { savedSearches: () => [] },
    running: true,
    guideStatus: { version: '', unread: false },
    agentAccess: { status: () => ({ active: false, sources: [] }) },
  };
  return { sources, buildSnapshot };
}

function addEvents(count) {
  const { store, parseLogLine } = fixture;
  for (let i = 0; i < count; i++) {
    const id = ++fixture.next;
    const event = parseLogLine(
      JSON.stringify({ level: 'info', message: 'tick', durationMs: id % 200 }),
      'stdout',
      id,
      receivedAt,
    );
    event.serverId = 'api';
    store.add(event);
  }
}

// Memory first: the heap the fixture retains is measured before any other case has run, so what other cases
// leave behind (compiled code, caches awaiting collection) cannot change it.
sized('heap', 'Heap retained by 50,000 events', 'MiB', async () => (await retained()).heap / 1048576);
sized('estimate', 'Retention estimate for 50,000 events', 'MiB', async () => (await retained()).store.bytes / 1048576);

// Ingestion: what every captured line costs.
timed('ingest', 'Parse and retain 10,000 JSON lines', async () => {
  const { LogStore } = await load('core/log-store.js');
  const { parseLogLine } = await load('core/log-event.js');
  const lines = Array.from({ length: 10000 }, (_, i) => line(i + 1));
  return () => {
    const store = new LogStore(10000, 100 * 1024 * 1024);
    for (let i = 0; i < lines.length; i++) {
      const event = parseLogLine(lines[i], 'stdout', i + 1, receivedAt);
      event.serverId = 'api';
      store.add(event);
    }
  };
});
timed('ingest-text', 'Parse 10,000 plain-text lines, half in formats Logline knows', async () => {
  const { parseLogLine } = await load('core/log-event.js');
  const shapes = [
    (i) =>
      `127.0.0.1 - - [14/Sep/2026:12:00:${String(i % 60).padStart(2, '0')} +0000] "GET /api/${i} HTTP/1.1" 200 ${i}`,
    (i) => `2026-09-14 12:00:00,${String(i % 1000).padStart(3, '0')} - app.orders - INFO - order ${i} shipped`,
    (i) => `GET /api/items/${i} 200 ${i % 90}.5 ms - ${i}`,
    (i) => `[12:00:00 WRN] retry ${i} of 5`,
    (i) => `INFO:     127.0.0.1:5${i % 1000} - "GET /items/${i} HTTP/1.1" 200 OK`,
    (i) => `Compiled module ${i} in ${i % 90} ms`,
    (i) => `webpack ${i} built in ${i % 90} ms`,
    (i) => `Server listening at http://localhost:${i}`,
    (i) => `${i} files changed`,
    (i) => `[nodemon] restarting due to changes in ${i}`,
  ];
  const lines = Array.from({ length: 10000 }, (_, i) => shapes[i % shapes.length](i));
  return () => {
    for (let i = 0; i < lines.length; i++) parseLogLine(lines[i], 'terminal', i + 1, receivedAt);
  };
});
timed('ingest-rules', 'Parse 10,000 plain-text lines with a parsing rule, nine in ten matching', async () => {
  const { parseLogLine } = await load('core/log-event.js');
  const { compileParsers } = await load('core/text-parsers.js');
  const { parsers } = compileParsers([
    {
      name: 'orders',
      pattern:
        '^(?<time>\\S+ \\S+) (?<level>\\w+)\\s+\\[(?<thread>[^\\]]+)\\] (?<logger>\\S+) - (?<message>.*?)(?: in (?<durationMs>\\d+) ms)?$',
    },
  ]);
  const lines = Array.from({ length: 10000 }, (_, i) =>
    i % 10
      ? `2026-09-14 12:00:00,${String(i % 1000).padStart(3, '0')} INFO  [worker-${i % 8}] OrderService - Order ${i} shipped in ${i % 300} ms`
      : `Compiled module ${i} in ${i % 90} ms`,
  );
  return () => {
    for (let i = 0; i < lines.length; i++) parseLogLine(lines[i], 'terminal', i + 1, receivedAt, parsers);
  };
});
timed('frame', 'Frame 10,000 lines with stack traces and Compose prefixes', async () => {
  const { LinePipeline } = await load('capture/line-pipeline.js');
  const lines = Array.from({ length: 10000 }, (_, i) =>
    i % 10 === 9 ? `api-1  |     at handler (/srv/app.js:${i}:5)` : `api-1  | {"level":"info","msg":"request ${i}"}`,
  );
  return () => {
    let count = 0;
    const pipeline = new LinePipeline(() => count++, { join: true, containers: true, limit: 65536 });
    for (const text of lines) pipeline.write(text, false);
    pipeline.end();
  };
});
timed('pipe', 'Take 10,000 lines piped into the logline command', async () => {
  const { PipeCapture } = await load('capture/pipe-capture.js');
  const { Ingestion } = await load('capture/ingestion.js');
  const { RuntimeState } = await load('capture/runtime-state.js');
  const { SessionRegistry } = await load('capture/session-registry.js');
  const { LogStore } = await load('core/log-store.js');
  const { PIPE_DATA, PipeFrames, pipeHeader } = await load('protocol/pipe.js');
  const text = Buffer.from(
    Array.from({ length: 10000 }, (_, i) =>
      i % 10 ? `{"level":"info","msg":"request ${i}"}\n` : `Compiled module ${i} in ${i % 90} ms\n`,
    ).join(''),
  );
  // Output arrives in frames of about 4 KiB, each cut in two by the socket.
  const chunks = [];
  for (let at = 0; at < text.length; at += 4096) {
    const output = text.subarray(at, at + 4096);
    const frame = Buffer.concat([pipeHeader(PIPE_DATA, output.length), output]);
    chunks.push(frame.subarray(0, 1000), frame.subarray(1000));
  }
  return () => {
    const store = new LogStore(50000, 100 * 1024 * 1024);
    const capture = new PipeCapture(
      { get: (_key, fallback) => fallback },
      new SessionRegistry(),
      new Ingestion(store, () => {}),
      new RuntimeState(() => {}),
    );
    const run = capture.open({ name: 'api' }, () => {});
    const frames = new PipeFrames({ data: (chunk) => run.write(chunk), dropped() {}, end() {} });
    for (const chunk of chunks) frames.write(chunk);
    run.end('ended');
  };
});
timed('frame-followed', 'Frame 5,000 docker logs and 5,000 kubectl logs lines of followed containers', async () => {
  const { LinePipeline } = await load('capture/line-pipeline.js');
  const { dockerFollowCommand } = await load('core/docker.js');
  const { splitContainerPrefix } = await load('core/container-prefix.js');
  const { split } = dockerFollowCommand({ id: 'a'.repeat(64), name: 'api', image: '', status: '' });
  const lines = Array.from({ length: 5000 }, (_, i) =>
    i % 10 === 9
      ? `2026-09-14T12:00:00.123456789Z     at handler (/srv/app.js:${i}:5)`
      : `2026-09-14T12:00:00.123456789Z {"level":"info","msg":"request ${i}"}`,
  );
  return () => {
    let count = 0;
    for (const [framing, prefix] of [
      [split, ''],
      [splitContainerPrefix, '[pod/api-7d9f8/api] '],
    ]) {
      const options = { join: true, containers: true, split: framing, limit: 65536 };
      const pipeline = new LinePipeline(() => count++, options);
      for (const text of lines) pipeline.write(prefix + text, false);
      pipeline.end();
    }
  };
});
timed('otlp', 'Read an OTLP/JSON request of 2,000 log records', async () => {
  const { readLogs } = await load('core/otel/otlp.js');
  const request = {
    resourceLogs: [
      {
        resource: { attributes: [{ key: 'service.name', value: { stringValue: 'api' } }] },
        scopeLogs: [
          {
            logRecords: Array.from({ length: 2000 }, (_, i) => ({
              timeUnixNano: String(1_700_000_000_000_000_000n + BigInt(i)),
              severityNumber: 9,
              body: { stringValue: `request ${i}` },
              attributes: [{ key: 'http.route', value: { stringValue: '/orders/:id' } }],
              traceId: i.toString(16).padStart(32, '0'),
            })),
          },
        ],
      },
    ],
  };
  return () => readLogs(request, 0);
});
// Browser capture: what a busy page costs as its console calls and requests become log lines.
timed('browser', 'Turn 1,000 console calls and 1,000 requests of a browser into log lines', async () => {
  const { consoleRecord, RequestTracker } = await load('core/browser-events.js');
  const calls = Array.from({ length: 1000 }, (_, i) => ({
    type: i % 10 ? 'log' : 'error',
    args: [
      { type: 'string', value: 'order %s took %dms' },
      { type: 'string', value: `ord_${i}` },
      { type: 'number', value: i % 300 },
      { type: 'object', preview: { properties: [{ name: 'items', type: 'number', value: '3' }] } },
    ],
    timestamp: 1_700_000_000_000 + i,
    stackTrace: { callFrames: [{ url: 'http://localhost:5173/src/orders.ts', lineNumber: i % 200 }] },
  }));
  const requests = Array.from({ length: 1000 }, (_, i) => [
    {
      requestId: String(i),
      request: { url: `http://localhost:4000/api/orders/${i}?page=2`, method: 'GET', headers: { Accept: '*/*' } },
      timestamp: 100 + i,
      wallTime: 1_700_000_000 + i,
      type: 'Fetch',
    },
    {
      requestId: String(i),
      timestamp: 100.02 + i,
      response: { status: i % 20 ? 200 : 500, mimeType: 'application/json' },
    },
    { requestId: String(i), timestamp: 100.03 + i, encodedDataLength: 512 },
  ]);
  return () => {
    const tracker = new RequestTracker(() => 'api');
    let bytes = 0;
    for (const call of calls) bytes += JSON.stringify(consoleRecord(call, 0)).length;
    for (const [sent, answered, finished] of requests) {
      tracker.handle('Network.requestWillBeSent', sent, 'tab', 0);
      tracker.handle('Network.responseReceived', answered, 'tab', 0);
      bytes += JSON.stringify(tracker.handle('Network.loadingFinished', finished, 'tab', 0)).length;
    }
    return bytes;
  };
});
// Connections: what a fetch from a log table costs once its rows arrive.
const tableRows = (count) =>
  Array.from({ length: count }, (_, i) => ({
    id: i,
    created_at: new Date(receivedAt.getTime() + i * 1000).toISOString().replace('T', ' ').slice(0, 19),
    severity: i % 10 ? 'INFO' : 'ERROR',
    msg: `request ${i} took ${i % 900} ms`,
    user_id: i % 97,
    route: '/orders/:id',
  }));
const logTable = { table: 'app_logs', timestamp: 'created_at', level: 'severity', message: 'msg' };
timed('remote-rows', 'Turn 5,000 fetched table rows into events, filtered by the search', async () => {
  const { LogStore } = await load('core/log-store.js');
  const { Ingestion } = await load('capture/ingestion.js');
  const { matchesQuery } = await load('core/query/query.js');
  const { rowFilter, rowRoles, rowToLine } = await load('core/query/remote-query.js');
  const rows = tableRows(5000);
  const roles = rowRoles(Object.keys(rows[0]), logTable);
  const filter = rowFilter('level:error /took \\d+ ms/');
  const accept = (event) => matchesQuery(event, filter, receivedAt.getTime());
  return () => {
    const ingestion = new Ingestion(new LogStore(10000, 100 * 1024 * 1024), () => {});
    for (const row of rows)
      ingestion.accept(rowToLine(row, roles, 'iso').line, 'remote', {
        serverId: 'conn:app',
        server: 'SQLite · app',
        sessionId: 'run',
        accept,
      });
  };
});
timed('datadog-logs', 'Turn 5,000 Datadog search results, with tags and colored messages, into events', async () => {
  const { LogStore } = await load('core/log-store.js');
  const { Ingestion } = await load('capture/ingestion.js');
  const { datadogLine } = await load('capture/connectors/datadog.js');
  const escape = String.fromCharCode(27);
  const logs = Array.from({ length: 5000 }, (_, i) => ({
    id: `log-${i}`,
    attributes: {
      timestamp: new Date(receivedAt.getTime() + i * 10).toISOString(),
      status: i % 10 ? 'info' : 'error',
      message: `${escape}[37;1mrequest ${i}${escape}[0m took ${i % 900} ms`,
      service: 'orchestrator',
      host: `web-${i % 4}`,
      tags: ['env:prod', 'source:java', `version:1.${i % 3}`, 'team:payments'],
      attributes: { dd: { trace_id: `${i % 100}`, span_id: `${i}` }, http: { status_code: 200 }, user_id: i % 97 },
    },
  }));
  return () => {
    const ingestion = new Ingestion(new LogStore(10000, 100 * 1024 * 1024), () => {});
    for (const log of logs)
      ingestion.accept(datadogLine(log).line, 'remote', {
        serverId: 'conn:prod',
        server: 'Datadog · prod',
        sessionId: 'run',
      });
  };
});
timed('cloudwatch-logs', 'Turn 5,000 CloudWatch events, JSON and plain text, into events', async () => {
  const { LogStore } = await load('core/log-store.js');
  const { Ingestion } = await load('capture/ingestion.js');
  const { cloudwatchLine } = await load('capture/connectors/cloudwatch.js');
  const events = Array.from({ length: 5000 }, (_, i) => ({
    timestamp: receivedAt.getTime() + i * 10,
    // Lambda writes its own START, END, and REPORT lines as text beside the function's JSON logs.
    message:
      i % 5
        ? JSON.stringify({
            level: i % 10 ? 'info' : 'error',
            msg: `request ${i} took ${i % 900} ms`,
            traceId: `${i % 100}`,
            user_id: i % 97,
          })
        : `REPORT RequestId: ${i} Duration: ${i % 900}.00 ms Billed Duration: ${i % 900} ms\n`,
    logStreamName: `2026/10/30/[$LATEST]${i % 4}`,
    eventId: `${36000000 + i}`,
  }));
  return () => {
    const ingestion = new Ingestion(new LogStore(10000, 100 * 1024 * 1024), () => {});
    for (const event of events)
      ingestion.accept(cloudwatchLine(event, '/aws/lambda/checkout').line, 'remote', {
        serverId: 'conn:prod',
        server: 'CloudWatch · prod',
        sessionId: 'run',
      });
  };
});
timed('loki-logs', 'Turn 5,000 Loki lines, JSON and plain text, into events', async () => {
  const { LogStore } = await load('core/log-store.js');
  const { Ingestion } = await load('capture/ingestion.js');
  const { lokiLine } = await load('capture/connectors/loki.js');
  const labels = { service_name: 'checkout', env: 'prod', detected_level: 'info' };
  const values = Array.from({ length: 5000 }, (_, i) => [
    `${receivedAt.getTime() + i * 10}${String(i % 1000000).padStart(6, '0')}`,
    i % 5
      ? JSON.stringify({
          level: i % 10 ? 'info' : 'error',
          msg: `request ${i} took ${i % 900} ms`,
          traceId: `${i % 100}`,
        })
      : `GET /orders/${i} 200 ${i % 900}ms`,
  ]);
  return () => {
    const ingestion = new Ingestion(new LogStore(10000, 100 * 1024 * 1024), () => {});
    for (const [ns, line] of values)
      ingestion.accept(lokiLine(labels, ns, line).line, 'remote', {
        serverId: 'conn:prod',
        server: 'Loki · prod',
        sessionId: 'run',
      });
  };
});
timed('splunk-logs', 'Turn 5,000 Splunk events, JSON, key=value, and plain text, into events', async () => {
  const { LogStore } = await load('core/log-store.js');
  const { Ingestion } = await load('capture/ingestion.js');
  const { splunkLine } = await load('capture/connectors/splunk.js');
  const rows = Array.from({ length: 5000 }, (_, i) => ({
    _raw: [
      JSON.stringify({
        level: i % 10 ? 'info' : 'error',
        msg: `request ${i} took ${i % 900} ms`,
        traceId: `${i % 100}`,
      }),
      `level=info route=/orders/${i} status=200 duration_ms=${i % 900}`,
      `2026-10-30 12:00:00,123 ERROR [main] shop.Orders - order ${i} failed`,
    ][i % 3],
    logline_time: ((receivedAt.getTime() + i * 10) / 1000).toFixed(6),
    host: `web-${i % 4}`,
    source: '/var/log/shop.log',
    sourcetype: 'shop',
    index: 'web',
    _cd: `7:${i * 64}`,
  }));
  return () => {
    const ingestion = new Ingestion(new LogStore(10000, 100 * 1024 * 1024), () => {});
    for (const row of rows)
      ingestion.accept(splunkLine(row).line, 'remote', {
        serverId: 'conn:prod',
        server: 'Splunk · prod',
        sessionId: 'run',
      });
  };
});
timed('ci-logs', 'Turn a 5,000-line CI job log, with steps, colours, and failed tests, into events', async () => {
  const { LogStore } = await load('core/log-store.js');
  const { Ingestion } = await load('capture/ingestion.js');
  const { parseJobLog } = await load('core/connections/ci-log.js');
  const stamp = (i) => new Date(receivedAt.getTime() + i * 10).toISOString().replace('Z', '0000Z');
  const lines = Array.from({ length: 5000 }, (_, i) => {
    if (i % 500 === 0) return `${stamp(i)} ##[group]Run step ${i / 500}`;
    if (i % 500 === 499) return `${stamp(i)} ##[endgroup]`;
    if (i % 250 === 7) return `${stamp(i)} not ok ${i} - case ${i} fails`;
    if (i % 250 === 9) return `${stamp(i)}   location: '/home/runner/work/shop/shop/out-tests/cart.test.js:${i}:3'`;
    if (i % 1000 === 3) return `${stamp(i)} ##[error]Process completed with exit code 1.`;
    return `${stamp(i)} \x1b[32m✔\x1b[39m request ${i} took ${i % 900} ms`;
  });
  const log = lines.join('\n');
  const job = {
    run: 4812,
    runId: 1,
    workflow: 'CI',
    job: 'build (ubuntu-latest)',
    jobId: 2,
    branch: 'main',
    sha: 'abcdef0123',
  };
  return () => {
    const ingestion = new Ingestion(new LogStore(10000, 100 * 1024 * 1024), () => {});
    for (const record of parseJobLog(log, job))
      ingestion.accept(JSON.stringify({ ...record, service: job.job }), 'remote', {
        serverId: 'conn:ci',
        server: 'GitHub Actions · shop',
        sessionId: 'run',
      });
  };
});
timed('elastic-logs', 'Turn 5,000 Elasticsearch hits in the Elastic Common Schema into events', async () => {
  const { LogStore } = await load('core/log-store.js');
  const { Ingestion } = await load('capture/ingestion.js');
  const { elasticLine } = await load('capture/connectors/elastic.js');
  const mapping = {
    table: 'logs-*',
    timestamp: '@timestamp',
    level: 'log.level',
    message: 'message',
    service: 'service.name',
    traceId: 'trace.id',
  };
  const hits = Array.from({ length: 5000 }, (_, i) => ({
    _index: `.ds-logs-app-default-2026.10.30-00000${i % 3}`,
    _id: `id-${i}`,
    _source: {
      '@timestamp': new Date(receivedAt.getTime() + i * 10).toISOString(),
      log: { level: i % 10 ? 'info' : 'error', logger: 'checkout' },
      message: `request ${i} took ${i % 900} ms`,
      service: { name: 'checkout', version: '1.4.2' },
      trace: { id: `${i % 100}` },
      http: { response: { status_code: i % 10 ? 200 : 502 } },
      user: { id: i % 97 },
    },
  }));
  return () => {
    const ingestion = new Ingestion(new LogStore(10000, 100 * 1024 * 1024), () => {});
    for (const hit of hits)
      ingestion.accept(elasticLine(hit, mapping).line, 'remote', {
        serverId: 'conn:prod',
        server: 'Elasticsearch · prod',
        sessionId: 'run',
      });
  };
});
timed('gcp-logs', 'Turn 5,000 Cloud Logging entries, JSON and text, into events', async () => {
  const { LogStore } = await load('core/log-store.js');
  const { Ingestion } = await load('capture/ingestion.js');
  const { gcpLine } = await load('capture/connectors/gcp.js');
  const entries = Array.from({ length: 5000 }, (_, i) => ({
    timestamp: new Date(receivedAt.getTime() + i * 10).toISOString(),
    severity: i % 10 ? 'INFO' : 'ERROR',
    ...(i % 5
      ? { jsonPayload: { message: `request ${i} took ${i % 900} ms`, orderId: `o-${i}`, user: { id: i % 97 } } }
      : { textPayload: `GET /orders/${i} 200` }),
    httpRequest: i % 2 ? { requestMethod: 'POST', status: 200, latency: '0.120s' } : undefined,
    trace: `projects/shop-prod/traces/${i % 100}`,
    resource: { type: 'cloud_run_revision', labels: { service_name: 'checkout', revision_name: 'checkout-0042' } },
    logName: 'projects/shop-prod/logs/run.googleapis.com%2Fstdout',
    insertId: `id-${i}`,
  }));
  return () => {
    const ingestion = new Ingestion(new LogStore(10000, 100 * 1024 * 1024), () => {});
    for (const entry of entries)
      ingestion.accept(gcpLine(entry).line, 'remote', {
        serverId: 'conn:prod',
        server: 'Cloud Logging · prod',
        sessionId: 'run',
      });
  };
});
timed('azure-logs', 'Turn 5,000 Log Analytics rows, traces and container logs, into events', async () => {
  const { LogStore } = await load('core/log-store.js');
  const { Ingestion } = await load('capture/ingestion.js');
  const { azureLine } = await load('capture/connectors/azure.js');
  const rows = Array.from({ length: 5000 }, (_, i) => {
    const level = i % 10 ? 'info' : 'error';
    const message = `request ${i} took ${i % 900} ms`;
    const TimeGenerated = new Date(receivedAt.getTime() + i * 10).toISOString();
    const logRow =
      i % 2
        ? {
            ...{ TimeGenerated, Type: 'AppTraces', logTable: 'AppTraces', Message: message, message, level },
            ...{ service: 'checkout', AppRoleName: 'checkout', AppRoleInstance: 'checkout-0042', SeverityLevel: 1 },
            ...{ traceId: `trace${i % 100}`, OperationId: `trace${i % 100}`, SDKVersion: 'dotnet:2.22', ItemCount: 1 },
            Properties: { orderId: `o-${i}`, CategoryName: 'Shop.Checkout', env: 'prod' },
          }
        : {
            ...{ TimeGenerated, Type: 'ContainerLogV2', logTable: 'ContainerLogV2', message, level },
            ...{ service: 'payments', ContainerName: 'payments', PodName: 'payments-7f9', PodNamespace: 'shop' },
            LogMessage: { msg: message, level, orderId: `o-${i}`, user: { id: i % 97 } },
          };
    return { TimeGenerated, logRow };
  });
  return () => {
    const ingestion = new Ingestion(new LogStore(10000, 100 * 1024 * 1024), () => {});
    for (const row of rows)
      ingestion.accept(azureLine(row).line, 'remote', {
        serverId: 'conn:prod',
        server: 'Azure Monitor · prod',
        sessionId: 'run',
      });
  };
});
timed('remote-sql', 'Turn 1,000 searches into SQL for a log table', async () => {
  const { buildSqlLogQuery } = await load('core/query/remote-query.js');
  const table = {
    time: 'iso',
    columns: Object.keys(tableRows(1)[0]).map((name) => ({ name, type: name.endsWith('id') ? 'INTEGER' : 'TEXT' })),
  };
  const searches = Array.from(
    { length: 1000 },
    (_, i) => `level:error user_id:>${i % 97} -route:/health "took ${i} ms" OR msg:timeout /retry/`,
  );
  return () => {
    for (const query of searches)
      buildSqlLogQuery({ dialect: 'sqlite', mapping: logTable, table, query, limit: 5000, order: 'desc' });
  };
});
timed('mongo-filter', 'Turn 1,000 searches into MongoDB filters for a log collection', async () => {
  const { buildMongoLogQuery } = await load('core/query/mongo-query.js');
  const fields = [
    ...Object.keys(tableRows(1)[0]).map((name) => ({ name, type: name.endsWith('id') ? 'number' : 'string' })),
    { name: 'http.status', type: 'number' },
    { name: 'http.path', type: 'string' },
  ];
  const searches = Array.from(
    { length: 1000 },
    (_, i) => `level:error user_id:>${i % 97} -route:/health http.status:5xx http.path:/orders OR msg:timeout`,
  );
  return () => {
    for (const query of searches) buildMongoLogQuery({ mapping: logTable, fields, query, now: receivedAt.getTime() });
  };
});
timed('mongo-docs', 'Turn 5,000 fetched MongoDB documents, with dates and nested fields, into log lines', async () => {
  const { plainDocument } = await load('capture/connectors/mongo.js');
  const { rowRoles, rowToLine } = await load('core/query/remote-query.js');
  const documents = tableRows(5000).map((row, i) => ({
    ...row,
    _id: { _bsontype: 'ObjectId', toHexString: () => i.toString(16).padStart(24, '0') },
    created_at: new Date(receivedAt.getTime() + i * 1000),
    http: { status: i % 10 ? 200 : 503, path: '/orders/42', timing: { totalMs: i % 900 } },
  }));
  const roles = rowRoles([...Object.keys(documents[0]), 'http.status'], logTable);
  return () => {
    for (const document of documents) rowToLine(plainDocument(document), roles, 'iso');
  };
});
/** An OTLP/JSON trace request of `count` spans, each with `attributes(i)` as its attributes. */
function spanRequest(count, attributes) {
  const value = (item) => (typeof item === 'number' ? { intValue: String(item) } : { stringValue: String(item) });
  return {
    resourceSpans: [
      {
        resource: { attributes: [{ key: 'service.name', value: { stringValue: 'agent' } }] },
        scopeSpans: [
          {
            spans: Array.from({ length: count }, (_, i) => ({
              traceId: (i >> 4).toString(16).padStart(32, '0'),
              spanId: (i + 1).toString(16).padStart(16, '0'),
              name: `span ${i}`,
              kind: 3,
              startTimeUnixNano: String(1_700_000_000_000_000_000n + BigInt(i) * 1_000_000n),
              endTimeUnixNano: String(1_700_000_000_000_000_000n + BigInt(i) * 1_000_000n + 500_000n),
              attributes: Object.entries(attributes(i)).map(([key, item]) => ({ key, value: value(item) })),
            })),
          },
        ],
      },
    ],
  };
}
const httpAttributes = (i) => ({
  'http.request.method': 'GET',
  'http.route': '/orders/:id',
  'http.response.status_code': 200,
  'url.path': `/orders/${i}`,
  'server.address': 'api.internal',
  'user_agent.original': 'checkout/1.0',
});
timed('otlp-spans', 'Read an OTLP/JSON request of 2,000 spans', async () => {
  const { readSpans } = await load('core/otel/otlp.js');
  const request = spanRequest(2000, httpAttributes);
  return () => readSpans(request);
});
timed('otlp-genai', 'Read 50 LLM call spans with 50 KB of messages each', async () => {
  const { readSpans } = await load('core/otel/otlp.js');
  const messages = JSON.stringify([{ role: 'user', parts: [{ type: 'text', content: 'w'.repeat(50 * 1024) }] }]);
  const request = spanRequest(50, () => ({
    'gen_ai.operation.name': 'chat',
    'gen_ai.request.model': 'gpt-4o',
    'gen_ai.input.messages': messages,
  }));
  return () => readSpans(request);
});
timed('ai-calls', 'List AI calls among 20,000 spans, 2,000 of them GenAI', async () => {
  const { readSpans } = await load('core/otel/otlp.js');
  const { summarizeGenAi } = await load('core/otel/gen-ai.js');
  const spans = readSpans(
    spanRequest(20000, (i) =>
      i % 10
        ? httpAttributes(i)
        : {
            'gen_ai.operation.name': i % 30 ? 'chat' : 'execute_tool',
            'gen_ai.request.model': i % 20 ? 'gpt-4o' : 'claude-sonnet-5-5',
            'gen_ai.tool.name': 'get_weather',
            'gen_ai.usage.input_tokens': 1000 + i,
            'gen_ai.usage.output_tokens': 100,
          },
    ),
  );
  const traces = new Map();
  for (const span of spans) traces.set(span.traceId, [...(traces.get(span.traceId) ?? []), span]);
  return () => summarizeGenAi(traces);
});
timed('redact', 'Redact 1,000 lines that carry credentials', async () => {
  const { createRedactor } = await load('core/redaction.js');
  const redactor = createRedactor();
  const lines = Array.from({ length: 1000 }, (_, i) => `call ${i} with ${bearer} for user ${i}@example.com`);
  return () => {
    for (const text of lines) redactor.text(text);
  };
});
timed('usage', 'Count the operators of 1,000 new searches and check 1,000 usage events', async () => {
  const { parseQuery } = await load('core/query/query.js');
  const { queryFeatures, sanitizeUsage } = await load('core/usage-events.js');
  const queries = Array.from(
    { length: 1000 },
    (_, i) => `level:error service:api-${i} -"timeout ${i}" status:>=500 last:15m OR /retry.?${i}/`,
  );
  const vocabulary = { commands: new Set(['logline.showLogs']), guideSections: new Set(), settings: new Map() };
  return () => {
    for (const query of queries) queryFeatures(parseQuery(query));
    for (let i = 0; i < 1000; i++)
      sanitizeUsage(
        'agent_tool',
        { tool: 'logline_search_logs', via: 'mcp', client: 'claude-code', ok: true, ms: i, result_size: i * 64 },
        vocabulary,
      );
  };
});
timed('sites', 'Index 200 source files and attribute 1,000 events', async () => {
  const { LogSiteIndex, extractLogSites } = await load('core/code/log-sites.js');
  const { parseLogLine } = await load('core/log-event.js');
  // Each statement has a word of its own, as in real code; the index finds candidates by their longest word.
  const files = Array.from({ length: 200 }, (_, f) => [
    `src/module${f}.ts`,
    Array.from(
      { length: 20 },
      (_, s) => `function f${s}() {\n  logger.info(\`handler${f}stage${s} finished for \${id}\`);\n}`,
    ).join('\n'),
  ]);
  const events = Array.from({ length: 1000 }, (_, i) =>
    parseLogLine(`handler${i % 200}stage${i % 20} finished for ${i}`, 'stdout', i + 1, receivedAt),
  );
  return () => {
    const index = new LogSiteIndex();
    for (const [file, text] of files) index.setFile(file, extractLogSites(file, text));
    let matched = 0;
    for (const event of events) if (index.match(event)) matched++;
    assert.equal(matched, events.length);
  };
});

timed('inline-values', 'Read the values 200 log statements show after their lines, structured and plain', async () => {
  const { siteValue } = await load('core/code/inline-value.js');
  const { parseLogLine } = await load('core/log-event.js');
  // An editor's worth of statements: half log JSON with fields of their own, half fill placeholders in plain text.
  const statements = Array.from({ length: 200 }, (_, s) =>
    s % 2
      ? {
          site: { template: `order … rejected by rule${s} after … tries` },
          event: parseLogLine(`order ${s} rejected by rule${s} after ${s % 7} tries`, 'stdout', s + 1, receivedAt),
        }
      : {
          site: { template: `checkout${s} started` },
          event: parseLogLine(line(s + 1).replace('"request', `"checkout${s} started`), 'stdout', s + 1, receivedAt),
        },
  );
  return () => {
    let shown = 0;
    for (const { site, event } of statements) if (siteValue(event, site)) shown++;
    assert.equal(shown, statements.length);
  };
});

timed('sites-shared', 'Attribute 1,000 events among 4,000 statements that share their words', async () => {
  const { LogSiteIndex, extractLogSites } = await load('core/code/log-sites.js');
  const { parseLogLine } = await load('core/log-event.js');
  // Statements told apart only by numbers and short words, such as `retry 2 of 5 failed`.
  const files = Array.from({ length: 200 }, (_, f) => [
    `src/step${f}.ts`,
    Array.from(
      { length: 20 },
      (_, s) => `function f${s}() {\n  logger.info(\`module ${f} step ${s} done for \${id}\`);\n}`,
    ).join('\n'),
  ]);
  const events = Array.from({ length: 1000 }, (_, i) =>
    parseLogLine(`module ${i % 200} step ${i % 20} done for ${i}`, 'stdout', i + 1, receivedAt),
  );
  const index = new LogSiteIndex();
  for (const [file, text] of files) index.setFile(file, extractLogSites(file, text));
  const extra = extractLogSites('src/extra.ts', 'logger.info(`an unrelated statement for ${id}`);');
  let toggle = false;
  return () => {
    // Adding or removing a statement anywhere clears the match cache, so every message is matched afresh.
    index.setFile('src/extra.ts', (toggle = !toggle) ? extra : []);
    for (const event of events) index.match(event);
  };
});

timed(
  'runtime-errors',
  'Count 10,000 events, one in ten an error with a stack, by the line that raised it',
  async () => {
    const { RuntimeErrorTracker } = await load('core/errors/runtime-errors.js');
    const { parseLogLine } = await load('core/log-event.js');
    const events = Array.from({ length: 10000 }, (_, i) =>
      parseLogLine(
        i % 10 === 9
          ? JSON.stringify({
              level: 'error',
              msg: 'request failed',
              err: {
                type: 'TypeError',
                message: `Cannot read properties of undefined (reading 'id${i % 7}')`,
                stack: `TypeError: x\n    at load (/srv/app/node_modules/db/index.js:1:1)\n    at handler (/srv/app/src/route${i % 50}.ts:${i % 90}:5)`,
              },
            })
          : JSON.stringify({ level: 'info', msg: `request ${i} done`, durationMs: i % 200 }),
        'stdout',
        i + 1,
        receivedAt,
      ),
    );
    return () => {
      const tracker = new RuntimeErrorTracker();
      tracker.process(events);
      assert.ok(tracker.errors.size > 0);
    };
  },
);

// Reading retained history: what the Logs panel, search, and agents ask for.
timed('page', 'Newest page of 50,000 retained events', async () => {
  const { store } = await retained();
  return () => store.page({ serverId: 'api' });
});
timed('query', 'Evaluate a search over 50,000 events', async () => {
  const { store } = await retained();
  const { parseQuery, matchesQuery } = await load('core/query/query.js');
  const parsed = parseQuery('level:error status:500 message:"request 4"');
  const events = store.all();
  return () => {
    let matched = 0;
    for (const event of events) if (matchesQuery(event, parsed)) matched++;
    return matched;
  };
});
// Regular expressions run on RE2, whose every call costs microseconds; a search uses native expressions where
// they give RE2's answers (src/core/query/regex-plan.ts).
const regexSearch = (pattern) => async () => {
  const { store } = await retained();
  const { parseQuery, matchesQuery } = await load('core/query/query.js');
  const parsed = parseQuery(pattern);
  const events = store.all();
  return () => {
    let matched = 0;
    for (const event of events) if (matchesQuery(event, parsed)) matched++;
    return matched;
  };
};
timed(
  'regex-native',
  'Evaluate a regular expression of bounded length over 50,000 events',
  regexSearch('/request\\s4\\d{3}\\b/'),
);
timed(
  'regex-literal',
  'Evaluate a regular expression with text every match contains over 50,000 events',
  regexSearch('/"status":5\\d+/'),
);
timed('regex-parse', 'Parse a search with a regular expression three times, as a refresh does', async () => {
  const { parseQuery } = await load('core/query/query.js');
  return () => {
    for (let i = 0; i < 3; i++) parseQuery('level:error /retry.?(after|in)\\s\\d+/');
  };
});
timed('suggest', 'Autocomplete four keystrokes of a field value', async () => {
  const { store } = await retained();
  return () => {
    for (const value of ['r', 're', 'req', 'req-']) store.fieldSuggestions(`requestId:${value}`);
  };
});
timed('suggest-live', 'Autocomplete a field value while logs stream in', async () => {
  const { LogStore } = await load('core/log-store.js');
  const { parseLogLine } = await load('core/log-event.js');
  // New events change the retained set before every keystroke, so each one counts the values again.
  const store = new LogStore(RETAINED, 100 * 1024 * 1024);
  let next = 0;
  for (; next < RETAINED; next++) store.add(parseLogLine(line(next), 'stdout', next + 1, receivedAt));
  return () => {
    for (const value of ['r', 're', 'req', 'req-']) {
      store.add(parseLogLine(line(next), 'stdout', ++next, receivedAt));
      store.fieldSuggestions(`requestId:${value}`);
    }
  };
});
timed('copy', 'Copy the newest 1,000 matching events, redacted', async () => {
  const { store } = await retained();
  const { redactEvent } = await load('core/redaction.js');
  return () => store.page({ serverId: 'api' }).events.map((row) => redactEvent(store.find(row.id)));
});
timed('analysis', 'Analyze 50,000 retained events', async () => {
  const { store } = await retained();
  return () => store.analysis();
});
timed('analysis-expanded', 'Analyze 50,000 retained events with every section expanded to its cap', async () => {
  const { store } = await retained();
  return () => store.analysis({ more: { patterns: 200, errorGroups: 100, values: 50 } });
});
timed(
  'analysis-zoomed',
  'Analyze 50,000 events with silences, zoomed into the middle half of their range',
  async () => {
    const { LogStore } = await load('core/log-store.js');
    const { parseLogLine } = await load('core/log-event.js');
    // Ten logs a second, with a silence of a minute after every 5,000, so the window has gaps to find.
    const store = new LogStore(RETAINED, 100 * 1024 * 1024);
    const start = receivedAt.getTime();
    for (let id = 1; id <= RETAINED; id++) {
      const timestamp = new Date(start + id * 100 + Math.floor(id / 5000) * 60000).toISOString();
      const event = parseLogLine(`{"timestamp":"${timestamp}",${line(id).slice(1)}`, 'stdout', id, receivedAt);
      event.serverId = 'api';
      store.add(event);
    }
    const { range } = store.analysis();
    const quarter = (range.to - range.from) / 4;
    return () => store.analysis({ from: range.from + quarter, to: range.to - quarter });
  },
);
timed('analysis-operations', 'Analyze 50,000 request logs across 50 operations', async () => {
  const { LogStore } = await load('core/log-store.js');
  const { parseLogLine } = await load('core/log-event.js');
  const store = new LogStore(RETAINED, 100 * 1024 * 1024);
  for (let id = 1; id <= RETAINED; id++) {
    const request = `GET /api/route${id % 50}/${id}`;
    const status = id % 17 === 0 ? 503 : 200;
    const text = JSON.stringify({ message: request, status, durationMs: (id * 7) % 900, path: request.slice(4) });
    const event = parseLogLine(text, 'stdout', id, receivedAt);
    event.serverId = 'api';
    store.add(event);
  }
  return () => store.analysis({ more: { operations: 50 } });
});
timed('analysis-contrast', 'Analyze 50,000 events, contrasting the errors over 20 candidate fields', async () => {
  const { LogStore } = await load('core/log-store.js');
  const { parseLogLine } = await load('core/log-event.js');
  const store = new LogStore(RETAINED, 100 * 1024 * 1024);
  for (let id = 1; id <= RETAINED; id++) {
    // One in ten fails, and the failures lean towards one value of each of the first five fields.
    const error = id % 10 === 0;
    const fields = { level: error ? 'error' : 'info', message: `job ${id % 40} finished` };
    for (let field = 0; field < 20; field++)
      fields[`f${field}`] = error && field < 5 && id % 30 ? `v0` : `v${(id * (field + 3)) % (4 + field)}`;
    const event = parseLogLine(JSON.stringify(fields), 'stdout', id, receivedAt);
    event.serverId = 'api';
    store.add(event);
  }
  return () => store.analysis();
});
timed('analysis-series', 'Analyze 50,000 retained events with 6 series', async () => {
  const { store } = await retained();
  // Searches and fields as a reader charts them: plain words, a field term, a regular expression, and measures.
  const series = [
    { id: 'words', query: 'request 1', measure: 'count' },
    { id: 'errors', query: 'level:error', measure: 'count' },
    { id: 'regex', query: '/request \\d+5/', measure: 'count' },
    { id: 'avg', field: 'durationMs', measure: 'avg' },
    { id: 'p95', query: 'service:api', field: 'durationMs', measure: 'p95' },
    { id: 'max', field: 'status', measure: 'max' },
  ];
  assert.ok(
    store.analysis({ series }).series.every((item) => !item.error),
    'every series reads',
  );
  return () => store.analysis({ series });
});
timed('aggregate', 'Summarize 50,000 retained events: p95 by two fields, 100 groups over time', async () => {
  const { store } = await retained();
  const query = 'service:api | p95(durationMs) by status, traceId';
  assert.equal(store.aggregate({ query }).totalGroups, 100, 'every trace is a group');
  return () => store.aggregate({ query });
});
timed('sort', 'Sort 50,000 events by durationMs', async () => {
  const { store } = await retained();
  return () => store.all({ sort: 'durationMs' });
});
timed('agent-search', 'Agent search page of 200', async () => {
  const { store } = await retained();
  const { AgentLogAccess } = await load('vscode/agent/agent-access.js');
  const { SessionRegistry } = await load('capture/session-registry.js');
  const access = new AgentLogAccess(store, new SessionRegistry(), () => RETAINED);
  const { shareId } = access.shareAll();
  return () => access.search({ shareId, limit: 200 });
});
timed('agent-analyze', 'Agent analysis of the newest 10,000', async () => {
  const { store } = await retained();
  const { AgentLogAccess } = await load('vscode/agent/agent-access.js');
  const { SessionRegistry } = await load('capture/session-registry.js');
  const access = new AgentLogAccess(store, new SessionRegistry(), () => RETAINED);
  const { shareId } = access.shareAll();
  return () => access.analyze({ shareId });
});
timed('agent-aggregate', 'Agent summary of the newest 10,000', async () => {
  const { store } = await retained();
  const { AgentLogAccess } = await load('vscode/agent/agent-access.js');
  const { SessionRegistry } = await load('capture/session-registry.js');
  const access = new AgentLogAccess(store, new SessionRegistry(), () => RETAINED);
  const { shareId } = access.shareAll();
  const input = { shareId, aggregate: 'p95(durationMs) by status' };
  // A build without summaries ignores `aggregate` and analyzes instead, which is not the same work to compare with.
  assert.ok(access.analyze(input).aggregate, 'the answer is a summary');
  return () => access.analyze(input);
});
timed('traces', 'List traces from 20,000 spans and 50,000 events', async () => {
  const { store } = await retained();
  const { readSpans } = await load('core/otel/otlp.js');
  const { SpanStore, summarizeTraces } = await load('core/otel/traces.js');
  // The span store as the Traces list reads it: 20,000 spans in 1,250 traces.
  const spans = new SpanStore();
  for (const span of readSpans(spanRequest(20000, httpAttributes))) spans.add(span);
  return () => summarizeTraces(spans.entries(), store.reversePage({ query: 'exists:traceId' }, 5000).events);
});
/**
 * `count` spans in traces of `size`, each a request through three services with database queries and queued messages:
 * eight spans that follow one another, over and over under one root.
 */
function requestSpans(count, size, variant = 0) {
  const hex = (id, length) => id.toString(16).padStart(length, '0');
  const database = { 'db.system.name': 'postgresql', 'db.namespace': 'shop', 'server.address': 'db' };
  const queue = { 'messaging.system': 'kafka', 'messaging.destination.name': 'orders' };
  // [service, name, kind, parent's place in the eight, from ms, to ms, attributes]
  const steps = [
    ['web', 'GET', 3, -1, 0, 40, { 'server.address': 'api.internal' }],
    ['api', 'GET /orders/{id}', 2, 0, 1, 39, { 'http.route': '/orders/{id}' }],
    ['api', 'SELECT orders', 3, 1, 2, 10, database],
    ['api', 'SELECT items', 3, 1, 5, 22 + variant, database],
    ['api', 'POST', 3, 1, 23, 30, { 'server.address': 'api.payments.example', 'http.request.method': 'POST' }],
    ['api', 'send orders', 4, 1, 31, 32, queue],
    ['mail', 'process orders', 5, 5, 50, 90, queue],
    ['mail', 'render', 1, 6, 55, 80, {}],
  ];
  return Array.from({ length: count }, (_, i) => {
    const place = i % size;
    const first = i - place;
    const [service, name, kind, parent, from, to, attributes] = place
      ? steps[(place - 1) % 8]
      : ['web', 'GET /checkout', 2, -1, 0, size * 12, {}];
    const at = 1_700_000_000_000 + first * 5 + (place ? ((place - 1) >> 3) * 100 : 0);
    const above = parent < 0 ? first : i - ((place - 1) % 8) + parent;
    return {
      traceId: hex(first / size + 1, 32),
      spanId: hex(i + 1, 16),
      ...(place ? { parentSpanId: hex(above + 1, 16) } : {}),
      name,
      kind,
      startMs: at + from,
      endMs: at + to,
      service,
      attributes,
      events: [],
      status: { code: i % 97 ? 0 : 2 },
    };
  });
}
// The trace views read spans as they are asked for: the map from a full span store, the others from one large trace.
timed('service-map', 'Draw the service map of 20,000 spans', async () => {
  const { SpanStore } = await load('core/otel/traces.js');
  const { serviceMap } = await load('core/otel/service-map.js');
  const spans = new SpanStore();
  for (const span of requestSpans(20000, 25)) spans.add(span);
  return () => assert.equal(serviceMap(spans.entries()).spans, 20000);
});
// A search that matches no log and no span, so that every one of both is tried.
timed('service-map-search', 'Search 50,000 events and 20,000 spans for the service map', async () => {
  const { store } = await retained();
  const { SpanStore } = await load('core/otel/traces.js');
  const { tracesIn } = await load('core/otel/trace-scope.js');
  const spans = new SpanStore();
  for (const span of requestSpans(20000, 25)) spans.add(span);
  return () => assert.equal([...tracesIn({ query: 'http.route:/missing' }, store, spans)].length, 0);
});
timed('flame-graph', 'Draw the flame graph of a trace of 20,000 spans', async () => {
  const { flameGraph } = await load('core/otel/flame-graph.js');
  const spans = requestSpans(20000, 20000);
  return () => assert.ok(flameGraph('t', spans).frames.length);
});
timed('trace-compare', 'Compare two traces of 10,000 spans', async () => {
  const { compareTraces } = await load('core/otel/trace-compare.js');
  const a = { traceId: 'a', spans: requestSpans(10000, 10000) };
  const b = { traceId: 'b', spans: requestSpans(10000, 10000, 5) };
  return () => assert.ok(compareTraces(a, b).rows.length);
});
// The Requests tab, opened on retained logs: every event is read once, and the list built from what was read.
timed('requests-open', 'Open the Requests tab on 50,000 retained events', async () => {
  const { store } = await retained();
  const { RequestIndex } = await load('core/request-list.js');
  return () => {
    const index = new RequestIndex();
    index.catchUp(store);
    return index.list();
  };
});
// The Requests tab left open as logs arrive: each refresh reads only the new logs, then lists an operation's requests
// among 20,000 kept and 1,250 traces with spans.
timed(
  'requests',
  'Refresh the Requests tab as 50 request logs arrive, over 50,000 retained and 20,000 spans',
  async () => {
    const { LogStore } = await load('core/log-store.js');
    const { parseLogLine } = await load('core/log-event.js');
    const { RequestIndex } = await load('core/request-list.js');
    const { readSpans } = await load('core/otel/otlp.js');
    const { SpanStore, summarizeTraces } = await load('core/otel/traces.js');
    const spans = new SpanStore();
    for (const span of readSpans(spanRequest(20000, httpAttributes))) spans.add(span);
    const spanTraces = summarizeTraces(spans.entries(), [], Infinity);
    const store = new LogStore(RETAINED, 100 * 1024 * 1024);
    // Access lines of 50 routes; every other request also logs a line that shares its request id.
    const event = (id) => {
      const route = `/api/route${id % 50}/${id}`;
      const fields =
        id % 2
          ? { message: `GET ${route}`, status: id % 17 ? 200 : 503, durationMs: (id * 7) % 900, path: route }
          : { message: 'loaded the cart', requestId: `req-${id - 1}` };
      const parsed = parseLogLine(JSON.stringify(fields), 'stdout', id, receivedAt);
      parsed.serverId = 'api';
      return parsed;
    };
    let id = 0;
    while (id < RETAINED) store.add(event(++id));
    const index = new RequestIndex();
    index.catchUp(store);
    return () => {
      for (let i = 0; i < 50; i++) store.add(event(++id));
      index.catchUp(store);
      return index.list({ operation: 'GET /api/route7/*', spanTraces, limit: 200 });
    };
  },
);
timed('snapshot', 'Live snapshot of the newest page', async () => {
  const { sources, buildSnapshot } = await snapshotSources();
  return () => buildSnapshot({ type: 'snapshot' }, sources);
});
// Adding, removing, or recoloring a highlight asks for the newest page again, with each row's rule.
timed(
  'snapshot-highlight',
  'Snapshot of the newest page with 3 highlight rules',
  async () => {
    const { sources, buildSnapshot } = await snapshotSources();
    const highlights = ['level:error', 'timeout', { field: 'requestId', value: 'req-3' }];
    return () => buildSnapshot({ type: 'snapshot', highlights }, sources);
  },
  // Declared further down, with the sizes; the baseline has no such case yet.
  { baselineOnly: true },
);

// WatchStatus (src/vscode/status/watch-status.ts) needs vscode, so this runs its loop: every event that arrived since
// the last look is tested against the filter of each watched saved search.
timed('watch', 'Match 10,000 new events against 3 watched searches', async () => {
  const { LogStore } = await load('core/log-store.js');
  const { parseLogLine } = await load('core/log-event.js');
  const { parseSearch, rowFilter } = await load('core/store/search-plan.js');
  const store = new LogStore(20000, 100 * 1024 * 1024);
  for (let id = 1; id <= 10000; id++) {
    const event = parseLogLine(line(id), 'stdout', id, receivedAt);
    event.serverId = 'api';
    store.add(event);
  }
  const watches = ['level:error', 'service:api status:>=500', '/request.\\d+5/'].map((query) =>
    rowFilter({}, Infinity, parseSearch(query).parsed, store.changeScope),
  );
  return () => {
    const counts = [0, 0, 0];
    for (const event of store.eventsAfter(0)) watches.forEach((matches, i) => matches(event) && counts[i]++);
    assert.equal(counts[0], 200);
    assert.equal(counts[1], 200);
    assert.ok(counts[2] > 0, String(counts));
  };
});

// Alerts (src/vscode/alerts.ts) reads what arrived since its last look, every two seconds. This is the most one look can
// have to do: a full store of new events, read against the most rules, then measured.
timed('alerts', 'Measure 20 alerts over 50,000 new events', async () => {
  const { AlertMonitor } = await load('core/alerts.js');
  const { MAX_ALERTS, readAlerts } = await load('core/alert-rules.js');
  const { events } = await retained().then(({ store }) => ({ events: [...store.eventsAfter(0)] }));
  const kinds = ['errorRate', 'p95', 'silence'];
  const { rules, problems } = readAlerts(
    Array.from({ length: MAX_ALERTS }, (_, i) => ({
      name: `alert ${i}`,
      kind: kinds[i % 3],
      threshold: 1,
      ...(i % 2 ? { search: i % 4 === 1 ? 'service:api' : 'request status:>=200' } : {}),
    })),
  );
  assert.deepEqual(problems, []);
  let now = receivedAt.getTime();
  const monitor = new AlertMonitor({ now: () => now, running: () => true });
  monitor.setRules(rules);
  return () => {
    now += 2000;
    monitor.update(events);
    // Of the kinds, the rates and the p95s fire; the silences hear every event.
    assert.equal(monitor.firing().length, 14);
    monitor.clear();
  };
});

// Sizes and memory: deterministic, so any growth is real.
sized('snapshot-full', 'Full snapshot message', 'KiB', async () => {
  const { sources, buildSnapshot } = await snapshotSources();
  return JSON.stringify(buildSnapshot({ type: 'snapshot' }, sources)).length / 1024;
});
sized('snapshot-refresh', 'Live refresh message after 50 new events', 'KiB', async () => {
  const { sources, buildSnapshot } = await snapshotSources();
  const full = buildSnapshot({ type: 'snapshot' }, sources);
  addEvents(50);
  sources.ingestion.sequence = fixture.next;
  const have = { last: full.events.at(-1).id, count: full.events.length, version: full.rowsVersion };
  const refresh = buildSnapshot({ type: 'snapshot', have }, sources);
  assert.equal(refresh.events.length, 50, 'a live refresh sends only the new rows');
  return JSON.stringify(refresh).length / 1024;
});

timed('stream', 'Sorted page while 1,000 events stream in, 50 at a time', async () => {
  const { LogStore } = await load('core/log-store.js');
  const { parseLogLine } = await load('core/log-event.js');
  // A store of its own, filled with copies of one parsed event: parsing is measured by `ingest`, and the shared
  // store stays as other cases expect it.
  const template = parseLogLine(line(1), 'stdout', 1, receivedAt);
  template.serverId = 'api';
  let next = 0;
  const copy = () => {
    next++;
    return { ...template, id: next, fields: { ...template.fields, durationMs: (next * 7919) % 1000 } };
  };
  const store = new LogStore(RETAINED, 100 * 1024 * 1024);
  for (let i = 0; i < RETAINED; i++) store.add(copy());
  store.page({ sort: 'durationMs', sortDirection: 'desc' });
  // Twenty refreshes per measurement, so an occasional full re-sort weighs the same in every sample.
  return () => {
    for (let refresh = 0; refresh < 20; refresh++) {
      for (let i = 0; i < 50; i++) store.add(copy());
      store.page({ sort: 'durationMs', sortDirection: 'desc' });
    }
  };
});

timed('investigate-watch', 'Watch 5 investigated errors while 1,000 events stream in, 50 at a time', async () => {
  const { LogStore } = await load('core/log-store.js');
  const { parseLogLine } = await load('core/log-event.js');
  const { InvestigationWatch } = await load('core/investigation.js');
  const template = parseLogLine(line(1), 'stdout', 1, receivedAt);
  template.serverId = 'api';
  let next = 0;
  const copy = () => ({ ...template, id: ++next, sessionId: `run-${next % 20}` });
  const store = new LogStore(RETAINED, 100 * 1024 * 1024);
  for (let i = 0; i < RETAINED; i++) store.add(copy());
  const runs = Array.from({ length: 20 }, (_, index) => ({
    id: `run-${index}`,
    serverId: 'api',
    server: 'npm run dev',
    status: 'running',
    startedAt: 0,
    events: 0,
  }));
  // Errors that never recur, so no watch settles and each keeps reading what streams in.
  const watches = Array.from(
    { length: 5 },
    (_, index) =>
      new InvestigationWatch(
        { message: `Error: never ${index}`, eventId: 1, query: `message:"never ${index}"`, serverId: 'api' },
        0,
        next,
      ),
  );
  const eventsAfter = (id) => store.eventsAfter(id);
  return () => {
    for (let refresh = 0; refresh < 20; refresh++) {
      for (let i = 0; i < 50; i++) store.add(copy());
      for (const watch of watches) assert.equal(watch.check(runs, eventsAfter), undefined);
    }
  };
});

timed('removeSource', 'Remove a 100-event source from 50,000 retained events', async () => {
  const { LogStore } = await load('core/log-store.js');
  const { parseLogLine } = await load('core/log-event.js');
  // A store of its own: removing compacts the whole ring, and the shared store stays as other cases expect it.
  const template = parseLogLine(line(1), 'stdout', 1, receivedAt);
  let next = 0;
  const copy = (serverId) => ({ ...template, id: ++next, serverId });
  const store = new LogStore(RETAINED, 100 * 1024 * 1024);
  for (let i = 0; i < RETAINED - 100; i++) store.add(copy('api'));
  for (let i = 0; i < 100; i++) store.add(copy('worker'));
  // Each measurement removes the small source and puts it back, so the store is the same every time.
  return () => {
    assert.equal(store.removeSource('worker'), 100);
    for (let i = 0; i < 100; i++) store.add(copy('worker'));
  };
});

// The Logs panel: what it downloads, and the work it does in its own JavaScript on each live refresh. The browser's
// layout is checked by `npm run test:layout`; these measure the panel's code, run here against a minimal DOM.
// The panel's files grow with its features, so they are held to the baseline alone: a change may grow them while
// they stay within 5% of it, and growing past that is accepted by moving the baseline, in review.
const mediaSize = (file) => async () => statSync(path.join(root, 'media', file)).size / 1024;
const againstBaseline = { baselineOnly: true };
sized('viewer-js', 'Logs panel script', 'KiB', mediaSize('viewer.js'), againstBaseline);
sized('viewer-css', 'Logs panel stylesheet', 'KiB', mediaSize('viewer.css'), againstBaseline);
sized('viewer-html', 'Logs panel markup', 'KiB', mediaSize('viewer.html'), againstBaseline);

/** Elements with only what row building and the snapshot bridge touch. */
class FakeElement {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.className = '';
    this.textContent = '';
  }
  get firstChild() {
    return this.children[0];
  }
  get classList() {
    const names = () => this.className.split(' ').filter(Boolean);
    return {
      add: (name) => names().includes(name) || (this.className = [...names(), name].join(' ')),
      contains: (name) => names().includes(name),
      toggle: (name, on) =>
        (this.className = [...names().filter((item) => item !== name), ...(on ? [name] : [])].join(' ')),
    };
  }
  append(...children) {
    this.children.push(...children);
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  cloneNode() {
    const copy = new FakeElement(this.tagName);
    Object.assign(copy, { className: this.className, attributes: { ...this.attributes } });
    copy.children = this.children.map((child) => child.cloneNode());
    return copy;
  }
}
/** The panel's modules, bundled from this build's sources as the panel bundles them, with a minimal DOM. */
async function webview(contents) {
  const { buildSync } = await import('esbuild');
  const code = buildSync({
    stdin: { contents, resolveDir: root },
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    write: false,
  }).outputFiles[0].text;
  const module = { exports: {} };
  const document = {
    hidden: false,
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (_namespace, tag) => new FakeElement(tag),
  };
  new Function('module', 'exports', 'document', code)(module, module.exports, document);
  return module.exports;
}
const panelRow = (id) => ({
  id,
  level: id % 50 ? 'info' : 'error',
  message: `GET /api/orders/${id} 200 in ${id % 900} ms`,
  timestamp: '2026-09-14T12:00:00.000Z',
  stream: 'stdout',
  serverId: 'api',
  fields: { service: 'api', status: 200, durationMs: id % 900, requestId: `req-${id}` },
  ...(id % 3 ? {} : { traceId: (id % 100).toString(16).padStart(32, '0') }),
  ...(id % 7 ? {} : { site: true }),
});
timed('panel-rows', 'Build the 60 rows the Logs panel shows, with three field columns', async () => {
  const { createRows } = await webview("export { createRows } from './src/webview/table/rows';");
  const columns = [
    { key: 'base:time', label: 'Time' },
    { key: 'base:level', label: 'Level' },
    { key: 'base:message', label: 'Message' },
    { key: 'field:service', label: 'service' },
    { key: 'field:status', label: 'status' },
    { key: 'field:durationMs', label: 'durationMs' },
  ];
  const { buildRow } = createRows(
    // No highlight rules, pins, or picked rows, as a panel starts; a build from before them reads none.
    { selected: 30, highlights: [], pins: [], picked: new Set() },
    () => columns,
    (event) => event.timestamp.slice(11, 19),
  );
  const rows = Array.from({ length: 60 }, (_, i) => panelRow(i + 1));
  return () => rows.map(buildRow);
});
timed('panel-refresh', 'Place 50 new rows after the 950 the Logs panel holds, 20 refreshes', async () => {
  const { SnapshotBridge } = await webview("export { SnapshotBridge } from './src/webview/bridge';");
  let requestId = 0;
  const api = { postMessage: (message) => (requestId = message.requestId) };
  const state = {
    extraColumns: [],
    currentLevels: () => undefined,
    page: 0,
    selectedSortDirection: 'desc',
    highlights: [],
  };
  const bridge = new SnapshotBridge(api, state, () => '');
  let next = 0;
  const page = (count) => Array.from({ length: count }, () => panelRow(++next));
  const answer = (data) => {
    bridge.request();
    bridge.received(requestId);
    return bridge.rows({ type: 'snapshot', requestId, rowsVersion: 'v', ...data });
  };
  let held = answer({ events: page(1000) });
  return () => {
    for (let refresh = 0; refresh < 20; refresh++) {
      held = answer({ events: page(50), keep: 950, keepFirst: held[50].id });
      assert.equal(held.length, 1000);
    }
  };
});

timed(
  'panel-markers',
  'Place 50 markers among the 1,000 rows of a page, 20 refreshes',
  async () => {
    const { placeMarkers } = await load('core/markers.js');
    const rows = Array.from({ length: 1000 }, (_, i) => ({ id: i + 1, timestampMs: 1_000_000 + i * 100 }));
    const newestFirst = [...rows].reverse();
    const markers = Array.from({ length: 50 }, (_, i) => ({
      id: i + 1,
      at: 1_000_050 + i * 1900,
      label: `Saved f${i}.ts`,
    }));
    return () => {
      for (let refresh = 0; refresh < 20; refresh++)
        assert.equal(placeMarkers(refresh % 2 ? rows : newestFirst, markers, refresh % 2 === 0, true).length, 1050);
    };
  },
  againstBaseline,
);
const highlightRows = Array.from({ length: 1000 }, (_, i) => ({
  id: i + 1,
  level: i % 50 ? 'info' : 'error',
  message: `GET /api/orders/${i} 200`,
  timestamp: '2026-09-14T12:00:00.000Z',
  stream: 'stdout',
  fields: { service: 'api', requestId: `req-${i % 40}` },
}));
const colored = (rules) => async () => {
  const { highlighter } = await load('core/highlights.js');
  const of = highlighter(rules);
  return () => {
    let count = 0;
    for (const row of highlightRows) if (of(row) !== undefined) count++;
    assert.ok(count > 0);
  };
};
timed(
  'highlight-rules',
  'Tell which of 3 highlight searches each of 1,000 rows takes',
  colored(['level:error', 'timeout', 'requestId:req-3']),
);
// A build from before field-value rules cannot take these, so they are held to the baseline alone.
timed(
  'highlight-values',
  'Tell which of 4 followed field values each of 1,000 rows takes',
  colored([1, 2, 3, 4].map((n) => ({ field: 'requestId', value: `req-${n}` }))),
  againstBaseline,
);

// AI usage: what the status bar reads from Codex's session files every few seconds.
timed('codex-usage', 'Read 10,000 Codex session lines', async () => {
  const { CodexUsageTally, readCodexLine } = await load('core/agents/codex-usage.js');
  const now = Date.now();
  const timestamp = new Date(now).toISOString();
  const lines = Array.from({ length: 10000 }, (_, i) =>
    i % 2 === 0
      ? JSON.stringify({
          timestamp,
          type: 'response_item',
          payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'y'.repeat(400) }] },
        })
      : JSON.stringify({
          timestamp,
          payload: {
            type: 'token_count',
            info: { last_token_usage: { input_tokens: 900, output_tokens: 40, total_tokens: 940 } },
            rate_limits: { primary: { used_percent: 38, window_minutes: 300, resets_at: now / 1000 + 3600 } },
          },
        }),
  );
  return () => {
    const tally = new CodexUsageTally();
    for (const line of lines) for (const record of readCodexLine(line)) tally.add(record, 'codex', now);
    assert.equal(tally.totals(now).tokens, 940 * 5000);
  };
});

// The first read of a month of Claude Code's session files, where a reply's usage is on each of its lines.
timed('claude-usage', 'Read 30 days of Claude Code session lines', async () => {
  const { ClaudeUsageTally, readClaudeUsageLine } = await load('core/agents/claude-usage.js');
  // Noon, so some replies are today's: just after midnight the newest would still be yesterday's.
  const now = new Date().setHours(12, 0, 0, 0);
  const lines = Array.from({ length: 10000 }, (_, i) => {
    const reply = i >> 2;
    // Oldest first, as the files are, with a prompt or a tool's output before each two lines of a reply.
    const timestamp = new Date(now - (30 - (reply * 30) / 2500) * 86400000).toISOString();
    return i % 4 < 2
      ? JSON.stringify({ type: 'user', timestamp, message: { role: 'user', content: 'y'.repeat(400) } })
      : JSON.stringify({
          type: 'assistant',
          timestamp,
          message: {
            id: `msg_${reply}`,
            model: reply % 5 ? 'claude-opus-5-5' : 'claude-haiku-5-5',
            content: [{ type: 'text', text: 'y'.repeat(200) }],
            usage: {
              input_tokens: 9,
              cache_creation_input_tokens: 90,
              cache_read_input_tokens: 900,
              output_tokens: 40,
            },
          },
        });
  });
  return () => {
    const tally = new ClaudeUsageTally();
    for (const line of lines) {
      const record = readClaudeUsageLine(line);
      if (record) tally.add(record, 'claude', now);
    }
    assert.ok(tally.totals(now).tokens >= 1039);
  };
});

if (args.list) {
  const unknown = Object.keys(WEIGHTS).filter((name) => !cases.some((c) => c.name === name));
  assert.deepEqual(unknown, [], 'WEIGHTS names cases that do not exist');
  console.log(JSON.stringify(cases.map(({ name }) => ({ name, weight: WEIGHTS[name] ?? 1 }))));
  process.exit(0);
}
for (const { name, label, unit, prepare, measure, baselineOnly } of cases) {
  if (only && !only.has(name)) continue;
  const meta = { label, unit, ...(baselineOnly ? { baselineOnly } : {}) };
  try {
    const value = await measure(await prepare());
    results[name] = { ...meta, value };
  } catch (error) {
    results[name] = { ...meta, error: String(error instanceof Error ? error.message : error).split('\n')[0] };
  }
}

if (args.json) writeFileSync(args.json, JSON.stringify({ node: process.version, results }, null, 2));
else {
  console.log(
    `Node ${process.version}, ${process.platform}/${process.arch}${globalThis.gc ? '' : ' (run with --expose-gc for heap)'}`,
  );
  for (const { label, unit, value, error } of Object.values(results))
    console.log(`${label}: ${error ? `unavailable (${error})` : `${value.toFixed(unit === 'ms' ? 3 : 1)} ${unit}`}`);
}
