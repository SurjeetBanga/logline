import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { test } from 'node:test';
import { azureLine } from '../../capture/connectors/azure';
import { azureRow } from '../../test/fake-azure';
import { kqlText, runKql } from '../../test/fake-kql';
import { benign, fuzz, nastyTerm, rawSearch, termShapes, withoutStrings } from '../../test/fuzz';
import { parseLogLine } from '../log-event';
import { AZURE_TABLES } from '../connections/azure';
import { azureQuery, azureStatement } from './azure-query';
import { azureSource } from './azure-source';
import { matchesQuery } from './query';

const TRACES = ['AppTraces'];
const at = '2026-12-01T12:00:00.1234567Z';
const RANGE = { fromMs: Date.parse('2026-12-01T00:00:00Z'), toMs: Date.parse('2026-12-02T00:00:00Z') };

test('words, levels, services, and fields become conditions on Logline’s own columns and the row’s text', () => {
  const cases: [string, string][] = [
    ['', ''],
    ['timeout', '| where (logText contains "timeout")'.replace(/[()]/g, '')],
    ['level:error', '| where level in ("error")'],
    ['level:>=warn', '| where level in ("warn", "error", "fatal")'],
    ['-level:info', '| where level in ("trace", "debug", "warn", "error", "fatal")'],
    ['service:checkout', '| where service contains "checkout"'],
    ['service:check*', '| where service matches regex "(?is)^check.*$"'],
    ['-service:checkout', '| where not(service contains "checkout")'],
    ['-healthcheck', '| where not(message contains "healthcheck")'],
    ['-err', '| where not((level in ("error") or message contains "err"))'],
    ['message:declined', '| where (message contains "declined" or (isempty(message) and logText contains "declined"))'],
    ['level:error service:api', '| where level in ("error") and service contains "api"'],
    [
      'level:error service:api OR service:web',
      '| where (level in ("error") and service contains "api") or service contains "web"',
    ],
    [
      'orderId:A-17',
      String.raw`| where logText matches regex "(?is)\"(?:[^\"]*\\.)?orderId\":\\s*\"?(?:[^\"\\\\]|\\\\.)*A-17"`,
    ],
    ['exists:orderId', String.raw`| where logText matches regex "(?is)\"(?:[^\"]*\\.)?orderId\":\\s*"`],
    [
      '-env:dev',
      '| where not(coalesce(tostring(logRow["env"]), tostring(logRow.Properties["env"]), tostring(logRow.Measurements["env"])) contains "dev" and coalesce(tostring(logRow["env"]), tostring(logRow.Properties["env"]), tostring(logRow.Measurements["env"])) !startswith "{" and coalesce(tostring(logRow["env"]), tostring(logRow.Properties["env"]), tostring(logRow.Measurements["env"])) !startswith "[")',
    ],
  ];
  for (const [input, filter] of cases) assert.equal(azureQuery(input, TRACES).filter, filter, input);
});

test('a summary the search ends in stays in Logline, and any other | is searched for as text', () => {
  for (const stage of ['| count by route', '| p95(durationMs) by service', '| median(x)'])
    assert.deepEqual(azureQuery(`level:error ${stage}`, TRACES), azureQuery('level:error', TRACES), stage);
  assert.deepEqual(azureQuery('| count', TRACES), azureQuery('', TRACES));
  assert.match(azureQuery('id | name', TRACES).filter, /contains "\|"/);
});

test('what KQL would read differently is left for Logline, and said so', () => {
  const left = azureQuery('level:error /time.?out/ changed:true last:15m stream:remote -message:a*b "a\\":1"');
  assert.equal(left.filter, '| where level in ("error")');
  assert.deepEqual(left.pushed, ['level:error']);
  assert.ok(
    ['/time.?out/', 'changed:true', 'last:15m', 'stream:remote', '-message:a*b'].every((term) =>
      left.local.includes(term),
    ),
  );
  // A branch KQL cannot narrow leaves nothing to narrow the whole search by.
  assert.deepEqual(azureQuery('level:error OR /x+/'), { filter: '', pushed: [], local: ['level:error', '/x+/'] });
});

