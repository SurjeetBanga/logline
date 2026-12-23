import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cloudwatchEndpoint,
  isGitBranch,
  isGitHubRepository,
  isGitLabProject,
  connectionIdOf,
  connectionLabel,
  connectionSourceId,
  normalizeConnections,
  logGroupIdentifier,
  openSearchService,
  rangeMs,
  secretKey,
  suggestMapping,
} from './connections';
import { normalizeSetting } from '../settings';

test('connections keep well-formed entries and drop malformed ones and repeated ids', () => {
  const connections = normalizeConnections([
    { id: 'app', type: 'sqlite', path: 'data/app.db', logs: { table: 'logs', timestamp: 'ts', level: 'severity' } },
    { id: 'orders', label: 'Orders', type: 'postgres', database: 'orders', user: 'dev', port: 6543, ssl: true },
    { id: 'app', type: 'sqlite', path: 'other.db' },
    { id: 'no-path', type: 'sqlite' },
    { id: 'no-user', type: 'postgres', database: 'x' },
    { id: 'mysql', type: 'mysql', path: 'x' },
    { type: 'sqlite', path: 'x.db' },
    'not an object',
    ['nor', 'an', 'array'],
    { id: 'bad-mapping', type: 'sqlite', path: 'x.db', logs: { table: 'logs' } },
    { id: 'bad-port', type: 'postgres', database: 'x', user: 'y', port: 70000, timestampFormat: 'x' },
  ]);
  assert.deepEqual(connections, [
    {
      id: 'app',
      label: 'app',
      type: 'sqlite',
      path: 'data/app.db',
      logs: { table: 'logs', timestamp: 'ts', level: 'severity' },
    },
    {
      id: 'orders',
      label: 'Orders',
      type: 'postgres',
      host: 'localhost',
      port: 6543,
      database: 'orders',
      user: 'dev',
      ssl: true,
    },
    // A mapping without a time column is ignored; the connection stays for typed SQL.
    { id: 'bad-mapping', label: 'bad-mapping', type: 'sqlite', path: 'x.db' },
    { id: 'bad-port', label: 'bad-port', type: 'postgres', host: 'localhost', port: 5432, database: 'x', user: 'y' },
  ]);
  assert.deepEqual(normalizeConnections('nope'), []);
  assert.deepEqual(normalizeSetting('connections', [{ id: 'a', type: 'sqlite', path: 'a.db' }], []), [
    { id: 'a', label: 'a', type: 'sqlite', path: 'a.db' },
  ]);
  assert.equal(normalizeSetting('connectionMaxRows', 10, 5000), 100);
  assert.equal(normalizeSetting('connectionTimeoutSeconds', 2.7, 10), 2);
});

test('connection sources, labels, ranges and secret keys', () => {
  assert.equal(connectionSourceId('app'), 'conn:app');
  assert.equal(connectionIdOf('conn:app'), 'app');
  assert.equal(connectionIdOf('file:/x'), undefined);
  assert.equal(connectionIdOf(undefined), undefined);
  assert.equal(connectionLabel({ type: 'sqlite', label: 'app' }), 'SQLite · app');
  assert.equal(connectionLabel({ type: 'postgres', label: 'orders' }), 'Postgres · orders');
  assert.equal(rangeMs('15m'), 900000);
  assert.equal(rangeMs('7d'), 604800000);
  assert.equal(rangeMs('constructor'), undefined);
  assert.equal(rangeMs('2h'), undefined);
  // The same database shares a password across workspaces, whatever each calls it.
  const base = { type: 'postgres' as const, host: 'db', port: 5432, database: 'orders', user: 'dev' };
  assert.equal(secretKey({ ...base, id: 'a', label: 'A' }), secretKey({ ...base, id: 'b', label: 'B' }));
  assert.notEqual(
    secretKey({ ...base, id: 'a', label: 'A' }),
    secretKey({ ...base, id: 'a', label: 'A', user: 'admin' }),
  );
});

test('a mapping is suggested from column names, each column used once', () => {
  assert.deepEqual(
    suggestMapping([
      { name: 'id', type: 'INTEGER' },
      { name: 'created_at', type: 'TEXT' },
      { name: 'severity', type: 'TEXT' },
      { name: 'msg', type: 'TEXT' },
      { name: 'app', type: 'TEXT' },
      { name: 'trace_id', type: 'TEXT' },
    ]),
    { timestamp: 'created_at', level: 'severity', message: 'msg', service: 'app', traceId: 'trace_id' },
  );
  // Without a time-like name, any date or time column is the timestamp.
  assert.deepEqual(
    suggestMapping([
      { name: 'when_it_happened', type: 'timestamp with time zone' },
      { name: 'text', type: 'text' },
    ]),
    { timestamp: 'when_it_happened', message: 'text' },
  );
  assert.deepEqual(suggestMapping([{ name: 'value', type: 'REAL' }]), {});
});

