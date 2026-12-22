import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AzureConnection } from '../../core/connections/connections';
import { extractExceptions } from '../../core/errors/exceptions';
import { parseLogLine } from '../../core/log-event';
import { CONTRACT_START, describeConnector, type ContractLog } from '../../test/connector-contract';
import { azureError, azureRow, startFakeAzure } from '../../test/fake-azure';
import { AzureConnector, azureLine, type AzureAuth } from './azure';

const WORKSPACE = '0a1b2c3d-0000-4000-8000-00000000abcd';
// Built at runtime: token-shaped literals look like leaked secrets to scanners.
const TOKEN = ['eyJ0', 'test', 'token'].join('.');
const auth: AzureAuth = { token: async () => TOKEN };
const connection = (extra: Partial<AzureConnection> = {}): AzureConnection => ({
  id: 'prod',
  label: 'prod',
  type: 'azure',
  workspace: WORKSPACE,
  ...extra,
});
const RANGE = { fromMs: CONTRACT_START, toMs: CONTRACT_START + 3600000 };
const time = (seconds: number) => new Date(CONTRACT_START + seconds * 1000).toISOString();
const fieldsOf = (line: string) => JSON.parse(line) as Record<string, unknown>;

/** Logs spread over the default tables, as an application and its containers would write them. */
const asRows = (logs: ContractLog[]) => {
  const tables: Record<string, Record<string, unknown>[]> = { AppTraces: [], ContainerLogV2: [], AppRequests: [] };
  logs.forEach((log, i) => {
    const TimeGenerated = new Date(log.timeMs).toISOString();
    if (i % 2)
      tables.AppTraces.push(
        azureRow('AppTraces', {
          TimeGenerated,
          Message: log.message,
          SeverityLevel: log.level === 'error' ? 3 : 1,
          AppRoleName: log.service,
          OperationId: log.traceId,
        }),
      );
    else
      tables.ContainerLogV2.push(
        azureRow('ContainerLogV2', {
          TimeGenerated,
          LogMessage: { msg: log.message, level: log.level, traceId: log.traceId },
          ContainerName: log.service,
        }),
      );
  });
  return tables;
};

describeConnector('azure', async (logs) => {
  const fake = await startFakeAzure({ workspace: WORKSPACE, tables: asRows(logs), token: TOKEN });
  return {
    connector: new AzureConnector(connection(), () => 5000, { auth, base: fake.url }),
    rateLimit: () =>
      fake.state.next.push(azureError(429, 'ThrottledError', 'Too many requests', undefined, { 'retry-after': '12' })),
    close: fake.close,
  };
});

/** What one row becomes, fetched by a search, and by a typed query that returns the row as its table has it. */
async function fetched(table: string, values: Record<string, unknown>) {
  const fake = await startFakeAzure({
    workspace: WORKSPACE,
    tables: { [table]: [azureRow(table, { TimeGenerated: time(5), ...values })] },
  });
  try {
    const connector = new AzureConnector(connection({ tables: [table] }), () => 5000, { auth, base: fake.url });
    const [searched, typed] = await Promise.all(
      [{ query: '' }, { query: '', native: table }].map((query) =>
        connector.fetchLogs({ ...query, ...RANGE, limit: 5, order: 'desc' }),
      ),
    );
    assert.equal(searched.records.length, 1);
    assert.equal(searched.records[0].timeMs, CONTRACT_START + 5000);
    const [fields, again] = [searched, typed].map((result) => fieldsOf(result.records[0].line));
    for (const name of ['timestamp', 'level', 'message', 'service', 'traceId', 'status', 'durationMs', 'stack'])
      assert.deepEqual(again[name] ?? (name === 'service' ? table : undefined), fields[name], `${name}, typed`);
    return { fields, event: parseLogLine(searched.records[0].line, 'remote', 1, new Date()) };
  } finally {
    await fake.close();
  }
}

test('a trace keeps its severity, role, operation, and custom properties', async () => {
  const { fields, event } = await fetched('AppTraces', {
    Message: 'cart is slow',
    SeverityLevel: 2,
    AppRoleName: 'checkout',
    OperationId: 'abc123',
    ParentId: 'span1',
    Properties: { orderId: 'A-17', service: 'from-property', tags: 'env:prod' },
    Measurements: { items: 3 },
    IKey: 'noise',
  });
  assert.equal(event.level, 'warn');
  assert.equal(event.message, 'cart is slow');
  assert.equal(fields.service, 'checkout');
  assert.equal(fields.traceId, 'abc123');
  assert.equal(fields.spanId, 'span1');
  assert.equal(event.fields?.orderId, 'A-17');
  assert.equal(event.fields?.items, 3);
  assert.equal(event.fields?.['attributes.service'], 'from-property');
  assert.equal(event.fields?.Type, 'AppTraces');
  for (const hidden of ['TenantId', 'IKey', 'Message', 'Properties', 'logText', 'logRow', 'logTable'])
    assert.ok(!(hidden in fields), hidden);
});

