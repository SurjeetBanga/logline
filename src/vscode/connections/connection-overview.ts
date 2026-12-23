import {
  failedJobs,
  minuteActivity,
  minuteLogs,
  MINUTE_MS,
  type FailedJob,
} from '../../core/connections/connection-activity';
import { connectionKind } from '../../core/connections/connection-types';
import { connectionSourceId, type ConnectionConfig } from '../../core/connections/connections';
import type { LogStore } from '../../core/log-store';
import type { ConnectionActivityView, ConnectionTabMessage } from '../../protocol/connection-messages';
import type { ConnectionManager } from './connections';
import { projectStores } from './project-stores';

/** What the Connections tab says of a connection's settings: the label and value of each. */
export function connectionFacts(connection: ConnectionConfig): [label: string, value: string][] {
  const facts = (...entries: [string, string | undefined][]) =>
    entries.filter((entry): entry is [string, string] => !!entry[1]);
  const signIn = (auth: { profile?: string } | undefined, user?: string): [string, string | undefined] =>
    auth ? ['AWS profile', auth.profile ?? 'Default'] : ['User', user];
  const table: [string, string | undefined] = [
    { collection: 'Collection', 'index pattern': 'Index pattern', table: 'Table' }[
      connectionKind(connection.type).container ?? 'table'
    ],
    'logs' in connection ? connection.logs?.table : undefined,
  ];
  switch (connection.type) {
    case 'postgres':
    case 'mysql':
      return facts(
        ['Address', `${connection.host}:${connection.port}/${connection.database}`],
        table,
        signIn(connection.auth, connection.user),
      );
    case 'mongodb':
      return facts(['Address', connection.url], ['Database', connection.database], table);
    case 'sqlite':
      return facts(['File', connection.path], table);
    case 'elasticsearch':
      return facts(['Address', connection.url], table, signIn(connection.auth, connection.user));
    case 'datadog':
      return facts(['Site', connection.site], ['Indexes', connection.indexes?.join(', ') ?? 'All']);
    case 'cloudwatch':
      return facts(
        ['Region', connection.region],
        ['AWS profile', connection.profile ?? 'Default'],
        ['Log groups', connection.logGroups.join('\n')],
      );
    case 'gcp':
      return facts(['Project', connection.project], ['Only', connection.filter]);
    case 'azure':
      return facts(['Workspace', connection.workspace], ['Tables', connection.tables?.join(', ')]);
    case 'splunk':
      return facts(
        ['Address', connection.url],
        ['Sign-in', connection.user ?? 'A token'],
        ['Indexes', connection.indexes?.join(', ') ?? 'All'],
      );
    case 'loki':
      return facts(['Address', connection.url], ['User', connection.user], ['Streams', connection.selector]);
    case 'github-actions':
      return facts(['Repository', connection.repository], ['Branch', connection.branch ?? 'The checked-out one']);
    case 'azure-pipelines':
      return facts(
        ['Organization', connection.organization],
        ['Project', connection.project],
        ['Branch', connection.branch ?? 'The checked-out one'],
        ['Directory', connection.tenant],
      );
    case 'gitlab-ci':
      return facts(
        ['Address', connection.url],
        ['Project', connection.project],
        ['Branch', connection.branch ?? 'The checked-out one'],
      );
  }
}

/** Answers the Connections tab: each connection's last hour, the logs of one of its minutes, and the project's stores. */
export class ConnectionOverview {
  constructor(
    private readonly store: Pick<LogStore, 'exportEvents'>,
    private readonly manager: Pick<ConnectionManager, 'list' | 'find' | 'remote' | 'problem'>,
  ) {}

  private events(connection: ConnectionConfig) {
    return this.store.exportEvents({ serverId: connectionSourceId(connection.id) });
  }

  private view(connection: ConnectionConfig, now: number): ConnectionActivityView {
    const spans = this.manager.remote.readSpans(connection.id);
    const events = spans.length ? this.events(connection) : [];
    const problem = this.manager.problem(connection);
    const jobs: FailedJob[] | undefined = connectionKind(connection.type).ci && failedJobs(events);
    return {
      id: connection.id,
      ...minuteActivity(events, spans, now),
      ...(jobs ? { jobs } : {}),
      ...(spans.length ? { readAt: Math.max(...spans.map((span) => span.toMs)) } : {}),
      ...(problem ? { error: problem.error, signIn: problem.signIn !== undefined } : {}),
      facts: connectionFacts(connection),
    };
  }

  async activity(now = Date.now()): Promise<Extract<ConnectionTabMessage, { type: 'connectionActivity' }>> {
    const connections = this.manager.list();
    return {
      type: 'connectionActivity',
      at: now,
      connections: connections.map((connection) => this.view(connection, now)),
      found: (await projectStores(connections)).map(({ id, type, file, where }) => ({ id, type, file, where })),
    };
  }

  logs(
    connectionId: string,
    atMs: number,
    now = Date.now(),
  ): Extract<ConnectionTabMessage, { type: 'connectionLogs' }> {
    const connection = this.manager.find(connectionId);
    const fromMs = Math.floor(atMs / MINUTE_MS) * MINUTE_MS;
    const spans = connection ? this.manager.remote.readSpans(connection.id) : [];
    const minute = minuteLogs(connection ? this.events(connection) : [], spans, fromMs, now);
    return {
      type: 'connectionLogs',
      connectionId,
      fromMs,
      ...(minute.sessionId ? { sessionId: minute.sessionId } : {}),
      total: minute.total,
      logs: minute.logs.map(({ level, message, raw, timestampMs }) => ({
        level,
        message: (message ?? raw ?? '').slice(0, 500),
        atMs: timestampMs!,
      })),
    };
  }
}
