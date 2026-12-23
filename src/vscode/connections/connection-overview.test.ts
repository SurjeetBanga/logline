import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadSpan } from '../../core/connections/connection-activity';
import { CONNECTION_KINDS } from '../../core/connections/connection-types';
import { normalizeConnections, type ConnectionConfig } from '../../core/connections/connections';
import type { LogEvent } from '../../core/types';
import { fakeVscode } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

const { connectionFacts, ConnectionOverview } = withVscode(
  fakeVscode().vscode,
  () => require('./connection-overview') as typeof import('./connection-overview'),
);

const NOW = Date.parse('2026-12-22T14:30:30Z');
const MINUTE = Date.parse('2026-12-22T14:20:00Z');
const logs = { table: 'app_logs', timestamp: 'at' };
const server = { host: 'db', port: 5432, database: 'orders', user: 'dev' };
const url = 'http://localhost:9200';
/** One of each type, with the facts the tab shows of it. */
const each: [object, Record<string, string>][] = [
  [
    { type: 'postgres', ...server, logs },
    { Address: 'db:5432/orders', Table: 'app_logs', User: 'dev' },
  ],
  [
    { type: 'mysql', ...server, auth: { kind: 'iam' } },
    { Address: 'db:5432/orders', 'AWS profile': 'Default' },
  ],
  [
    { type: 'mongodb', url: 'mongodb://h/app', database: 'app', logs },
    { Address: 'mongodb://h/app', Database: 'app', Collection: 'app_logs' },
  ],
  [{ type: 'sqlite', path: 'app.db' }, { File: 'app.db' }],
  [
    { type: 'elasticsearch', url, user: 'elastic', logs },
    { Address: url, 'Index pattern': 'app_logs', User: 'elastic' },
  ],
  [
    { type: 'datadog', site: 'datadoghq.eu' },
    { Site: 'datadoghq.eu', Indexes: 'All' },
  ],
  [
    { type: 'cloudwatch', region: 'eu-west-1', logGroups: ['/a', '/b'], profile: 'work' },
    { Region: 'eu-west-1', 'AWS profile': 'work', 'Log groups': '/a\n/b' },
  ],
  [
    { type: 'gcp', project: 'shop-prod', filter: 'severity>=ERROR' },
    { Project: 'shop-prod', Only: 'severity>=ERROR' },
  ],
  [
    { type: 'azure', workspace: '0a1b2c3d-0000-4000-8000-00000000abcd', tables: ['AppTraces', 'X_CL'] },
    { Workspace: '0a1b2c3d-0000-4000-8000-00000000abcd', Tables: 'AppTraces, X_CL' },
  ],
  [
    { type: 'loki', url, selector: '{job="api"}' },
    { Address: url, Streams: '{job="api"}' },
  ],
  [
    { type: 'github-actions', repository: 'a/b' },
    { Repository: 'a/b', Branch: 'The checked-out one' },
  ],
  [
    { type: 'gitlab-ci', url: 'https://gitlab.com', project: 'a/b', branch: 'main' },
    { Address: 'https://gitlab.com', Project: 'a/b', Branch: 'main' },
  ],
  [
    { type: 'splunk', url, indexes: ['web', 'pay*'] },
    { Address: url, 'Sign-in': 'A token', Indexes: 'web, pay*' },
  ],
  [
    { type: 'azure-pipelines', organization: 'acme', project: 'Shop', branch: 'main' },
    { Organization: 'acme', Project: 'Shop', Branch: 'main' },
  ],
];
const make = (fields: object, id = 'x'): ConnectionConfig => normalizeConnections([{ id, label: id, ...fields }])[0];

test('every type says how it is set up, and never its password', () => {
  assert.deepEqual(
    each.map(([fields]) => (fields as ConnectionConfig).type).sort(),
    Object.keys(CONNECTION_KINDS).sort(),
    'a new type needs its facts here',
  );
  for (const [fields, facts] of each) assert.deepEqual(Object.fromEntries(connectionFacts(make(fields))), facts);
});

function overview(
  connections: ConnectionConfig[],
  options: { spans?: Record<string, ReadSpan[]>; events?: Partial<LogEvent>[]; error?: string } = {},
) {
  const asked: unknown[] = [];
  const store = {
    exportEvents: (filter: { serverId?: string }) => {
      asked.push(filter.serverId);
      return (options.events ?? []) as LogEvent[];
    },
  };
  const manager = {
    list: () => connections,
    find: (id: string) => connections.find((connection) => connection.id === id),
    remote: { readSpans: (id: string) => options.spans?.[id] ?? [] },
    problem: () =>
      options.error ? { error: options.error, signIn: { kind: 'keys' as const, ask: 'Keys' as const } } : undefined,
  };
  return { asked, overview: new ConnectionOverview(store as never, manager as never) };
}
const read: ReadSpan = { sessionId: 'run', fromMs: MINUTE, toMs: NOW, kept: 1 };

test('the tab hears each connection’s hour, and nothing is counted for one never read', async () => {
  const connections = [make(each[5][0], 'dd'), make(each[9][0], 'loki'), make(each[10][0], 'ci')];
  const events = [
    {
      id: 1,
      sessionId: 'run',
      level: 'error',
      message: 'npm test failed',
      timestampMs: MINUTE + 5000,
      fields: { run: 7, job: 'test' },
    },
  ];
  const { asked, overview: tab } = overview(connections, { spans: { dd: [read], ci: [read] }, events });
  const answer = await tab.activity(NOW);
  assert.equal(answer.at, NOW);
  assert.deepEqual(answer.found, []);
  assert.deepEqual(asked, ['conn:dd', 'conn:ci']);
  const [datadog, loki, ci] = answer.connections;
  assert.deepEqual(datadog.minutes.filter(Boolean)[0], [1, 1]);
  assert.deepEqual([datadog.readAt, datadog.jobs, datadog.error], [NOW, undefined, undefined]);
  assert.deepEqual([loki.readAt, loki.minutes.some(Boolean)], [undefined, false]);
  assert.deepEqual(ci.jobs, [{ atMs: MINUTE + 5000, name: 'test, run 7', message: 'npm test failed' }]);
  const failed = await overview([connections[0]], { error: 'Datadog refused the keys' }).overview.activity(NOW);
  assert.deepEqual([failed.connections[0].error, failed.connections[0].signIn], ['Datadog refused the keys', true]);
});

test('the logs of a minute come with their run, cut to what a row shows', () => {
  const events = [
    { id: 1, sessionId: 'run', level: 'info', raw: 'x'.repeat(900), timestampMs: MINUTE + 1 },
    { id: 2, sessionId: 'run', level: 'error', message: 'boom', timestampMs: MINUTE + 2 },
  ];
  const { overview: tab } = overview([make(each[5][0], 'dd')], { spans: { dd: [{ ...read, kept: 2 }] }, events });
  const answer = tab.logs('dd', MINUTE + 40_000, NOW);
  assert.deepEqual([answer.fromMs, answer.sessionId, answer.total], [MINUTE, 'run', 2]);
  assert.deepEqual(answer.logs[0], { level: 'error', message: 'boom', atMs: MINUTE + 2 });
  assert.equal(answer.logs[1].message.length, 500);
  // A connection removed meanwhile has none.
  assert.deepEqual(tab.logs('gone', MINUTE, NOW), {
    type: 'connectionLogs',
    connectionId: 'gone',
    fromMs: MINUTE,
    total: 0,
    logs: [],
  });
});
