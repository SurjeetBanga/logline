import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  keepUnmodeled,
  applyUrl,
  draftFromConnection,
  draftUrl,
  emptyDraft,
  normalizeDraft,
  normalizeMapping,
  readDraft,
  sampleText,
  withoutPassword,
  suggestedLabel,
  suggestsIam,
  type FormDraft,
} from './connection-form';
import { normalizeConnections, type ConnectionConfig } from './connections';

const secret = (name: string) => ['s3', name, '1234'].join('-');

const postgres: ConnectionConfig = {
  id: 'pg',
  label: 'Orders',
  type: 'postgres',
  host: 'db.example.com',
  port: 6543,
  user: 'dev',
  database: 'orders',
  ssl: true,
  auth: { kind: 'iam', profile: 'work' },
};
const mysql: ConnectionConfig = {
  id: 'my',
  label: 'Shop',
  type: 'mysql',
  host: 'mysql.local',
  port: 3306,
  user: 'root',
  database: 'shop',
};
const mongo: ConnectionConfig = {
  id: 'mg',
  label: 'Events',
  type: 'mongodb',
  url: 'mongodb+srv://dev@cluster.example.net/events?retryWrites=true',
  database: 'events',
};
const sqlite: ConnectionConfig = { id: 'sq', label: 'Local', type: 'sqlite', path: 'data/app.db' };
const datadog: ConnectionConfig = { id: 'dd', label: 'Prod', type: 'datadog', site: 'datadoghq.eu' };

test('emptyDraft uses the default port of each type', () => {
  assert.equal(emptyDraft().type, 'postgres');
  assert.equal(emptyDraft('postgres').port, '5432');
  assert.equal(emptyDraft('mysql').port, '3306');
  assert.equal(emptyDraft('mongodb').port, '5432');
  assert.equal(emptyDraft('datadog').site, 'datadoghq.com');
  assert.equal(emptyDraft('postgres').auth, 'password');
});

test('draftFromConnection spreads each connection type over the form fields', () => {
  const pg = draftFromConnection(postgres);
  assert.deepEqual(
    { host: pg.host, port: pg.port, user: pg.user, database: pg.database, ssl: pg.ssl, auth: pg.auth },
    { host: 'db.example.com', port: '6543', user: 'dev', database: 'orders', ssl: true, auth: 'iam' },
  );
  assert.equal(pg.profile, 'work');
  assert.equal(pg.label, 'Orders');
  assert.equal(pg.password, '');

  const my = draftFromConnection(mysql);
  assert.equal(my.type, 'mysql');
  assert.equal(my.auth, 'password');
  assert.equal(my.ssl, false);
  assert.equal(my.profile, '');

  assert.equal(draftFromConnection(mongo).url, mongo.type === 'mongodb' ? mongo.url : '');
  assert.equal(draftFromConnection(sqlite).path, 'data/app.db');
  assert.equal(draftFromConnection(datadog).site, 'datadoghq.eu');
});

test('readDraft(draftFromConnection(c)) gives back an equivalent connection', () => {
  for (const connection of [postgres, mysql, mongo, sqlite, datadog]) {
    const draft = draftFromConnection(connection);
    const result = readDraft(draft, { secret: true });
    assert.deepEqual(result.errors, {}, connection.type);
    assert.deepEqual(result.connection, { ...connection, id: 'draft', label: 'draft' }, connection.type);
  }
});

test('readDraft names missing server fields', () => {
  const result = readDraft({ ...emptyDraft(), host: ' ', user: '', database: '' });
  assert.deepEqual(Object.keys(result.errors).sort(), ['database', 'host', 'user']);
  assert.equal(result.connection, undefined);
});

test('readDraft rejects ports outside 1 to 65535 and non-numbers', () => {
  const ok = { ...emptyDraft(), user: 'u', database: 'd' };
  for (const port of ['0', '70000', 'abc', '', '1.5', '-1']) {
    const result = readDraft({ ...ok, port });
    assert.ok(result.errors.port, port);
    assert.equal(result.connection, undefined, port);
  }
  for (const port of ['1', '65535']) assert.deepEqual(readDraft({ ...ok, port }).errors, {}, port);
});

test('readDraft checks MongoDB URLs', () => {
  const draft = emptyDraft('mongodb');
  assert.ok(readDraft(draft).errors.url);
  assert.ok(readDraft({ ...draft, url: 'mongodb://dev@host' }).errors.database?.includes('database'));
  assert.ok(readDraft({ ...draft, url: 'mongodb://dev:pw@host/app' }).errors.url);
  assert.ok(readDraft({ ...draft, url: 'http://host/app' }).errors.url);
  const good = readDraft({ ...draft, url: ' mongodb://dev@host/app ' });
  assert.deepEqual(good.errors, {});
  assert.equal(good.connection?.type === 'mongodb' && good.connection.database, 'app');
});