test('MySQL and MongoDB connections are kept, IAM sign-in turns on TLS, and each keeps its secret by what it opens', async () => {
  const { isRdsHost, mongoUrl, rdsRegion } = await import('./connections.js');
  const [billing, aurora, events, badMongo] = normalizeConnections([
    { id: 'billing', type: 'mysql', host: 'db', database: 'billing', user: 'reader' },
    {
      id: 'aurora',
      type: 'postgres',
      host: 'orders.cluster-c9.us-east-1.rds.amazonaws.com',
      database: 'orders',
      user: 'app',
      auth: { kind: 'iam', profile: 'prod', region: 'nowhere' },
    },
    { id: 'events', type: 'mongodb', url: 'mongodb+srv://reader@cluster0.example.net/app?retryWrites=true' },
    { id: 'secret', type: 'mongodb', url: 'mongodb://reader:hunter2@db/app' },
  ]);
  assert.deepEqual(billing, {
    id: 'billing',
    label: 'billing',
    type: 'mysql',
    host: 'db',
    port: 3306,
    database: 'billing',
    user: 'reader',
  });
  assert.deepEqual(aurora, {
    id: 'aurora',
    label: 'aurora',
    type: 'postgres',
    host: 'orders.cluster-c9.us-east-1.rds.amazonaws.com',
    port: 5432,
    database: 'orders',
    user: 'app',
    ssl: true,
    auth: { kind: 'iam', profile: 'prod' },
  });
  assert.deepEqual(events, {
    id: 'events',
    label: 'events',
    type: 'mongodb',
    url: 'mongodb+srv://reader@cluster0.example.net/app?retryWrites=true',
    database: 'app',
  });
  assert.equal(badMongo, undefined, 'a URL with a password is refused');
  assert.equal(connectionLabel(billing), 'MySQL · billing');
  assert.equal(connectionLabel(events), 'MongoDB · events');
  assert.equal(secretKey(billing as never), 'logline.connection.mysql://reader@db:3306/billing');
  assert.equal(secretKey(events as never), 'logline.connection.mongodb://reader@cluster0.example.net/app');
  assert.equal(isRdsHost('orders.cluster-c9.us-east-1.rds.amazonaws.com'), true);
  assert.equal(isRdsHost('db.example.com'), false);
  assert.equal(rdsRegion('billing.cluster-ro-c9.eu-central-1.rds.amazonaws.com'), 'eu-central-1');
  assert.equal(mongoUrl('https://example.com'), undefined);
  // Azure Cosmos DB's own URLs end this way, and a split password still does not pass.
  const cosmos = 'mongodb://acct.mongo.cosmos.azure.com:10255/app?ssl=true&maxIdleTimeMS=120000&appName=@acct@';
  assert.equal(mongoUrl(cosmos)?.database, 'app');
  assert.equal(mongoUrl('mongodb://reader:pa?ss@db/app'), undefined);
  assert.equal(mongoUrl('mongodb://db/app?authSource=admin&x=a@b'), undefined);
});