test('an exception names its type and message, with its parsed frames as a stack', async () => {
  const { fields, event } = await fetched('AppExceptions', {
    ExceptionType: 'System.InvalidOperationException',
    OuterMessage: 'Payment failed',
    Details: [
      {
        message: 'Payment failed',
        parsedStack: [
          { assembly: 'Shop', method: 'Shop.Checkout.Pay', level: 0, line: 42, fileName: '/src/Pay.cs' },
          { assembly: 'Shop', method: 'Shop.Program.Main', level: 1, line: 0 },
        ],
      },
    ],
  });
  assert.equal(event.level, 'error');
  assert.equal(event.message, 'System.InvalidOperationException: Payment failed');
  assert.equal(
    fields.stack,
    'System.InvalidOperationException: Payment failed\n    at Shop.Checkout.Pay (/src/Pay.cs:42)\n    at Shop.Program.Main',
  );
  const [block] = extractExceptions(event);
  assert.deepEqual(block.lines[1].source, { file: '/src/Pay.cs', line: 42, column: 1 });
  // Details that are not in the documented shape are kept as they are.
  const odd = await fetched('AppExceptions', { ExceptionType: 'Error', Details: [{ parsedStack: 'no' }] });
  assert.deepEqual(odd.fields.Details, [{ parsedStack: 'no' }]);
  assert.equal(odd.event.message, 'Error');
});

test('a request is an error when it failed, with its status, duration, and URL', async () => {
  const { fields, event } = await fetched('AppRequests', {
    Name: 'POST /pay',
    ResultCode: '503',
    Success: false,
    DurationMs: 1250.5,
    Url: 'https://shop.example/pay',
    Id: 'span2',
    ParentId: 'span1',
  });
  assert.deepEqual(
    [event.level, event.message, fields.status, fields.durationMs, fields.url, fields.spanId, fields.parentSpanId],
    ['error', 'POST /pay 503', 503, 1250.5, 'https://shop.example/pay', 'span2', 'span1'],
  );
  assert.equal(fields.service, 'AppRequests', 'the table, when no role is named');
});

test('a container line is its JSON’s message, level, and fields, or its text', async () => {
  const json = await fetched('ContainerLogV2', {
    LogMessage: { msg: '\x1b[31mdeclined\x1b[0m', level: 'error', orderId: 'A-17', cart: { items: 3 } },
    LogLevel: 'UNKNOWN',
    ContainerName: 'payments',
    PodNamespace: 'shop',
    KubernetesMetadata: { podLabels: { app: 'payments' } },
  });
  assert.deepEqual([json.event.level, json.event.message, json.fields.service], ['error', 'declined', 'payments']);
  assert.equal(json.event.fields?.['cart.items'], 3);
  assert.equal(json.event.fields?.PodNamespace, 'shop');
  assert.equal(json.event.fields?.app, 'payments');
  const plain = await fetched('ContainerLogV2', { LogMessage: 'listening on 8080', LogLevel: 'INFO' });
  assert.deepEqual([plain.event.level, plain.event.message], ['info', 'listening on 8080']);
});

test('a table Logline does not know is read by the usual names of its columns', async () => {
  const { fields, event } = await fetched('Syslog', {
    SyslogMessage: 'disk full',
    SeverityLevel: 'crit',
    ProcessName: 'kernel',
    Computer: 'vm-1',
  });
  assert.deepEqual([event.level, event.message, fields.service], ['fatal', 'disk full', 'kernel']);
  assert.equal(fields.Computer, 'vm-1');
});

test('a row reads the same whatever order the store returns its columns in', () => {
  const row = { TimeGenerated: time(0), Type: 'AppTraces', message: 'x', Properties: { b: 1, a: 2 }, Zone: 1, Area: 2 };
  const turned = {
    Area: 2,
    Properties: { a: 2, b: 1 },
    Zone: 1,
    message: 'x',
    Type: 'AppTraces',
    TimeGenerated: time(0),
  };
  assert.equal(azureLine({ logRow: row }).line, azureLine({ logRow: turned }).line);
});

