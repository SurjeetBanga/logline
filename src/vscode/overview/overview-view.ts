// What the Logline overview shows, built from what the window already knows: no capture path is touched.
import type { ServerSummary } from '../../capture/session-registry';
import type { StatusItem } from '../../core/status';
import type { ConnectionView } from '../../protocol/messages';
import type { OverviewSource, OverviewView } from '../../protocol/overview';
import type { SavedSearch } from '../../storage/saved-searches';

/** The most sources of each kind the overview lists; the Logs panel's rail has the rest. */
export const OVERVIEW_SOURCES_MAX = 50;

export interface OverviewInput {
  status: StatusItem[];
  retained: number;
  bytes: number;
  maxBytes: number;
  errors: number;
  servers: ServerSummary[];
  /** Retained logs of a source. */
  events(serverId: string): number;
  connections: Pick<ConnectionView, 'sourceId' | 'label' | 'tailing'>[];
  searches: Pick<SavedSearch, 'id' | 'name' | 'query' | 'watch'>[];
  /** New matches of a watched search since it was last shown. */
  matched?(id: string): number;
  sharing: { active: boolean; sources: number };
  agents: string[];
}

const live = (status: string) => status === 'running' || status === 'stopping';

export function overviewView(input: OverviewInput): OverviewView {
  const connected = new Set(input.connections.map((connection) => connection.sourceId));
  const byId = new Map(input.servers.map((server) => [server.id, server]));
  const local: OverviewSource[] = input.servers
    .filter((server) => !connected.has(server.id))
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
    searches: input.searches.map(({ id, name, query, watch }) => {
      const matched = watch ? (input.matched?.(id) ?? 0) : 0;
      return { id, name, query, ...(watch ? { watch: true } : {}), ...(matched ? { matched } : {}) };
    }),
    sharing: input.sharing,
    agents: input.agents,
  };
}