test('a CloudWatch connection needs a region and log groups, keeps up to 10, and reads its region’s API', () => {
  const groups = Array.from({ length: 12 }, (_, i) => `/aws/lambda/fn-${i}`);
  const [cloudwatch, chinese, local] = normalizeConnections([
    {
      id: 'prod',
      type: 'cloudwatch',
      region: 'us-east-1',
      profile: 'work',
      logGroups: [...groups, groups[0], 'not a group!'],
    },
    { id: 'cn', type: 'cloudwatch', region: 'cn-north-1', logGroups: ['/ecs/api'] },
    { id: 'stack', type: 'cloudwatch', region: 'us-east-1', logGroups: ['/x'], endpoint: 'http://localhost:4566' },
    {
      type: 'cloudwatch',
      region: 'us-east-1',
      logGroups: ['/x'],
      endpoint: 'http://logs.example.com',
    },
  ]);
  assert.equal(cloudwatch.type === 'cloudwatch' && cloudwatch.logGroups.length, 10);
  assert.equal(cloudwatch.type === 'cloudwatch' && cloudwatch.profile, 'work');
  assert.equal(connectionLabel(cloudwatch), 'CloudWatch · prod');
  assert.equal(cloudwatchEndpoint({ region: 'us-east-1' }), 'https://logs.us-east-1.amazonaws.com');
  assert.equal(
    chinese.type === 'cloudwatch' && cloudwatchEndpoint(chinese),
    'https://logs.cn-north-1.amazonaws.com.cn',
  );
  assert.equal(local.type === 'cloudwatch' && cloudwatchEndpoint(local), 'http://localhost:4566');
  // A connection without groups or with a malformed region is dropped; an endpoint over plain http elsewhere is ignored.
  const all = normalizeConnections([
    { id: 'no-groups', type: 'cloudwatch', region: 'us-east-1', logGroups: [] },
    { id: 'bad-region', type: 'cloudwatch', region: 'useast1', logGroups: ['/x'] },
    {
      id: 'remote-http',
      type: 'cloudwatch',
      region: 'us-east-1',
      logGroups: ['/x'],
      endpoint: 'http://logs.example.com',
    },
  ]);
  assert.deepEqual(
    all.map((connection) => connection.id),
    ['remote-http'],
  );
  assert.equal(all[0].type === 'cloudwatch' && all[0].endpoint, undefined);
  // An ARN copied from the console loses its `:*`.
  assert.equal(
    logGroupIdentifier('arn:aws:logs:us-east-1:123456789012:log-group:/aws/lambda/pay:*'),
    'arn:aws:logs:us-east-1:123456789012:log-group:/aws/lambda/pay',
  );
  assert.equal(logGroupIdentifier('two words'), undefined);
});

test('a Loki connection needs an https URL, or http on this machine, and keeps a selector only when it is one', () => {
  const [cloud, local] = normalizeConnections([
    {
      id: 'grafana',
      type: 'loki',
      url: 'https://logs-prod-012.grafana.net/',
      user: '12345',
      tenant: 'a',
      selector: '{job="api"}',
    },
    { id: 'local', type: 'loki', url: 'http://localhost:3100', selector: 'job=api' },
    { id: 'remote-http', type: 'loki', url: 'http://loki.example.com' },
  ]);
  assert.deepEqual(cloud, {
    id: 'grafana',
    label: 'grafana',
    type: 'loki',
    url: 'https://logs-prod-012.grafana.net',
    user: '12345',
    tenant: 'a',
    selector: '{job="api"}',
  });
  assert.deepEqual(local, { id: 'local', label: 'local', type: 'loki', url: 'http://localhost:3100' });
  assert.equal(normalizeConnections([{ id: 'remote-http', type: 'loki', url: 'http://loki.example.com' }]).length, 0);
  // The token is kept for the URL, tenant, and user it opens.
  assert.equal(
    cloud.type === 'loki' && secretKey(cloud),
    'logline.connection.loki:https://logs-prod-012.grafana.net/a/12345',
  );
});

test('a Splunk connection needs its API’s URL, and keeps only names of indexes', () => {
  const [cloud, local] = normalizeConnections([
    { id: 'cloud', type: 'splunk', url: 'https://acme.splunkcloud.com:8089/', indexes: ['web', ' web ', 'a b', 7] },
    { id: 'local', type: 'splunk', url: 'http://localhost:8089', user: 'admin', indexes: 'web' },
    { id: 'plain', type: 'splunk', url: 'http://splunk.acme.dev:8089' },
  ]);
  assert.deepEqual(cloud, {
    id: 'cloud',
    label: 'cloud',
    type: 'splunk',
    url: 'https://acme.splunkcloud.com:8089',
    indexes: ['web'],
  });
  assert.deepEqual(local, { id: 'local', label: 'local', type: 'splunk', url: 'http://localhost:8089', user: 'admin' });
  // A user's password is not the token of a connection without one.
  assert.equal(local.type === 'splunk' && secretKey(local), 'logline.connection.splunk:http://localhost:8089/admin');
});