test('readDraft requires a SQLite path', () => {
  assert.ok(readDraft(emptyDraft('sqlite')).errors.path);
  const result = readDraft({ ...emptyDraft('sqlite'), path: ' a/b.db ' });
  assert.deepEqual(result.connection, { id: 'draft', label: 'draft', type: 'sqlite', path: 'a/b.db' });
});

test('readDraft checks the Datadog site and requires keys unless saved', () => {
  const draft = emptyDraft('datadog');
  assert.ok(readDraft({ ...draft, site: 'example.com' }).errors.site);
  assert.ok(readDraft({ ...draft, site: 'http://example.com' }).errors.site);
  assert.deepEqual(Object.keys(readDraft(draft).errors).sort(), ['apiKey', 'appKey']);
  assert.deepEqual(readDraft(draft, { secret: true }).errors, {});
  assert.equal(readDraft(draft, { secret: true }).keys, undefined);

  const apiKey = secret('api');
  const appKey = secret('app');
  assert.deepEqual(Object.keys(readDraft({ ...draft, apiKey }, { secret: true }).errors), ['appKey']);
  assert.deepEqual(readDraft({ ...draft, apiKey: ` ${apiKey} `, appKey }).keys, { apiKey, appKey });

  const token = secret('token');
  const kind = { ...draft, keyKind: 'token' as const };
  assert.ok(readDraft(kind).errors.token);
  assert.deepEqual(readDraft(kind, { secret: true }).errors, {});
  assert.deepEqual(readDraft({ ...kind, token }).keys, { token });
});

test('readDraft makes IAM sign-in use TLS and records the profile', () => {
  const base = { ...emptyDraft(), user: 'u', database: 'd', ssl: false };
  const iam = readDraft({ ...base, auth: 'iam', profile: 'work' });
  assert.deepEqual(iam.errors, {});
  assert.equal(iam.connection?.type === 'postgres' && iam.connection.ssl, true);
  assert.deepEqual(iam.connection?.type === 'postgres' && iam.connection.auth, { kind: 'iam', profile: 'work' });
  const noProfile = readDraft({ ...base, auth: 'iam' });
  assert.deepEqual(noProfile.connection?.type === 'postgres' && noProfile.connection.auth, { kind: 'iam' });
  const plain = readDraft(base);
  assert.equal(plain.connection?.type === 'postgres' && plain.connection.auth, undefined);
  assert.equal(plain.connection?.type === 'postgres' && plain.connection.ssl, undefined);
});

test('readDraft returns a password only for servers that use one', () => {
  const password = secret('password');
  const server = { ...emptyDraft(), user: 'u', database: 'd', password };
  assert.equal(readDraft(server).password, password);
  assert.equal(readDraft({ ...server, type: 'mysql' }).password, password);
  assert.equal(readDraft({ ...emptyDraft('mongodb'), url: 'mongodb://u@h/app', password }).password, password);
  assert.equal(readDraft({ ...emptyDraft('sqlite'), path: 'a.db', password }).password, undefined);
  assert.equal(readDraft({ ...emptyDraft('datadog'), password }, { secret: true }).password, undefined);
  assert.equal(readDraft({ ...server, password: '' }).password, undefined);
});

test('readDraft ignores the label', () => {
  const draft = draftFromConnection(postgres);
  const first = readDraft(draft);
  const renamed = readDraft({ ...draft, label: 'Something else' });
  assert.equal(JSON.stringify(first.connection), JSON.stringify(renamed.connection));
  assert.equal(first.connection?.label, 'draft');
});

test('applyUrl spreads a Postgres URL over the fields and moves its password', () => {
  const password = secret('pw');
  const draft = emptyDraft();
  const next = applyUrl(draft, `postgres://dev:${password}@db.example.com:6543/orders?sslmode=require`);
  assert.ok(next);
  assert.deepEqual(
    { host: next.host, port: next.port, user: next.user, database: next.database, ssl: next.ssl },
    { host: 'db.example.com', port: '6543', user: 'dev', database: 'orders', ssl: true },
  );
  assert.equal(next.password, password);
  assert.equal(next.url, '');
  const noPassword = applyUrl({ ...draft, password: 'typed' }, 'postgresql://dev@h/orders');
  assert.equal(noPassword?.password, 'typed');
  assert.equal(noPassword?.ssl, false);
  assert.equal(noPassword?.port, '5432');
});