test('a search reads the tables in its range, newest first, up to its limit', () => {
  const query = azureStatement({
    tables: TRACES,
    query: '| where level in ("error")',
    ...RANGE,
    limit: 50,
    order: 'desc',
  });
  assert.match(
    query,
    /^union isfuzzy=true\n\(AppTraces \| where TimeGenerated between \(datetime\(2026-12-01T00:00:00\.000Z\) \.\. datetime\(2026-12-02T00:00:00\.000Z\)\) \| extend /,
  );
  assert.ok(
    query.endsWith('\n| where level in ("error")\n| top 50 by TimeGenerated desc\n| project TimeGenerated, logRow'),
    query,
  );
});

test('a typed query keeps the limit and the range: whole, as steps on the tables, or * for every log', () => {
  const native = (query: string) =>
    azureStatement({ tables: TRACES, query, native: true, ...RANGE, limit: 10, order: 'desc' });
  const end =
    '\n| extend TimeGenerated = column_ifexists("TimeGenerated", datetime(null))\n| top 10 by TimeGenerated desc';
  assert.equal(native('AppEvents | where Name == "x"; '), `AppEvents | where Name == "x"${end}`);
  // A comment at the end cannot hide the limit.
  assert.equal(native('AppEvents // all'), `AppEvents // all${end}`);
  assert.equal(native('| where level == "error"'), `${azureSource(TRACES, RANGE)}\n| where level == "error"${end}`);
  assert.equal(native('*'), `${azureSource(TRACES, RANGE)}${end}`);
  assert.equal(native(''), native('*'));
});

test('Azure Monitor: a quoted term with operator characters keeps the structure of a plain word', async () => {
  // The number of conditions depends on the term, so each one is compared by its shape.
  const SHAPE =
    /^(?:logText|message|service|logTable|level|coalesce\((?:tostring\(logRow(?:\.\w+)?\[""\]\)(?:, )?)+\)|isempty\(message\)|contains|startswith|!startswith|==|!=|matches regex|in|and|or|not|false|\(|\)|,|""|\||where|\s)+$/;
  await fc.assert(
    fc.property(nastyTerm, fc.constantFrom(...termShapes), (term, shape) => {
      const { filter } = azureQuery(shape(JSON.stringify(term)));
      if (filter) assert.match(withoutStrings(filter), SHAPE, filter);
      // Whatever was typed, it is a query the engine reads, over the same rows.
      runKql(azureStatement({ tables: AZURE_TABLES, query: filter, ...RANGE, limit: 1, order: 'desc' }), empty());
      assert.ok(azureQuery(shape(JSON.stringify(benign(term)))).filter);
    }),
    fuzz(1000),
  );
});

test('Azure Monitor: every string in a query reads back as the text it was written from', async () => {
  await fc.assert(
    fc.property(nastyTerm, (term) => {
      const { filter } = azureQuery(`service:${JSON.stringify(term)}`);
      const [literal] = filter.match(/"(?:\\.|[^"\\])*"/s) ?? [];
      assert.equal(kqlText(literal!), term);
      assert.equal(withoutStrings(filter), '| where service contains ""');
    }),
    fuzz(500),
  );
});

test('Azure Monitor: any search text gives a query whose strings are closed and stay on their line', async () => {
  await fc.assert(
    fc.property(rawSearch, (input) => {
      const { filter } = azureQuery(input);
      assert.ok(!withoutStrings(filter).replaceAll('""', '').includes('"'), input);
      assert.ok(!filter.includes('\n') && !filter.includes(';\n'), input);
      runKql(azureStatement({ tables: AZURE_TABLES, query: filter, ...RANGE, limit: 1, order: 'desc' }), empty());
    }),
    fuzz(1000),
  );
});

