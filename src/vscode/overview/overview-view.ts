// What the Logline overview shows, built from what the window already knows: no capture path is touched.
import type { ServerSummary } from '../../capture/session-registry';
import type { ErrorGroup } from '../../core/log-analysis';
import { failed, slow, type RecentRequest } from '../../core/recent-requests';
import type { StatusItem } from '../../core/status';
import type { ConnectionView } from '../../protocol/messages';
import type {
  OverviewAi,
  OverviewAlert,
  OverviewErrorGroup,
  OverviewFix,
  OverviewRequests,
  OverviewRunSection,
  OverviewSource,
  OverviewView,
} from '../../protocol/overview';

/** The most sources of each kind the overview lists; the Logs panel's rail has the rest. */
export const OVERVIEW_SOURCES_MAX = 50;
/** The most error groups the overview lists; Analyze has the rest. */
export const OVERVIEW_ERROR_GROUPS = 3;

export interface OverviewInput {
  status: StatusItem[];
  retained: number;
  bytes: number;
  maxBytes: number;
  errors: number;
  /** The retained errors, grouped as Analyze groups them, most errors first. */
  errorGroups: readonly ErrorGroup[];
  /** The source a group's errors came from, by the name the Run view gives it. */
  errorSource?(group: ErrorGroup): string | undefined;
  servers: ServerSummary[];
  /** Retained logs of a source. */
  events(serverId: string): number;
  connections: Pick<ConnectionView, 'sourceId' | 'label' | 'tailing'>[];
  run: OverviewRunSection;
  fixes?: OverviewFix[];
  alerts?: OverviewAlert[];
  requests?: OverviewRequests;
  ai: OverviewAi;
}

/** The newest operations the overview lists; failed and slow ones are listed besides, wherever they are. */
export const OVERVIEW_REQUESTS_RECENT = 50;

/** The Requests section, from the operations kept, most recently served first. */
export function overviewRequests(list: readonly RecentRequest[]): OverviewRequests {
  const rows = list
    .map((request, index) => ({ request, index, failed: failed(request), slow: slow(request) }))
    .filter((row) => row.index < OVERVIEW_REQUESTS_RECENT || row.failed || row.slow);
  return {
    list: rows.map(({ request, failed, slow }) => ({
      operation: request.operation,
      count: request.count,
      ...(request.status !== undefined ? { status: request.status } : {}),
      ...(request.ms !== undefined ? { ms: request.ms } : {}),
      failed,
      slow,
      trace: request.traceId !== undefined,
    })),
    total: list.length,
    failed: rows.filter((row) => row.failed).length,
    slow: rows.filter((row) => row.slow).length,
  };
}

const live = (status: string) => status === 'running' || status === 'stopping';

const errorGroup = (group: ErrorGroup, source: string | undefined): OverviewErrorGroup => ({
  key: group.key,
  message: group.message,
  count: group.count,
  ...(group.location ? { location: group.location } : {}),
  ...(group.isNew ? { isNew: true } : {}),
  ...(source ? { source } : {}),
});

export function overviewView(input: OverviewInput): OverviewView {
  const connected = new Set(input.connections.map((connection) => connection.sourceId));
  const byId = new Map(input.servers.map((server) => [server.id, server]));
  const local: OverviewSource[] = input.servers
    // Agent sessions are listed under AI usage, with what each spent.
    .filter((server) => !connected.has(server.id) && server.kind !== 'agent')
    .map((server) => ({
      id: server.id,
      label: server.label,
      ...(server.kind ? { kind: server.kind } : {}),
      running: live(server.status),
      events: input.events(server.id),
      ...(server.canStop ? { canStop: true } : {}),
    }))
    // Running sources first, each group in the rail's order.
    .sort((a, b) => Number(b.running) - Number(a.running))
    .slice(0, OVERVIEW_SOURCES_MAX);
  const connections: OverviewSource[] = input.connections.slice(0, OVERVIEW_SOURCES_MAX).map((connection) => {
    const server = byId.get(connection.sourceId);
    return {
      id: connection.sourceId,
      label: connection.label,
      running: connection.tailing || (server ? live(server.status) : false),
      events: input.events(connection.sourceId),
      ...(server?.canStop ? { canStop: true } : {}),
    };
  });
  return {
    type: 'overview',
    logs: input.retained,
    errors: input.errors,
    errorGroups: input.errorGroups
      .slice(0, OVERVIEW_ERROR_GROUPS)
      .map((group) => errorGroup(group, input.errorSource?.(group))),
    errorGroupCount: input.errorGroups.length,
    bytes: input.bytes,
    maxBytes: input.maxBytes,
    status: input.status.map((item) => ({
      area: item.area,
      state: item.state,
      summary: item.summary,
      ...(item.action ? { action: item.action.label } : {}),
    })),
    local,
    connections,
    run: input.run,
    fixes: input.fixes ?? [],
    alerts: input.alerts ?? [],
    requests: input.requests ?? { list: [], total: 0, failed: 0, slow: 0 },
    ai: input.ai,
  };
}