test('applyUrl uses the MySQL default port', () => {
  const next = applyUrl(emptyDraft('mysql'), 'mysql://root@h/shop');
  assert.equal(next?.port, '3306');
  assert.equal(next?.database, 'shop');
  assert.equal(applyUrl(emptyDraft('mysql'), 'postgres://u@h/d'), undefined);
});

test('applyUrl strips a MongoDB password from the URL', () => {
  const password = secret('mongo');
  const next = applyUrl(emptyDraft('mongodb'), `mongodb://dev:${password}@host/app?tls=true`);
  assert.equal(next?.url, 'mongodb://dev@host/app?tls=true');
  assert.equal(next?.password, password);
  assert.equal(applyUrl(emptyDraft('mongodb'), 'mongodb://dev@host/app')?.password, '');
});

test('applyUrl returns undefined for invalid input and for other types', () => {
  assert.equal(applyUrl(emptyDraft(), 'not a url'), undefined);
  assert.equal(applyUrl(emptyDraft(), 'postgres://dev@host'), undefined);
  assert.equal(applyUrl(emptyDraft('mongodb'), 'mongodb://'), undefined);
  assert.equal(applyUrl(emptyDraft('sqlite'), 'postgres://u@h/d'), undefined);
  assert.equal(applyUrl(emptyDraft('datadog'), 'postgres://u@h/d'), undefined);
});

test('draftUrl omits default ports and adds the TLS query of each dialect', () => {
  const pg: FormDraft = { ...emptyDraft(), host: 'h', user: 'u', database: 'd' };
  assert.equal(draftUrl(pg), 'postgres://u@h/d');
  assert.equal(draftUrl({ ...pg, port: '6543' }), 'postgres://u@h:6543/d');
  assert.equal(draftUrl({ ...pg, ssl: true }), 'postgres://u@h/d?sslmode=require');
  assert.equal(draftUrl({ ...pg, auth: 'iam' }), 'postgres://u@h/d?sslmode=require');
  const my: FormDraft = { ...pg, type: 'mysql', port: '3306' };
  assert.equal(draftUrl(my), 'mysql://u@h/d');
  assert.equal(draftUrl({ ...my, port: '5432' }), 'mysql://u@h:5432/d');
  assert.equal(draftUrl({ ...my, ssl: true }), 'mysql://u@h/d?ssl-mode=REQUIRED');
});

test('draftUrl encodes the user and database and falls back to the default port', () => {
  const pg: FormDraft = { ...emptyDraft(), host: ' h ', user: 'a b@c', database: 'x/y?z' };
  assert.equal(draftUrl(pg), 'postgres://a%20b%40c@h/x%2Fy%3Fz');
  assert.equal(draftUrl({ ...pg, port: 'abc' }), 'postgres://a%20b%40c@h/x%2Fy%3Fz');
  assert.equal(draftUrl({ ...pg, type: 'mysql', port: '' }), 'mysql://a%20b%40c@h/x%2Fy%3Fz');
});

test('draftUrl is empty while the draft is incomplete', () => {
  const pg: FormDraft = { ...emptyDraft(), host: 'h', user: 'u', database: 'd' };
  assert.equal(draftUrl({ ...pg, host: ' ' }), '');
  assert.equal(draftUrl({ ...pg, user: '' }), '');
  assert.equal(draftUrl({ ...pg, database: '' }), '');
});

test('suggestedLabel names a connection after what it opens', () => {
  assert.equal(suggestedLabel({ ...emptyDraft(), database: ' orders ' }), 'orders');
  assert.equal(suggestedLabel({ ...emptyDraft('mysql'), database: 'shop' }), 'shop');
  assert.equal(suggestedLabel({ ...emptyDraft('mongodb'), url: 'mongodb://h/events' }), 'events');
  assert.equal(suggestedLabel(emptyDraft('mongodb')), '');
  assert.equal(suggestedLabel(emptyDraft('datadog')), 'prod');
  const file = (path: string) => suggestedLabel({ ...emptyDraft('sqlite'), path });
  assert.equal(file('data/app.db'), 'app');
  assert.equal(file('C:\\work\\logs.sqlite'), 'logs');
  assert.equal(file('/x/y/z.SQLITE3'), 'z');
  assert.equal(file('a.db3'), 'a');
  assert.equal(file('plain'), 'plain');
  assert.equal(file(''), '');
});