const empty = () => Object.fromEntries(AZURE_TABLES.map((table) => [table, []]));

// --- The query matches every row the search does. ---

const word = fc.constantFrom(
  'timeout',
  'Card declined',
  'GET /pay',
  '10.0.0.1',
  'api',
  'checkout',
  'error',
  'a "quoted" word',
  'C:\\app\\x.cs',
  'line\nbreak',
  'café',
  '\x1b[31mred\x1b[0m alert',
  'user=42',
  '{"a":1}',
  'x',
  '500',
  '42',
  'true',
  "it's <b>&",
  '[main] up',
  'items',
);
const number = fc.constantFrom(0, 5, 42, 200, 404, 500, 503, 12.5, 1000);
const value = fc.oneof(word, word, number, fc.boolean(), fc.constant(null));
const NAMES = [
  'orderId',
  'env',
  'status',
  'statusCode',
  'duration',
  'durationMs',
  'method',
  'traceId',
  'trace_id',
  'service',
  'service.name',
  'level',
  'name',
  'event',
  'tags',
  'user',
  'http.route',
  'Message',
  'message',
  'host',
  'body',
];
const bag = fc.dictionary(fc.constantFrom(...NAMES), value, { maxKeys: 4 });
const nested = fc.dictionary(fc.constantFrom(...NAMES), fc.oneof(value, bag, fc.array(number, { maxLength: 3 })), {
  maxKeys: 4,
});
const maybe = <T>(arbitrary: fc.Arbitrary<T>) => fc.option(arbitrary, { nil: null });
const app = {
  AppRoleName: maybe(word),
  OperationId: maybe(word),
  ParentId: maybe(word),
  Properties: maybe(bag),
  Measurements: maybe(fc.dictionary(fc.constantFrom(...NAMES), number, { maxKeys: 2 })),
};
const severity = maybe(fc.integer({ min: 0, max: 4 }));
const stack = maybe(
  fc.array(
    fc.record({
      type: word,
      message: word,
      parsedStack: fc.array(fc.record({ method: word, fileName: word, line: number }), { maxLength: 3 }),
    }),
    { maxLength: 2 },
  ),
);
const rowOf: Record<string, fc.Arbitrary<Record<string, unknown>>> = {
  AppTraces: fc.record({ ...app, Message: maybe(word), SeverityLevel: severity }),
  AppExceptions: fc.record({
    ...app,
    ExceptionType: maybe(word),
    OuterMessage: maybe(word),
    Message: maybe(word),
    ProblemId: maybe(word),
    Details: stack,
    SeverityLevel: severity,
  }),
  AppRequests: fc.record({
    ...app,
    Name: maybe(word),
    ResultCode: fc.constantFrom('200', '404', '500', '0', null),
    Success: maybe(fc.boolean()),
    DurationMs: maybe(number),
    Url: maybe(word),
    Id: maybe(word),
  }),
  ContainerLogV2: fc.record({
    ContainerName: maybe(word),
    PodNamespace: maybe(word),
    LogLevel: fc.constantFrom('ERROR', 'WARNING', 'INFO', 'UNKNOWN', 'CRITICAL', null),
    LogMessage: maybe(fc.oneof(word, nested)),
    KubernetesMetadata: maybe(nested),
  }),
  Checkout_CL: fc.record({
    Level: maybe(word),
    Message: maybe(word),
    status: maybe(number),
    Payload: maybe(nested),
    LogEntry: maybe(word),
  }),
};
const TABLES = Object.keys(rowOf);
const stored = fc
  .constantFrom(...TABLES)
  .chain((table) => rowOf[table].map((values) => ({ table, row: azureRow(table, { TimeGenerated: at, ...values }) })));

