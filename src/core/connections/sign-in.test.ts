import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeConnections, type ConnectionConfig } from './connections';
import { signInFor } from './sign-in';

const of = (connection: object): ConnectionConfig => normalizeConnections([{ id: 'x', label: 'x', ...connection }])[0];
const postgres = { type: 'postgres', host: 'db', port: 5432, database: 'orders', user: 'dev' };

test('a server that refused the password is signed in to with another', () => {
  const password = { kind: 'password', ask: 'Password' };
  assert.deepEqual(signInFor(of(postgres), 'password authentication failed for user "dev"'), password);
  // A driver's code says so where its words do not.
  for (const cause of [
    { code: '28P01' },
    { code: '28000' },
    { code: 'ER_ACCESS_DENIED_ERROR' },
    { errno: 1045 },
    { codeName: 'AuthenticationFailed' },
  ])
    assert.deepEqual(signInFor(of(postgres), 'no', cause), password);
  assert.equal(signInFor(of(postgres), 'no', { code: 'ECONNREFUSED' }), undefined);
  assert.equal(signInFor(of(postgres), 'relation "logs" does not exist', 'text'), undefined);
  assert.deepEqual(
    signInFor(of({ type: 'loki', url: 'http://localhost:3100' }), 'Loki refused the request (401)'),
    password,
  );
  const splunk = { type: 'splunk', url: 'https://localhost:8089' };
  const refused = 'Splunk refused the credentials (401).';
  assert.deepEqual(signInFor(of({ ...splunk, user: 'reader' }), refused), password);
  assert.deepEqual(signInFor(of(splunk), refused), { kind: 'password', ask: 'Token' }, 'without a user');
  assert.deepEqual(
    signInFor(
      of({ type: 'gitlab-ci', url: 'https://gitlab.com', project: 'a/b' }),
      'Private: add an access token to read it',
    ),
    { kind: 'password', ask: 'Token' },
  );
});

test('a connection without a password of its own is not asked for one', () => {
  const refused = 'authentication failed';
  assert.equal(signInFor(of({ ...postgres, auth: { kind: 'iam' } }), refused), undefined);
  assert.equal(signInFor(of({ type: 'mongodb', url: 'mongodb://h/app', database: 'app' }), refused), undefined);
  assert.equal(
    signInFor(of({ type: 'mongodb', url: 'mongodb://u@h/app', database: 'app' }), refused)?.kind,
    'password',
  );
  assert.equal(signInFor(of({ type: 'sqlite', path: 'app.db' }), refused), undefined);
});

test('Datadog asks for its keys, and an expired session for the command that starts another', () => {
  const datadog = of({ type: 'datadog', site: 'datadoghq.com' });
  assert.deepEqual(signInFor(datadog, 'Datadog refused the API or application key (403)'), {
    kind: 'keys',
    ask: 'Keys',
  });
  assert.equal(signInFor(datadog, 'Datadog is limiting requests'), undefined);
  const expired = 'The AWS session expired. Run "aws sso login --profile work".';
  const aws = { type: 'cloudwatch', region: 'eu-west-1', logGroups: ['/api'] };
  const command = { kind: 'command', command: 'aws', args: ['sso', 'login', '--profile', 'work'] };
  assert.deepEqual(signInFor(of({ ...aws, profile: 'work' }), expired), command);
  assert.deepEqual(signInFor(of({ ...postgres, auth: { kind: 'iam', profile: 'work' } }), expired), command);
  assert.equal(signInFor(of(aws), expired), undefined, 'without a profile there is no session to start');
  assert.deepEqual(
    signInFor(of({ type: 'gcp', project: 'shop-prod' }), 'Run "gcloud auth application-default login" first.'),
    { kind: 'command', command: 'gcloud', args: ['auth', 'application-default', 'login'] },
  );
});
