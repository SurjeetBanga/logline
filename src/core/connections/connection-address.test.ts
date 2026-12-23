import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftFromAddress } from './connection-address';
import { emptyDraft, type FormDraft } from './connection-form';

/** The type an address names, and the fields it fills in. */
function read(address: string): [string, Partial<FormDraft>] | undefined {
  const draft = draftFromAddress(address);
  if (!draft) return undefined;
  const empty = emptyDraft(draft.type);
  return [
    draft.type,
    Object.fromEntries(Object.entries(draft).filter(([key, value]) => value !== empty[key as 'type'])),
  ];
}

test('a pasted address names its store and fills in the form', () => {
  const cases: [string, [string, Partial<FormDraft>]][] = [
    ['postgres://dev@db.local/orders', ['postgres', { host: 'db.local', user: 'dev', database: 'orders' }]],
    ['postgresql://', ['postgres', {}]],
    ['mysql://app@db.local/billing', ['mysql', { host: 'db.local', user: 'app', database: 'billing' }]],
    ['  data/app.sqlite3 ', ['sqlite', { path: 'data/app.sqlite3' }]],
    ['https://github.com/octo-org/shop.git', ['github-actions', { repository: 'octo-org/shop' }]],
    ['github.com/octo-org/shop/actions/runs/1', ['github-actions', { repository: 'octo-org/shop' }]],
    ['https://gitlab.com/group/sub/shop/-/pipelines', ['gitlab-ci', { repository: 'group/sub/shop' }]],
    ['https://gitlab.acme.dev/a/b.git', ['gitlab-ci', { repository: 'a/b', url: 'https://gitlab.acme.dev' }]],
    ['https://app.datadoghq.eu/logs?query=x', ['datadog', { site: 'datadoghq.eu' }]],
    ['us5.datadoghq.com', ['datadog', { site: 'us5.datadoghq.com' }]],
    [
      'https://eu-west-1.console.aws.amazon.com/cloudwatch/home#logsV2:log-groups',
      ['cloudwatch', { region: 'eu-west-1' }],
    ],
    ['https://console.aws.amazon.com/cloudwatch/home?region=us-east-2', ['cloudwatch', { region: 'us-east-2' }]],
    ['https://console.cloud.google.com/logs/query?project=shop-prod', ['gcp', { project: 'shop-prod' }]],
    ['http://localhost:3100', ['loki', { url: 'http://localhost:3100' }]],
    ['https://dev.azure.com/acme/Shop%20Web/_build', ['azure-pipelines', { repository: 'acme/Shop Web' }]],
    ['https://acme.splunkcloud.com/en-US/app/search', ['splunk', { url: 'https://acme.splunkcloud.com:8089' }]],
    ['splunk.acme.dev:8089', ['splunk', { url: 'https://splunk.acme.dev:8089' }]],
    ['https://logs-prod-012.grafana.net/loki/api/v1/push', ['loki', { url: 'https://logs-prod-012.grafana.net' }]],
    [
      'https://search-a.eu-west-1.es.amazonaws.com/_search',
      ['elasticsearch', { url: 'https://search-a.eu-west-1.es.amazonaws.com' }],
    ],
    ['http://localhost:9200', ['elasticsearch', { url: 'http://localhost:9200' }]],
  ];
  for (const [address, wanted] of cases) assert.deepEqual(read(address), wanted, address);
  assert.equal(draftFromAddress('mongodb+srv://reader@cluster.example/app')?.type, 'mongodb');
});

test('a password in an address goes to its own field', () => {
  const draft = draftFromAddress(['postgres://dev', 'pw@db.local/orders'].join(':'))!;
  assert.equal(draft.password, 'pw');
});

test('text that is not an address Logline knows is left to the search', () => {
  for (const text of ['', 'postgres', 'aurora', 'https://example.com/logs', 'github.com', 'not a url'])
    assert.equal(draftFromAddress(text), undefined, text);
});
