import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AzurePipelinesConnection } from '../../core/connections/connections';
import { AzurePipelinesConnector } from './azure-pipelines';

const connection = (extra: Partial<AzurePipelinesConnection> = {}): AzurePipelinesConnection => ({
  id: 'ci',
  label: 'ci',
  type: 'azure-pipelines',
  organization: 'acme',
  project: 'Shop Web',
  ...extra,
});
const PROJECT = 'https://dev.azure.com/acme/Shop%20Web/_apis/build/builds';
const web = (id: number) => `https://dev.azure.com/acme/guid/_build/results?buildId=${id}`;
const T = '2026-11-14T08:01:00.1234567Z';
const LOG = [
  `\uFEFF${T} ##[section]Starting: Unit tests`,
  `${T} ##[section]Starting: npm test`,
  `${T} ##[command]npm test`,
  `${T} ##[group]Output`,
  `${T} --- FAIL: TestTotal (0.00s)`,
  `${T}     /home/vsts/work/1/s/cart/cart_test.go:12: got 1`,
  `${T} ##[endgroup]`,
  `${T} ##[error]Bash exited with code '1'.`,
  `${T} ##[section]Finishing: npm test`,
  '',
].join('\r\n');

function fake(over: (url: URL) => Response | undefined = () => undefined) {
  const calls: { url: URL; headers: Record<string, string> }[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  let finished = '2026-11-14T08:05:00Z';
  const build = (id: number, result: string) => ({
    id,
    buildNumber: `20261114.${id}`,
    result,
    definition: { name: 'Shop CI' },
    sourceBranch: 'refs/heads/feat',
    sourceVersion: 'abcdef123456',
    queueTime: `2026-11-14T0${id - 900}:00:00Z`,
    finishTime: finished,
    _links: { web: { href: web(id) } },
  });
  const fetcher = async (address: string, init: RequestInit) => {
    const url = new URL(address);
    calls.push({ url, headers: init.headers as Record<string, string> });
    const instead = over(url);
    if (instead) return instead;
    switch (`${url.origin}${url.pathname}`) {
      case 'https://dev.azure.com/acme/_apis/projects/Shop%20Web':
        return json({ name: 'Shop Web' });
      case PROJECT:
        return json({ value: [build(903, 'succeeded'), build(902, 'failed'), build(901, 'canceled'), {}] });
      case `${PROJECT}/902/timeline`:
        return json({
          records: [
            { id: 's', type: 'Stage', name: 'Test', result: 'failed' },
            { id: 'j1', type: 'Job', name: 'Unit tests', result: 'failed', log: { id: 12 } },
            { id: 't1', type: 'Task', name: 'npm test', result: 'failed', log: { id: 11 } },
            { id: 'j2', type: 'Job', name: 'Lint', result: 'succeeded', log: { id: 9 } },
            {
              id: 'j3',
              type: 'Job',
              name: 'Deploy',
              result: 'failed',
              finishTime: T,
              issues: [{ type: 'error', message: 'No hosted parallelism has been granted.' }, {}],
            },
            { id: 'j4', type: 'Job', name: 'Skipped', result: 'canceled' },
          ],
        });
      case `${PROJECT}/901/timeline`:
        return new Response(null, { status: 204 });
      case `${PROJECT}/902/logs/12`:
        return new Response(LOG);
    }
    return json({ message: 'TF200016: The project does not exist.' }, 404);
  };
  return { fetcher, calls, rerun: () => (finished = '2026-11-14T09:00:00Z') };
}

const TOKEN = ['entra', 'token'].join('-');
const tenants: (string | undefined)[] = [];
const make = (f: ReturnType<typeof fake>, conn = connection(), token: string | undefined = TOKEN) =>
  new AzurePipelinesConnector(
    conn,
    {
      token: async ({ tenant }) => {
        tenants.push(tenant);
        return token || undefined;
      },
      branch: async () => 'feat',
    },
    () => 5000,
    f.fetcher,
  );
const range = { fromMs: Date.parse('2026-11-01T00:00:00Z'), toMs: Date.parse('2026-11-30T00:00:00Z') };

test('a test says which project answered, and its latest run', async () => {
  const f = fake();
  assert.equal(
    await make(f, connection({ tenant: 'dir' })).test(),
    'Azure Pipelines · acme/Shop Web · branch feat · latest run #903 succeeded',
  );
  assert.equal(tenants.at(-1), 'dir', 'signed in to the organization’s own directory');
  assert.equal(f.calls[0].headers.authorization, `Bearer ${TOKEN}`);
});

test('the failed jobs of failed runs become logs, with their steps and failed tests', async () => {
  const f = fake();
  const connector = make(f);
  const result = await connector.fetchLogs({ query: '', ...range, limit: 100, order: 'asc', countTotal: true });
  const list = f.calls[0].url.searchParams;
  assert.deepEqual(Object.fromEntries(list), {
    $top: '50',
    statusFilter: 'completed',
    queryOrder: 'finishTimeDescending',
    minTime: '2026-11-01T00:00:00.000Z',
    maxTime: '2026-11-30T00:00:00.000Z',
    branchName: 'refs/heads/feat',
    'api-version': '7.1',
  });
  const logs = result.records.map(({ line }) => JSON.parse(line) as Record<string, unknown>);
  assert.deepEqual(
    logs.filter(({ job }) => job === 'Unit tests').map(({ level, message, step }) => [level, message, step]),
    [
      ['info', 'Unit tests', 'Unit tests'],
      ['info', 'npm test', 'npm test'],
      ['info', 'npm test', 'npm test'],
      ['info', 'Output', 'npm test'],
      ['info', '--- FAIL: TestTotal (0.00s)', 'npm test'],
      ['info', '    /home/vsts/work/1/s/cart/cart_test.go:12: got 1', 'npm test'],
      ['error', "Bash exited with code '1'.", 'npm test'],
      ['error', '✕ TestTotal', 'npm test'],
    ],
  );
  const failure = logs.find(({ kind }) => kind === 'test-failure')!;
  assert.deepEqual([failure.file, failure.line], ['cart/cart_test.go', 12]);
  assert.deepEqual(
    [failure.run, failure.workflow, failure.branch, failure.sha, failure.service, failure.url],
    [902, 'Shop CI', 'feat', 'abcdef1', 'Unit tests', `${web(902)}&view=logs&j=j1`],
  );
  assert.equal(result.records[0].timeMs, Date.parse('2026-11-14T08:01:00.123Z'));
  const waiting = logs.find(({ job }) => job === 'Deploy')!;
  assert.deepEqual([waiting.level, waiting.message], ['error', 'No hosted parallelism has been granted.']);
  assert.match(result.statement, /newest 10 failed runs on feat in acme\/Shop Web: 2 failed jobs in 2 runs$/);
  assert.deepEqual((await connector.services(range.fromMs, range.toMs)).map(({ name }) => name).sort(), [
    'Deploy',
    'Unit tests',
  ]);
  // A finished run is read once, until its jobs run again.
  const timelines = () => f.calls.filter(({ url }) => url.pathname.endsWith('/902/timeline')).length;
  assert.equal(timelines(), 1);
  f.rerun();
  await connector.fetchLogs({ query: '', ...range, limit: 10, order: 'desc' });
  assert.equal(timelines(), 2);
});

test('a failure says what to do about it', async () => {
  const answer = (status: number, body: string, headers = {}) =>
    make(fake(() => new Response(body, { status, headers }))).fetchLogs({
      query: '',
      ...range,
      limit: 1,
      order: 'desc',
    });
  for (const refused of [
    answer(203, '<html>'),
    answer(401, ''),
    answer(302, ''),
    answer(200, '<!DOCTYPE html><title>Sign in'),
  ])
    await assert.rejects(refused, /refused the sign-in.*open the acme organization.*Directory ID/);
  await assert.rejects(answer(404, '{}'), {
    message: 'Azure DevOps has no project Shop Web in acme that this account can read.',
  });
  await assert.rejects(answer(403, '{"message":"VS403463: a policy"}'), {
    message: 'Azure DevOps refused the request (403: VS403463: a policy).',
  });
  await assert.rejects(answer(500, 'x'), { message: 'Azure DevOps answered 500.' });
  await assert.rejects(answer(200, '{}'), /without runs/);
  await assert.rejects(
    answer(429, '', { 'retry-after': '7' }),
    (error: Error & { retryAfterMs?: number }) => error.retryAfterMs === 7000,
  );
  await assert.rejects(make(fake(), connection(), '').test(), /Sign in to Microsoft in VS Code/);
});
