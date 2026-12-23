import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeSplunkQuery, splunkQuery } from './splunk-query';

const spl = (query: string) => splunkQuery(query).query.replace(/^search index=\* ?/, '');

test('a search becomes SPL over the connection’s indexes', () => {
  assert.equal(splunkQuery('').query, 'search index=*');
  assert.equal(splunkQuery('', ['web']).query, 'search index=web');
  assert.equal(splunkQuery('timeout', ['web', 'pay*']).query, 'search index IN (web, pay*) *timeout*');
  assert.equal(spl('timeout'), '*timeout*');
  assert.equal(spl('"card declined"'), '*card* *declined*');
  assert.equal(spl('user_id'), '*user* *id*');
  assert.equal(spl('-timeout'), 'NOT *timeout*');
  assert.equal(spl('zone:web-1'), 'zone="*web-1*"');
  assert.equal(spl('order.id:42*'), 'order.id="42*"');
  assert.equal(spl('-region:eu'), 'NOT region="*eu*"');
  assert.equal(
    spl('service:cart'),
    `(${['service', 'service_name', 'serviceName', 'service.name', 'resource.service.name', 'resource.attributes.service.name', 'sourcetype'].map((name) => `${name}="*cart*"`).join(' OR ')})`,
  );
  assert.equal(spl('bytes:>1000'), 'bytes>1000');
  assert.equal(spl('exists:region'), 'region=*');
  assert.equal(spl('-exists:region'), 'NOT region=*');
  assert.match(spl('status:5xx'), /^\(\(status>=500 status<=599\) OR /);
});

const LEVELS = ['level', 'severity', 'log.level', 'severityText', 'SeverityText', 'log_level'];

test('a level is read from its field, and from the text of a log without one', () => {
  assert.equal(
    spl('level:warn'),
    `(${LEVELS.map((name) => `${name} IN (warn, warning, 40)`).join(' OR ')} OR (NOT (${LEVELS.map((name) => `${name}=*`).join(' OR ')}) (warn OR warning OR wrn OR (status>=400 status<500))))`,
  );
  assert.match(spl('-level:error'), /^NOT \(level IN \(error, 50\) OR /);
});

test('a message is looked for in the text of a log, which Splunk has no field for', () => {
  assert.equal(spl('message:timeout'), '*timeout*');
  assert.equal(spl('msg:"card declined"'), '*card* *declined*');
  assert.equal(spl('message:time*out'), '*time* *out*');
  assert.equal(
    spl('-message:timeout'),
    'NOT ((message="*timeout*" OR msg="*timeout*") NOT (message!="*timeout*" OR msg!="*timeout*"))',
  );
});

test('OR keeps its sides together, and one Splunk cannot narrow leaves the whole search to Logline', () => {
  assert.equal(spl('a b OR zone:c'), '((*a* *b*) OR zone="*c*")');
  assert.deepEqual(splunkQuery('a OR /x+/'), { query: 'search index=*', pushed: [], local: ['a', '/x+/'] });
});

test('what Splunk would read another way is left to Logline', () => {
  for (const term of [
    '/time.*out/',
    'level:info',
    '-"card declined"',
    '-service:cart',
    'last:5m',
    '-bytes:>1000',
    'name:café',
    '!!!',
    'exists:level',
  ])
    assert.deepEqual(splunkQuery(term), { query: 'search index=*', pushed: [], local: [term] }, term);
});

test('a search typed in SPL is sent as typed, over the connection’s indexes unless it names its own', () => {
  const native = (query: string) => nativeSplunkQuery(query, ['web']);
  assert.equal(native(''), 'search index=web');
  assert.equal(native('*'), 'search index=web');
  assert.equal(native('error OR fatal'), 'search index=web error OR fatal');
  assert.equal(native('search index=main error'), 'search index=main error');
  assert.equal(native('index IN (a, b) x'), 'search index IN (a, b) x');
  assert.equal(native('index="main" error | head 5'), 'search index="main" error | head 5');
  assert.equal(native('[search user=a] index=main'), 'search [search user=a] index=main');
  // Only the search before the first pipe chooses what is read.
  for (const typed of [
    '| search index=main status>=500',
    'error | eval index="x"',
    'error | search index IN (a, b)',
    '"an index=main in text"',
    '"a \\" index=main"',
    'error [search index=main [search index=b] | fields id] slow',
  ])
    assert.equal(native(typed), `search index=web ${typed}`);
  assert.equal(native('| where status > 500'), 'search index=web | where status > 500');
  assert.equal(native('| regex _raw="(a|b)\\"|c"'), 'search index=web | regex _raw="(a|b)\\"|c"');
});

test('a typed search may only read logs', () => {
  for (const [query, command] of [
    ['* | delete', 'delete'],
    ['*|OUTPUTLOOKUP x.csv', 'OUTPUTLOOKUP'],
    ['x | eval a="b" | collect index=y', 'collect'],
    ['x [search y | sendemail to=a]', 'sendemail'],
    ['"a\\" | delete', 'delete'],
    ['x | stats count', 'stats'],
    ['x [| rest /services]', 'rest'],
    ['x | mycommand', 'mycommand'],
  ])
    assert.throws(() => nativeSplunkQuery(query), new RegExp(`"${command}" is not a command`), query);
  assert.throws(() => nativeSplunkQuery('`cleanup`'), /does not run macros/);
});