test('suggestsIam is true for RDS and Aurora hosts of Postgres and MySQL', () => {
  const host = 'mydb.abc123.us-east-1.rds.amazonaws.com';
  assert.equal(suggestsIam({ ...emptyDraft(), host }), true);
  assert.equal(suggestsIam({ ...emptyDraft('mysql'), host: ` ${host} ` }), true);
  assert.equal(suggestsIam({ ...emptyDraft(), host: 'localhost' }), false);
  assert.equal(suggestsIam({ ...emptyDraft('mongodb'), host }), false);
});

test('normalizeDraft rejects values that are not drafts', () => {
  for (const value of [null, undefined, 'x', 3, [], {}, { type: 'oracle' }])
    assert.equal(normalizeDraft(value), undefined);
});

test('normalizeDraft keeps fields of the right type and drops the rest', () => {
  const draft = normalizeDraft({
    type: 'mysql',
    host: 'h',
    port: 3307,
    user: 'u',
    ssl: 'yes',
    database: 'x'.repeat(4097),
    path: 'p'.repeat(4096),
    extra: 'ignored',
  });
  assert.equal(draft?.type, 'mysql');
  assert.equal(draft?.host, 'h');
  assert.equal(draft?.port, '3306');
  assert.equal(draft?.user, 'u');
  assert.equal(draft?.ssl, false);
  assert.equal(draft?.database, '');
  assert.equal(draft?.path.length, 4096);
  assert.equal('extra' in (draft ?? {}), false);
});

test('normalizeDraft resets unknown auth and key kinds', () => {
  const bad = normalizeDraft({ type: 'postgres', auth: 'kerberos', keyKind: 'cert' });
  assert.equal(bad?.auth, 'password');
  assert.equal(bad?.keyKind, 'keys');
  const good = normalizeDraft({ type: 'postgres', auth: 'iam', keyKind: 'token' });
  assert.equal(good?.auth, 'iam');
  assert.equal(good?.keyKind, 'token');
});

test('normalizeMapping checks a mapping against the table columns', () => {
  const columns = ['ts', 'lvl', 'msg'];
  assert.equal(normalizeMapping(null, columns), null);
  assert.equal(normalizeMapping(undefined, columns), undefined);
  assert.equal(normalizeMapping('x', columns), undefined);
  assert.equal(normalizeMapping({ timestamp: 'ts' }, columns), undefined);
  assert.equal(normalizeMapping({ table: '', timestamp: 'ts' }, columns), undefined);
  assert.equal(normalizeMapping({ table: 't', timestamp: 'missing' }, columns), undefined);
  assert.deepEqual(
    normalizeMapping({ table: 't', timestamp: 'ts', level: 'lvl', message: 'nope', service: 3, other: 'msg' }, columns),
    { table: 't', timestamp: 'ts', level: 'lvl' },
  );
});

test('sampleText turns every value into short text', () => {
  const rows = sampleText([
    {
      none: null,
      missing: undefined,
      n: 5,
      b: true,
      date: new Date('2026-01-02T03:04:05.000Z'),
      bad: new Date(NaN),
      obj: { a: 1, big: 10n },
      list: [1, 2],
    },
  ]);
  assert.deepEqual(rows, [
    {
      none: '',
      missing: '',
      n: '5',
      b: 'true',
      date: '2026-01-02T03:04:05.000Z',
      bad: '',
      obj: '{"a":1,"big":"10"}',
      list: '[1,2]',
    },
  ]);
});

test('sampleText truncates long values with an ellipsis at the limit', () => {
  const [row] = sampleText([{ s: 'a'.repeat(300), exact: 'b'.repeat(10) }], 10);
  assert.equal(row?.s, `${'a'.repeat(9)}…`);
  assert.equal(row?.exact, 'b'.repeat(10));
  assert.equal(sampleText([{ s: 'a'.repeat(500) }])[0]?.s.length, 120);
});