test('an Elasticsearch connection needs a URL, signs in with AWS only over https, and knows Amazon OpenSearch endpoints', () => {
  const [local, aws] = normalizeConnections([
    {
      id: 'local',
      type: 'elasticsearch',
      url: 'http://localhost:9200',
      user: 'elastic',
      logs: { table: 'logs-*', timestamp: '@timestamp' },
    },
    {
      id: 'aws',
      type: 'elasticsearch',
      url: 'https://search-logs-abc.eu-west-1.es.amazonaws.com',
      user: 'ignored',
      auth: { kind: 'iam', profile: 'work' },
    },
    { id: 'aws-http', type: 'elasticsearch', url: 'http://localhost:9200', auth: { kind: 'iam' } },
  ]);
  assert.deepEqual(local, {
    id: 'local',
    label: 'local',
    type: 'elasticsearch',
    url: 'http://localhost:9200',
    user: 'elastic',
    logs: { table: 'logs-*', timestamp: '@timestamp' },
  });
  assert.deepEqual(aws, {
    id: 'aws',
    label: 'aws',
    type: 'elasticsearch',
    url: 'https://search-logs-abc.eu-west-1.es.amazonaws.com',
    auth: { kind: 'iam', profile: 'work' },
  });
  assert.equal(
    normalizeConnections([{ id: 'x', type: 'elasticsearch', url: 'http://localhost:9200', auth: { kind: 'iam' } }])
      .length,
    0,
  );
  assert.deepEqual(openSearchService('https://search-logs-abc.eu-west-1.es.amazonaws.com'), {
    region: 'eu-west-1',
    service: 'es',
  });
  assert.deepEqual(openSearchService('https://abc123.us-east-1.aoss.amazonaws.com'), {
    region: 'us-east-1',
    service: 'aoss',
  });
  assert.deepEqual(openSearchService('https://my-deployment.es.io'), { service: 'es' });
  // The Elastic Common Schema's names are suggested for the mapping.
  assert.deepEqual(
    suggestMapping([
      { name: '@timestamp', type: 'date' },
      { name: 'log.level', type: 'keyword' },
      { name: 'message', type: 'text' },
      { name: 'service.name', type: 'keyword' },
      { name: 'trace.id', type: 'keyword' },
    ]),
    { timestamp: '@timestamp', level: 'log.level', message: 'message', service: 'service.name', traceId: 'trace.id' },
  );
});

test('a Cloud Logging connection needs a project id, and takes another API only on this machine', () => {
  const [project, local] = normalizeConnections([
    {
      id: 'prod',
      type: 'gcp',
      project: 'shop-prod-1234',
      filter: 'resource.type="k8s_container"',
      serviceField: 'resource.labels.container_name',
    },
    { id: 'fake', type: 'gcp', project: 'example.com:shop-prod', endpoint: 'http://127.0.0.1:8085' },
    { id: 'bad', type: 'gcp', project: 'Shop Prod' },
  ]);
  assert.deepEqual(project, {
    id: 'prod',
    label: 'prod',
    type: 'gcp',
    project: 'shop-prod-1234',
    filter: 'resource.type="k8s_container"',
    serviceField: 'resource.labels.container_name',
  });
  assert.deepEqual(local, {
    id: 'fake',
    label: 'fake',
    type: 'gcp',
    project: 'example.com:shop-prod',
    endpoint: 'http://127.0.0.1:8085',
  });
  const [remote] = normalizeConnections([
    { id: 'x', type: 'gcp', project: 'shop-prod-1234', endpoint: 'https://logging.example.com' },
  ]);
  assert.equal(remote.type === 'gcp' && remote.endpoint, undefined);
  assert.equal(normalizeConnections([{ id: 'bad', type: 'gcp', project: 'Shop Prod' }]).length, 0);
});

test('an Azure Monitor connection needs a workspace id, and never takes a host or an unknown cloud', () => {
  const workspace = '0A1B2C3D-0000-4000-8000-00000000ABCD';
  const [full, plain] = normalizeConnections([
    {
      id: 'gov',
      type: 'azure',
      workspace: ` ${workspace} `,
      cloud: 'usgov',
      tenant: workspace,
      tables: ['AppTraces', 'AppTraces', 'Checkout_CL', 'x | take 1', 7],
      endpoint: 'https://logs.example.com',
    },
    { id: 'prod', type: 'azure', workspace, cloud: 'public', tenant: 'contoso.com/../x', tables: ['a-b'] },
    { id: 'name', type: 'azure', workspace: 'shop-logs' },
    { id: 'cloud', type: 'azure', workspace, cloud: 'mars' },
  ]);
  const id = workspace.toLowerCase();
  assert.deepEqual(full, {
    id: 'gov',
    label: 'gov',
    type: 'azure',
    workspace: id,
    cloud: 'usgov',
    tenant: id,
    tables: ['AppTraces', 'Checkout_CL'],
  });
  assert.deepEqual(plain, { id: 'prod', label: 'prod', type: 'azure', workspace: id });
  assert.equal(normalizeConnections([{ id: 'name', type: 'azure', workspace: 'shop-logs' }]).length, 0);
  assert.equal(normalizeConnections([{ id: 'cloud', type: 'azure', workspace, cloud: 'constructor' }]).length, 0);
});