const typed = fc.oneof(
  word,
  fc.constantFrom(
    'time',
    'ERROR Card',
    'info timeout',
    'at C:',
    'pay (',
    '0',
    '00',
    'user=',
    'http.route',
    'attributes.env',
    's.user',
    '.name',
    'null',
    'k8s',
    'Type',
    ' up',
    'alert ',
    'red',
    'AppTraces',
    'Checkout_CL',
    '2026-12-01T12',
  ),
  fc
    .tuple(word, fc.nat(8), fc.integer({ min: 1, max: 6 }))
    .map(([text, from, length]) => text.slice(from, from + length) || 'x'),
);
const field = fc.constantFrom(
  ...NAMES,
  'severity',
  'Type',
  'PodNamespace',
  'OperationId',
  'KubernetesMetadata',
  'attributes.env',
  'spanId',
  'Url',
  'stack',
  'log.level',
  'route',
);
const term = fc
  .tuple(
    fc.boolean(),
    fc.oneof(
      typed.map((text) => JSON.stringify(text)),
      fc.constantFrom('time*', 'c*d', '*out', 'a*'),
      fc.tuple(field, typed).map(([name, text]) => `${name}:${JSON.stringify(text)}`),
      fc
        .tuple(
          field,
          fc.constantFrom('t*', '*o*', '4*', '5xx', '500', '>=200', '<43', '>5', '[5 TO 500]', 'err', 'true', '>=warn'),
        )
        .map(([name, text]) => `${name}:${text}`),
      field.map((name) => `exists:${name}`),
    ),
  )
  .map(([negate, text]) => `${negate ? '-' : ''}${text}`);
const search = fc
  .array(term, { minLength: 1, maxLength: 3 })
  .chain((terms) => fc.constantFrom(terms.join(' '), terms.join(' OR ')));

test('Azure Monitor: the query matches every row the search does, in every kind of table', async () => {
  let matched = 0;
  let narrowed = 0;
  await fc.assert(
    fc.property(stored, search, ({ table, row }, input) => {
      const query = (filter: string) =>
        runKql(azureStatement({ tables: TABLES, query: filter, ...RANGE, limit: 5, order: 'desc' }), {
          [table]: [row],
        });
      const [whole] = query('');
      const { line } = azureLine(whole);
      const event = parseLogLine(line, 'remote', 1, new Date(RANGE.fromMs));
      const { filter } = azureQuery(input, TABLES);
      const found = query(filter).length === 1;
      if (matchesQuery(event, input)) {
        matched++;
        assert.ok(found, `${input}\n${filter}\n${line}`);
      } else if (!found) narrowed++;
    }),
    fuzz(6000),
  );
  assert.ok(matched > 1000 && narrowed > 1000, `${matched} matched, ${narrowed} narrowed`);
});

test('a search finds what Logline writes itself: a stack, a phrase across level and message, a moved name', () => {
  const rows = {
    AppExceptions: [
      azureRow('AppExceptions', {
        TimeGenerated: at,
        ExceptionType: 'System.InvalidOperationException',
        OuterMessage: 'Payment failed',
        Properties: { name: 'checkout', 'http.route': '/pay' },
        Details: [{ parsedStack: [{ method: 'Shop.Pay', fileName: 'C:\\shop\\Pay.cs', line: 42 }] }],
      }),
    ],
  };
  const found = (input: string) => {
    const { filter } = azureQuery(input, TABLES);
    assert.ok(filter, input);
    return runKql(azureStatement({ tables: TABLES, query: filter, ...RANGE, limit: 5, order: 'desc' }), rows).length;
  };
  for (const input of [
    '"at Shop.Pay (C:"',
    '"error System.Invalid"',
    '"InvalidOperationException: Payment"',
    'attributes.name:checkout',
    'http.route:/pay*',
    'service:AppExceptions',
    '-service:checkout level:error',
  ])
    assert.equal(found(input), 1, input);
  // Logline shows this property as attributes.name, so -name:checkout is a search the row matches.
  assert.equal(azureQuery('-name:checkout', TABLES).filter, '');
  assert.equal(found('"at Shop.Pay (Order.cs"'), 0);
  assert.equal(found('-http.route:/pay'), 0);
});