test('a MongoDB database can be set apart from its URL, which may name only where to sign in', () => {
  const saved = normalizeConnections([
    { id: 'm', label: 'm', type: 'mongodb', url: 'mongodb://reader@host/?authSource=admin', database: 'app' },
  ])[0];
  const draft = draftFromConnection(saved);
  assert.equal(draft.database, 'app');
  const read = readDraft(draft);
  assert.deepEqual(read.errors, {});
  assert.equal(read.connection?.type === 'mongodb' && read.connection.database, 'app');
  assert.equal(suggestedLabel(draft), 'app');
  // One whose database is the URL's own keeps the field empty, and the URL decides.
  const plain = normalizeConnections([{ id: 'p', label: 'p', type: 'mongodb', url: 'mongodb://h/events' }])[0];
  assert.equal(draftFromConnection(plain).database, '');
  // A URL without a database is taken, its password moved out; the database is then asked for.
  const secret = ['s3', 'cret'].join('');
  const moved = applyUrl(emptyDraft('mongodb'), `mongodb://reader:${secret}@host/?authSource=admin`)!;
  assert.equal(moved.url, 'mongodb://reader@host/?authSource=admin');
  assert.equal(moved.password, secret);
  assert.ok(readDraft(moved).errors.database);
});

test('keepUnmodeled keeps what the form does not show from the connection an edit replaces', () => {
  const [datadog, iam, other] = normalizeConnections([
    { id: 'd', label: 'd', type: 'datadog', site: 'datadoghq.com', indexes: ['main', 'audit'] },
    {
      id: 'i',
      label: 'i',
      type: 'postgres',
      host: 'h',
      database: 'd',
      user: 'u',
      auth: { kind: 'iam', profile: 'prod', region: 'eu-west-1' },
    },
    { id: 'o', label: 'o', type: 'sqlite', path: 'x.db' },
  ]);
  const fromForm = (connection: typeof datadog) =>
    readDraft(draftFromConnection(connection), { secret: true }).connection!;
  assert.deepEqual(keepUnmodeled(fromForm(datadog), datadog), { ...datadog, id: 'draft', label: 'draft' });
  assert.deepEqual(keepUnmodeled(fromForm(iam), iam), { ...iam, id: 'draft', label: 'draft' });
  // Switching to a password drops the IAM settings; a new connection and other types are left alone.
  const password = readDraft({ ...draftFromConnection(iam), auth: 'password' }).connection!;
  assert.equal('auth' in keepUnmodeled(password, iam), false);
  const fresh = fromForm(datadog);
  assert.equal(keepUnmodeled(fresh), fresh);
  assert.deepEqual(keepUnmodeled(fromForm(other), datadog), fromForm(other));
});

test('a CloudWatch draft needs a region and log groups, and keeps an endpoint set in settings', () => {
  const draft = {
    ...emptyDraft('cloudwatch'),
    region: 'us-east-1',
    profile: 'work',
    logGroups: '/aws/lambda/checkout\n /ecs/api ,',
  };
  const { connection, errors } = readDraft(draft);
  assert.deepEqual(errors, {});
  assert.deepEqual(connection, {
    id: 'draft',
    label: 'draft',
    type: 'cloudwatch',
    region: 'us-east-1',
    profile: 'work',
    logGroups: ['/aws/lambda/checkout', '/ecs/api'],
  });
  assert.equal(suggestedLabel(draft), 'checkout');
  assert.deepEqual(readDraft({ ...draft, region: '', logGroups: '' }).errors, {
    region: 'Enter the region, such as us-east-1',
    logGroups: 'Enter a log group, such as /aws/lambda/checkout',
  });
  assert.equal(
    readDraft({ ...draft, logGroups: 'two words' }).errors.logGroups,
    'two words is not a log group name or ARN',
  );
  assert.equal(readDraft({ ...draft, region: 'Virginia' }).errors.region, 'A region such as us-east-1 or eu-west-2');
  const saved = { ...connection!, endpoint: 'http://localhost:4566' };
  assert.deepEqual(draftFromConnection(saved), {
    ...emptyDraft('cloudwatch'),
    label: 'draft',
    region: 'us-east-1',
    profile: 'work',
    logGroups: '/aws/lambda/checkout\n/ecs/api',
  });
  assert.equal((keepUnmodeled(connection!, saved) as typeof saved).endpoint, 'http://localhost:4566');
});

