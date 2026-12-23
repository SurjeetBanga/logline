import type { Minute } from '../../core/connections/connection-activity';
import { snapshot } from './data';

// What the Connections tab shows in these tests: five stores, each in a state of its own.

const AT = Date.UTC(2026, 9, 30, 14, 5, 20);
const FROM = (Math.floor(AT / 60_000) - 59) * 60_000;
const view = (id: string, label: string, type: string, extra: object = {}) => ({
  id,
  sourceId: `conn:${id}`,
  label,
  type,
  mapped: true,
  sql: false,
  watching: [],
  agents: false,
  tailing: false,
  ...extra,
});

const connections = [
  view('db', 'orders-db', 'postgres', { sql: true }),
  view('prod', 'prod', 'datadog', { tailing: true }),
  view('aws', 'shop-prod', 'cloudwatch'),
  view('ci', 'shop', 'github-actions'),
  view('loki', 'staging', 'loki'),
];

/** The panel with them, its clock in UTC. */
export const withConnections = { ...snapshot, timezone: 'UTC', connections };

/** An hour with a slow wave of logs and, around its middle, errors; null where it was not read. */
const hour = (base: number, errors: number, end = 60): Minute[] =>
  Array.from({ length: 60 }, (_, index) => {
    const peak = Math.round(errors * Math.exp(-(((index - 35) / 2) ** 2)));
    return index < end ? [Math.round(base * (1.5 + Math.sin(index / 4))) + peak, peak] : null;
  });

const facts = [
  ['Site', 'datadoghq.com'],
  ['Indexes', 'All'],
];

export const connectionActivity = {
  type: 'connectionActivity',
  at: AT,
  found: [{ id: 'file:///work/shop/.gitlab-ci.yml', type: 'gitlab-ci', file: '.gitlab-ci.yml', where: 'acme/shop' }],
  connections: [
    { id: 'db', fromMs: FROM, minutes: hour(20, 30, 56), readAt: AT - 240_000, facts },
    { id: 'prod', fromMs: FROM, minutes: hour(40, 90), readAt: AT, facts },
    {
      id: 'aws',
      fromMs: FROM,
      minutes: hour(30, 0, 45),
      readAt: AT - 900_000,
      error: 'The SSO session of AWS profile work has expired. Run "aws sso login --profile work", then try again.',
      signIn: true,
      facts,
    },
    {
      id: 'ci',
      fromMs: FROM,
      minutes: hour(3, 0, 58),
      readAt: AT - 120_000,
      jobs: [
        { atMs: AT - 1_700_000, name: 'deploy, run 4812', message: 'exit code 1, image not found' },
        { atMs: AT - 1_800_000, name: 'integration, run 4812', message: '3 tests failed' },
      ],
      facts,
    },
    { id: 'loki', fromMs: FROM, minutes: hour(0, 0, 0), facts },
  ],
};

/** The logs of `prod`'s worst minute. */
export const connectionLogs = {
  type: 'connectionLogs',
  connectionId: 'prod',
  fromMs: FROM + 35 * 60_000,
  sessionId: 'x',
  total: 116,
  logs: Array.from({ length: 6 }, (_, index) => ({
    level: index % 2 ? 'info' : 'error',
    message: `POST /orders 502 in ${5143 - index} ms, order ${8841 + index}`,
    atMs: FROM + 35 * 60_000 + 50_000 - index * 7000,
  })),
};