test('a typed query reads the tables, and one that counts keeps its result, though it has no time', async () => {
  const fake = await startFakeAzure({ workspace: WORKSPACE, tables: asRows(contract(4)) });
  try {
    const connector = new AzureConnector(connection(), () => 5000, { auth, base: fake.url });
    const result = await connector.fetchLogs({
      query: 'ignored',
      native: '| where level == "error" | summarize errors = count()',
      ...RANGE,
      limit: 5,
      order: 'desc',
    });
    assert.deepEqual(
      result.records.map((record) => [fieldsOf(record.line).errors, record.timeMs]),
      [[2, undefined]],
    );
    const request = fake.state.requests.at(-1)!;
    // Turning KQL on starts from what the search was sent as, which finds the same logs.
    const { statement } = await connector.preview('level:error service:checkout -"log 2"');
    const again = await connector.fetchLogs({ query: '', native: statement, ...RANGE, limit: 5, order: 'desc' });
    assert.deepEqual(
      again.records.map((record) => fieldsOf(record.line).message),
      ['log 0'],
    );
    assert.equal(request.body.timespan, `${time(0)}/${time(3600)}`);
    assert.match(String(request.body.query), /\| top 5 by TimeGenerated desc$/);
    assert.equal(request.headers.prefer, 'wait=5');
  } finally {
    await fake.close();
  }
});

test('the token is asked for at each search, for the connection’s cloud and directory, and a tail never asks to sign in', async () => {
  const asked: unknown[] = [];
  const urls: string[] = [];
  const tenant = '99999999-0000-4000-8000-000000000000';
  const make = (extra: Partial<AzureConnection>) =>
    new AzureConnector(connection(extra), () => 5000, {
      auth: {
        token: async (request) => {
          asked.push(request);
          return TOKEN;
        },
      },
      fetcher: async (url) => {
        urls.push(url);
        return new Response('', { status: 200 });
      },
    });
  const none = await make({ tenant }).fetchLogs({ query: '', ...RANGE, limit: 5, order: 'desc' });
  assert.deepEqual(none.records, [], 'a workspace no log ever reached answers with nothing');
  await make({ cloud: 'usgov' }).fetchLogs({ query: '', fromMs: 0, limit: 5, order: 'asc' });
  await make({ cloud: 'china' }).test();
  assert.deepEqual(asked, [
    { cloud: 'public', tenant, interactive: true },
    { cloud: 'usgov', interactive: false },
    { cloud: 'china', interactive: true },
  ]);
  assert.deepEqual(
    urls,
    ['https://api.loganalytics.azure.com', 'https://api.loganalytics.us', 'https://api.loganalytics.azure.cn'].map(
      (host) => `${host}/v1/workspaces/${WORKSPACE}/query`,
    ),
  );
  // An answer that points to another host is not followed with the token.
  const refused = new AzureConnector(connection(), () => 5000, {
    auth: { token: async () => Promise.reject(new Error('Sign in first')) },
  });
  await assert.rejects(refused.test(), { message: 'Sign in first' });
});

test('a redirect is refused, so the token stays with the API', async () => {
  const other = await startFakeAzure({ workspace: WORKSPACE, tables: {} });
  const fake = await startFakeAzure({ workspace: WORKSPACE, tables: {} });
  fake.state.next.push({
    status: 307,
    payload: '',
    headers: { location: `${other.url}/v1/workspaces/${WORKSPACE}/query` },
  });
  try {
    const connector = new AzureConnector(connection(), () => 5000, { auth, base: fake.url });
    await assert.rejects(connector.test(), /Could not reach Azure Monitor/);
    assert.equal(other.state.requests.length, 0);
  } finally {
    await Promise.all([fake.close(), other.close()]);
  }
});

test('a test names the tables the workspace does not have', async () => {
  const fake = await startFakeAzure({ workspace: WORKSPACE, tables: { AppTraces: [], AppRequests: [] } });
  try {
    const connector = new AzureConnector(connection(), () => 5000, { auth, base: fake.url });
    assert.equal(
      await connector.test(),
      'Azure Monitor · workspace readable, 0 logs in the last hour · not in this workspace: AppExceptions, ContainerLogV2',
    );
    // A search reads the ones it has.
    assert.deepEqual((await connector.fetchLogs({ query: 'x', ...RANGE, limit: 5, order: 'desc' })).records, []);
    const wrong = new AzureConnector(connection({ tables: ['Nope_CL'] }), () => 5000, { auth, base: fake.url });
    await assert.rejects(
      wrong.test(),
      /has none of the tables this connection searches: .*Edit the connection, and set Tables/,
    );
    await assert.rejects(
      wrong.fetchLogs({ query: '', native: 'Nope_CL | take 5', ...RANGE, limit: 5, order: 'desc' }),
      /A table or column in the query is not in the workspace: .*'Nope_CL'/,
    );
  } finally {
    await fake.close();
  }
});