test('a Splunk draft takes a host alone, and needs a token or a user’s password', () => {
  const draft = { ...emptyDraft('splunk'), url: 'acme.splunkcloud.com', password: ['a', 'token'].join('-') };
  const { connection, errors } = readDraft({ ...draft, indexes: 'web\npayments, web' });
  assert.deepEqual(errors, {});
  assert.deepEqual(connection, {
    id: 'draft',
    label: 'draft',
    type: 'splunk',
    url: 'https://acme.splunkcloud.com:8089',
    indexes: ['web', 'payments'],
  });
  assert.equal(suggestedLabel(draft), 'prod');
  assert.deepEqual(draftFromConnection(connection!), {
    ...emptyDraft('splunk'),
    label: 'draft',
    url: 'https://acme.splunkcloud.com:8089',
    indexes: 'web\npayments',
  });
  const empty = { ...draft, url: '', password: '' };
  assert.deepEqual(readDraft(empty).errors, {
    url: 'Enter the address of Splunk, such as acme.splunkcloud.com',
    password: 'Enter a token, or a user and password',
  });
  assert.deepEqual(readDraft({ ...empty, url: 'x.dev', user: 'me' }).errors, { password: 'Enter the password' });
  assert.deepEqual(readDraft({ ...empty, url: 'x.dev' }, { secret: true }).errors, {}, 'a saved one is kept');
  assert.match(readDraft({ ...draft, url: 'http://splunk.acme.dev' }).errors.url!, /https/);
  assert.equal(readDraft({ ...draft, indexes: 'web -x' }).errors.indexes, '-x is not an index name');
  const many = Array.from({ length: 21 }, (_, i) => `i${i}`).join(' ');
  assert.equal(readDraft({ ...draft, indexes: many }).errors.indexes, 'At most 20 indexes');
});

test('an Azure Pipelines draft takes a project or its address', () => {
  const draft = { ...emptyDraft('azure-pipelines'), repository: 'https://dev.azure.com/acme/Shop/_build' };
  const { connection, errors } = readDraft({
    ...draft,
    branch: 'main',
    tenant: '0A1B2C3D-0000-4000-8000-00000000ABCD',
  });
  assert.deepEqual(errors, {});
  const saved = { branch: 'main', tenant: '0a1b2c3d-0000-4000-8000-00000000abcd' };
  assert.deepEqual(connection, {
    id: 'draft',
    label: 'draft',
    type: 'azure-pipelines',
    organization: 'acme',
    project: 'Shop',
    ...saved,
  });
  assert.equal(suggestedLabel(draft), 'Shop');
  assert.equal(suggestedLabel(emptyDraft('azure-pipelines')), '');
  assert.deepEqual(draftFromConnection(connection!), {
    ...emptyDraft('azure-pipelines'),
    label: 'draft',
    repository: 'acme/Shop',
    ...saved,
  });
  assert.match(readDraft(emptyDraft('azure-pipelines')).errors.repository!, /^Enter the project/);
  const wrong = readDraft({ ...draft, repository: 'Shop', branch: 'a b', tenant: 'acme' }).errors;
  assert.deepEqual(Object.keys(wrong).sort(), ['branch', 'repository', 'tenant']);
});

test('a Loki draft needs a URL, keeps its token as the password, and checks its selector', () => {
  const draft = { ...emptyDraft('loki'), url: 'http://localhost:3100', password: ['glc', 'x'].join('_') };
  const result = readDraft(draft);
  assert.deepEqual(result.connection, { id: 'draft', label: 'draft', type: 'loki', url: 'http://localhost:3100' });
  assert.equal(result.password, draft.password);
  assert.equal(suggestedLabel(draft), 'local');
  assert.equal(suggestedLabel({ ...draft, url: 'https://logs-prod-012.grafana.net' }), 'prod');
  assert.equal(
    readDraft({ ...draft, url: '' }).errors.url,
    'Enter the URL of the Loki API, such as http://localhost:3100',
  );
  assert.equal(readDraft({ ...draft, selector: 'job=api' }).errors.selector, 'A stream selector such as {job="api"}');
  const saved = { ...result.connection!, user: 'me', tenant: 't', selector: '{job="api"}' } as const;
  assert.deepEqual(draftFromConnection(saved), {
    ...emptyDraft('loki'),
    label: 'draft',
    url: 'http://localhost:3100',
    user: 'me',
    tenant: 't',
    selector: '{job="api"}',
  });
});

test('an Elasticsearch draft takes a user or an API key, or AWS credentials over https', () => {
  const draft = { ...emptyDraft('elasticsearch'), url: 'http://localhost:9200', password: ['api', 'key'].join('-') };
  const keyed = readDraft(draft);
  assert.deepEqual(keyed.connection, {
    id: 'draft',
    label: 'draft',
    type: 'elasticsearch',
    url: 'http://localhost:9200',
  });
  assert.equal(keyed.password, draft.password);
  assert.equal(suggestedLabel(draft), 'local');
  const aws = {
    ...draft,
    url: 'https://search-logs-abc.eu-west-1.es.amazonaws.com',
    auth: 'iam' as const,
    profile: 'work',
    user: 'ignored',
  };
  assert.equal(suggestsIam({ ...aws, auth: 'password' }), true);
  assert.deepEqual(readDraft(aws).connection, {
    id: 'draft',
    label: 'draft',
    type: 'elasticsearch',
    url: 'https://search-logs-abc.eu-west-1.es.amazonaws.com',
    auth: { kind: 'iam', profile: 'work' },
  });
  assert.equal(
    readDraft({ ...aws, url: 'http://localhost:9200' }).errors.url,
    'An https URL: AWS signs requests only over TLS',
  );
  assert.deepEqual(draftFromConnection(readDraft(aws).connection!), {
    ...emptyDraft('elasticsearch'),
    label: 'draft',
    url: aws.url,
    auth: 'iam',
    profile: 'work',
  });
});