test('github-actions connections keep a valid repository, branch and local endpoint', () => {
  const [kept] = normalizeConnections([
    {
      id: 'ci',
      type: 'github-actions',
      repository: 'octo/shop',
      branch: 'main',
      endpoint: 'http://localhost:8080/api',
    },
  ]);
  assert.deepEqual(kept, {
    id: 'ci',
    label: 'ci',
    type: 'github-actions',
    repository: 'octo/shop',
    branch: 'main',
    endpoint: 'http://localhost:8080/api',
  });
  assert.equal(normalizeConnections([{ id: 'x', type: 'github-actions', repository: 'shop' }]).length, 0);
  const [loose] = normalizeConnections([
    { id: 'y', type: 'github-actions', repository: 'octo/shop', branch: 'bad..name', endpoint: 'http://example.com' },
  ]);
  assert.equal(loose.type === 'github-actions' && loose.branch, undefined);
  assert.equal(loose.type === 'github-actions' && loose.endpoint, undefined);
  // Requests carry the github.com account's token, so a workspace cannot send them to another host.
  const [remote] = normalizeConnections([
    { id: 'z', type: 'github-actions', repository: 'octo/shop', endpoint: 'https://example.com/api/v3' },
  ]);
  assert.equal(remote.type === 'github-actions' && remote.endpoint, undefined);
});

test('gitlab-ci connections keep a valid project, branch and https GitLab, gitlab.com by default', () => {
  const [kept, defaulted] = normalizeConnections([
    { id: 'ci', type: 'gitlab-ci', url: 'https://gitlab.example.com/', project: 'group/sub/shop', branch: 'main' },
    { id: 'pub', type: 'gitlab-ci', project: 'group/shop', branch: 'bad..name' },
  ]);
  assert.deepEqual(kept, {
    id: 'ci',
    label: 'ci',
    type: 'gitlab-ci',
    url: 'https://gitlab.example.com',
    project: 'group/sub/shop',
    branch: 'main',
  });
  assert.deepEqual(defaulted, {
    id: 'pub',
    label: 'pub',
    type: 'gitlab-ci',
    url: 'https://gitlab.com',
    project: 'group/shop',
  });
  // A token goes to the GitLab named, so plain http is allowed only on this machine.
  assert.equal(
    normalizeConnections([{ id: 'x', type: 'gitlab-ci', url: 'http://gitlab.example.com', project: 'a/b' }]).length,
    0,
  );
  assert.equal(normalizeConnections([{ id: 'x', type: 'gitlab-ci', project: 'shop' }]).length, 0);
  // One token serves every project on its GitLab.
  assert.equal(kept.type === 'gitlab-ci' && secretKey(kept), 'logline.connection.gitlab-ci:https://gitlab.example.com');
});

test('isGitLabProject', () => {
  for (const ok of ['a/b', 'group/sub/shop', 'my_group/shop.v2', 'a/_x', '1/2'])
    assert.equal(isGitLabProject(ok), true, ok);
  for (const bad of ['', 'a', 'a/', '/b', '-a/b', 'a//b', 'a/..', 'a/b.', 'a b/c', 'a/b.git', `a/${'b'.repeat(260)}`])
    assert.equal(isGitLabProject(bad), false, bad);
});

test('isGitHubRepository and isGitBranch', () => {
  for (const ok of ['a/b', 'octo-org/shop.v2', 'a/_x', 'a/.github']) assert.equal(isGitHubRepository(ok), true, ok);
  for (const bad of ['', 'a', 'a/', '/b', '-a/b', 'a/b/c', 'a/..', 'a/.', 'a b/c', `${'a'.repeat(40)}/b`])
    assert.equal(isGitHubRepository(bad), false, bad);
  for (const ok of ['main', 'feat/x', 'release-1.2', 'a@b']) assert.equal(isGitBranch(ok), true, ok);
  for (const bad of [
    '-x',
    '/x',
    '.x',
    'a..b',
    'a b',
    'a~',
    'a^',
    'a:b',
    'a?',
    'a*',
    'a[',
    'a\\b',
    'x/',
    'x.lock',
    'a@{b',
    'a'.repeat(256),
  ])
    assert.equal(isGitBranch(bad), false, bad);
});