test('a part of a result is kept, with why the rest is missing', async () => {
  const fake = await startFakeAzure({ workspace: WORKSPACE, tables: asRows(contract(4)) });
  fake.state.partial = {
    code: 'PartialError',
    message: 'There were some errors when processing your query.',
    details: [{ code: 'EngineError', message: 'Query result set has exceeded the internal record count limit' }],
  };
  try {
    const connector = new AzureConnector(connection(), () => 5000, { auth, base: fake.url });
    const result = await connector.fetchLogs({ query: '', ...RANGE, limit: 10, order: 'desc' });
    assert.equal(result.records.length, 4);
    assert.equal(
      result.partial,
      'Azure Monitor returned only a part of what matched: Query result set has exceeded the internal record count limit. Search a shorter range, or narrow the search.',
    );
  } finally {
    await fake.close();
  }
});

test('each refusal says what to do about it', async () => {
  const fake = await startFakeAzure({ workspace: WORKSPACE, tables: { AppTraces: [] } });
  try {
    const fail = async (answer: ReturnType<typeof azureError>, extra: Partial<AzureConnection> = {}) => {
      fake.state.next.push(answer);
      const connector = new AzureConnector(connection(extra), () => 5000, { auth, base: fake.url });
      return connector.fetchLogs({ query: '', ...RANGE, limit: 5, order: 'desc' }).then(
        () => assert.fail('it answered'),
        (error: Error & { retryAfterMs?: number }) => error,
      );
    };
    const message = async (...args: Parameters<typeof fail>) => (await fail(...args)).message;
    assert.match(
      await message(azureError(404, 'WorkspaceNotFoundError', 'The workspace could not be found')),
      new RegExp(
        `has no workspace ${WORKSPACE} in Azure\\. Check the Workspace ID .* set the connection’s Directory ID`,
      ),
    );
    assert.match(
      await message(azureError(403, 'InsufficientAccessError', 'The provided credentials have insufficient access')),
      /may not read workspace .* needs the Log Analytics Reader role, which can take some minutes/,
    );
    assert.match(
      await message(azureError(403, 'InvalidAuthenticationToken', 'wrong issuer'), { tenant: WORKSPACE }),
      /check the connection’s Directory ID/,
    );
    assert.match(
      await message(azureError(401, 'AuthenticationFailed', 'Token expired')),
      /did not accept the sign-in: Token expired\. Sign out of Microsoft from the Accounts menu/,
    );
    assert.match(
      await message(
        azureError(400, 'BadArgumentError', 'bad', { message: "Table 'X' is a Basic Logs table and is not supported" }),
      ),
      /Leave that table out of the connection’s Tables/,
    );
    assert.match(await message(azureError(504, 'GatewayTimeout', 'x')), /Search a shorter range/);
    assert.equal(await message(azureError(500, 'InternalServerError', 'oops')), 'Azure Monitor answered 500: oops');
    const soon = await fail(azureError(429, 'ThrottledError', 'slow down', undefined, { 'retry-after': '12' }));
    assert.equal(soon.retryAfterMs, 12000);
    assert.equal((await fail(azureError(429, 'ThrottledError', 'slow down'))).retryAfterMs, 30000);
    assert.equal(
      (await fail(azureError(429, 'x', 'x', undefined, { 'retry-after': new Date(Date.now() + 9e6).toUTCString() })))
        .retryAfterMs,
      600000,
      'never longer than ten minutes',
    );
    fake.state.next.push({ status: 200, payload: '<html>proxy</html>' });
    const connector = new AzureConnector(connection(), () => 5000, { auth, base: fake.url });
    await assert.rejects(connector.test(), /not JSON/);
    await assert.rejects(
      connector.fetchLogs({ query: '', native: 'AppTraces | where ((', ...RANGE, limit: 5, order: 'desc' }),
      /^Error: Azure Monitor could not run the query: .* \(line 1\)$/,
    );
  } finally {
    await fake.close();
  }
});

const contract = (count: number): ContractLog[] =>
  Array.from({ length: count }, (_, i) => ({
    timeMs: CONTRACT_START + i * 1000,
    level: i % 2 ? 'info' : 'error',
    message: `log ${i}`,
    service: 'checkout',
    traceId: `trace${i}`,
  }));