test('a Cloud Logging draft needs a project id, and keeps the service field and endpoint set in settings', () => {
  const draft = { ...emptyDraft('gcp'), project: 'shop-prod-1234', filter: ' severity>=WARNING ' };
  const { connection } = readDraft(draft);
  assert.deepEqual(connection, {
    id: 'draft',
    label: 'draft',
    type: 'gcp',
    project: 'shop-prod-1234',
    filter: 'severity>=WARNING',
  });
  assert.equal(suggestedLabel(draft), 'shop-prod-1234');
  assert.equal(readDraft({ ...draft, project: '' }).errors.project, 'Enter the project id, such as shop-prod-1234');
  assert.match(readDraft({ ...draft, project: 'Shop Prod' }).errors.project!, /^A project id/);
  const saved = { ...connection!, serviceField: 'resource.labels.container_name', endpoint: 'http://127.0.0.1:8085' };
  assert.deepEqual(keepUnmodeled(connection!, saved), saved);
  assert.deepEqual(draftFromConnection(saved), {
    ...emptyDraft('gcp'),
    label: 'draft',
    project: 'shop-prod-1234',
    filter: 'severity>=WARNING',
  });
});

test('an Azure Monitor draft needs a workspace id, and leaves out the usual tables and cloud', () => {
  const workspace = '0a1b2c3d-0000-4000-8000-00000000abcd';
  const draft = { ...emptyDraft('azure'), workspace: ` ${workspace} ` };
  const { connection } = readDraft(draft);
  assert.deepEqual(connection, { id: 'draft', label: 'draft', type: 'azure', workspace });
  assert.equal(suggestedLabel(draft), 'prod');
  const shown = draftFromConnection(connection!);
  assert.equal(shown.tables, 'AppTraces\nAppExceptions\nAppRequests\nContainerLogV2');
  assert.deepEqual(readDraft(shown).connection, connection, 'saved unchanged, it stays the same');
  const other = { ...draft, cloud: 'china', tenant: workspace, tables: 'Syslog, AppTraces\nSyslog' };
  const saved = readDraft(other).connection!;
  assert.deepEqual(saved, { ...connection, cloud: 'china', tenant: workspace, tables: ['Syslog', 'AppTraces'] });
  assert.deepEqual(readDraft(draftFromConnection(saved)).connection, saved);
  const wrong = readDraft({ ...draft, workspace: 'shop-logs', tenant: 'contoso', tables: 'App-Traces' });
  assert.equal(wrong.connection, undefined);
  assert.match(wrong.errors.workspace!, /not its name/);
  assert.match(wrong.errors.tenant!, /a GUID/);
  assert.equal(wrong.errors.tables, 'App-Traces is not a table name');
  assert.match(readDraft({ ...draft, workspace: '' }).errors.workspace!, /^Enter the workspace id/);
  const many = Array.from({ length: 21 }, (_, i) => `T${i}`).join('\n');
  assert.equal(readDraft({ ...draft, tables: many }).errors.tables, 'At most 20 tables');
  assert.equal(normalizeDraft({ ...draft, cloud: 'mars' })?.cloud, 'public');
});

test('a MongoDB password with URL characters is never saved in the URL', () => {
  for (const secret of ['p/ss', 'p?ss', 'p/x?y']) {
    const value = `mongodb://dev:${secret}@db.local/orders`;
    const draft = { ...emptyDraft('mongodb'), url: applyUrl(emptyDraft('mongodb'), value)?.url ?? value };
    assert.equal(readDraft(draft).connection, undefined, secret);
    assert.ok(readDraft(draft).errors.url, secret);
  }
});

test('a password holding @ moves out of the URL whole', () => {
  const secret = ['p', 'ss'].join('@');
  const mongo = applyUrl(emptyDraft('mongodb'), `mongodb://dev:${secret}@db.local/orders`);
  assert.equal(mongo?.url, 'mongodb://dev@db.local/orders');
  assert.equal(mongo?.password, secret);
  assert.equal(withoutPassword(`postgres://dev:${secret}@db.local:5432/orders`), 'postgres://dev@db.local:5432/orders');
});

test('github-actions drafts accept repository URLs and check the branch', () => {
  const draft = emptyDraft('github-actions');
  for (const repository of ['octo/shop', 'https://github.com/octo/shop.git', 'git@github.com:octo/shop.git']) {
    const result = readDraft({ ...draft, repository });
    assert.deepEqual(result.errors, {}, repository);
    assert.deepEqual(result.connection, {
      id: 'draft',
      label: 'draft',
      type: 'github-actions',
      repository: 'octo/shop',
    });
  }
  assert.ok(readDraft(draft).errors.repository);
  assert.ok(readDraft({ ...draft, repository: 'shop' }).errors.repository);
  assert.ok(readDraft({ ...draft, repository: 'octo/shop', branch: 'a..b' }).errors.branch);
  assert.equal(readDraft({ ...draft, repository: 'octo/shop', branch: 'a..b' }).connection, undefined);
});

test('github-actions drafts round-trip, are labelled by repository name, and keep an endpoint', () => {
  const connection: ConnectionConfig = {
    id: 'ci',
    label: 'ci',
    type: 'github-actions',
    repository: 'octo/shop',
    branch: 'main',
  };
  const draft = draftFromConnection(connection);
  assert.equal(draft.repository, 'octo/shop');
  assert.equal(draft.branch, 'main');
  assert.deepEqual(readDraft(draft).connection, { ...connection, id: 'draft', label: 'draft' });
  assert.equal(suggestedLabel(draft), 'shop');
  const next = readDraft(draft).connection!;
  const before = { ...connection, endpoint: 'http://127.0.0.1:1' } as ConnectionConfig;
  assert.deepEqual(keepUnmodeled(next, before), { ...next, endpoint: 'http://127.0.0.1:1' });
});

test('gitlab-ci drafts accept project addresses, take the GitLab from them, and check the branch', () => {
  const draft = emptyDraft('gitlab-ci');
  const cases: [string, string][] = [
    ['my-group/sub/shop', 'https://gitlab.com'],
    ['https://gitlab.com/my-group/sub/shop', 'https://gitlab.com'],
    ['https://gitlab.example.com/my-group/sub/shop/-/pipelines', 'https://gitlab.example.com'],
    ['git@gitlab.example.com:my-group/sub/shop.git', 'https://gitlab.example.com'],
  ];
  for (const [repository, url] of cases) {
    const result = readDraft({ ...draft, repository });
    assert.deepEqual(result.errors, {}, repository);
    assert.deepEqual(result.connection, {
      id: 'draft',
      label: 'draft',
      type: 'gitlab-ci',
      url,
      project: 'my-group/sub/shop',
    });
  }
  assert.ok(readDraft(draft).errors.repository);
  assert.ok(readDraft({ ...draft, repository: 'shop' }).errors.repository);
  assert.ok(readDraft({ ...draft, repository: 'a/b', branch: 'a..b' }).errors.branch);
  assert.ok(readDraft({ ...draft, repository: 'a/b', url: 'http://gitlab.example.com' }).errors.url);
  assert.match(
    readDraft({ ...draft, repository: 'https://gitlab.example.com/a/b', url: 'https://gitlab.com' }).errors
      .repository ?? '',
    /on gitlab\.example\.com/,
  );
  // The token is optional: a public project needs none.
  assert.equal(readDraft({ ...draft, repository: 'a/b' }).password, undefined);
  assert.equal(readDraft({ ...draft, repository: 'a/b', password: secret('glpat') }).password, secret('glpat'));
});

test('gitlab-ci drafts round-trip and are labelled by project name', () => {
  const connection: ConnectionConfig = {
    id: 'ci',
    label: 'ci',
    type: 'gitlab-ci',
    url: 'https://gitlab.example.com',
    project: 'group/shop',
    branch: 'main',
  };
  const draft = draftFromConnection(connection);
  assert.equal(draft.url, 'https://gitlab.example.com');
  assert.equal(draft.repository, 'group/shop');
  assert.deepEqual(readDraft(draft).connection, { ...connection, id: 'draft', label: 'draft' });
  assert.equal(suggestedLabel(draft), 'shop');
  // gitlab.com shows as the empty default.
  assert.equal(draftFromConnection({ ...connection, url: 'https://gitlab.com' }).url, '');
});
