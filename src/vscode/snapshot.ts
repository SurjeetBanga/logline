import type { Ingestion } from '../capture/ingestion';
import type { RuntimeState } from '../capture/runtime-state';
import type { SessionRegistry } from '../capture/session-registry';
import type { LogStore } from '../core/log-store';
import { highlighter, highlightsUseChanges } from '../core/highlights';
import { getField, parseQuery, usesChangedScope } from '../core/query/query';
import type { Settings } from '../core/settings';
import { costSettings } from './costs';
import type { Marker } from '../core/markers';
import type { LogEvent } from '../core/types';
import type {
  AgentHintView,
  AgentSetupView,
  ConnectionView,
  DoctorFindingView,
  GuideStatus,
  RowEvent,
  Snapshot,
  ViewRequest,
} from '../protocol/messages';
import type { LogPersistence } from '../storage/log-persistence';
import type { SavedSearches } from '../storage/saved-searches';
import type { AgentLogAccess } from './agent/agent-access';
import type { ReceiverStatus } from '../capture/otlp-receiver';

function pickColumns(event: LogEvent, columns: string[]): LogEvent['fields'] {
  const fields = event.fields;
  if (!fields) return fields;
  const picked: Record<string, string | number | boolean> = {};
  for (const column of columns) {
    const value = Object.hasOwn(fields, column) ? fields[column] : getField(event, column);
    if (value !== undefined) {
      if (column === '__proto__')
        Object.defineProperty(picked, column, { value, enumerable: true, writable: true, configurable: true });
      else picked[column] = value;
    }
  }
  return picked;
}

export interface SnapshotSources {
  store: LogStore;
  config: Settings;
  registry: SessionRegistry;
  state: RuntimeState;
  ingestion: Ingestion;
  persistence: LogPersistence;
  searches: SavedSearches;
  running: boolean;
  guideStatus: GuideStatus;
  agentAccess: AgentLogAccess;
  terminalCapture?: {
    /** Whether this window captures, which a window with no folder open can set apart from the setting. */
    isEnabled: boolean;
    status(): { state: 'off' | 'waiting' | 'capturing' | 'attention'; detail: string; active: number; failed: number };
  };
  otlp?: { status(): ReceiverStatus };
  spans?: { traceCount: number; revision?: number; genAiCount?: number; genAiRevision?: number };
  metrics?: { size: number; revision: number };
  /** Saved connections, listed as sources before they have runs. */
  connections?: ConnectionView[];
  /** What each row links to: its log statement and that statement's worst finding. */
  rowLinks?(event: LogEvent): Pick<RowEvent, 'site' | 'finding'>;
  doctor?: { revision: number; total: number; findings?: DoctorFindingView[] };
  /** MCP clients such as Claude Code that called recently, the latest first. */
  agentClients?: string[];
  agentAsk?: Snapshot['agentAsk'];
  /** Dividers the panel draws between rows. */
  markers?: readonly Marker[];
  /** Which agents can read shared logs. */
  agentSetup?: AgentSetupView;
  /** Changes whenever `rowLinks` could answer differently for an event already sent. */
  rowLinksVersion?: string;
  /** Files changed since the last commit, while the workspace is a git repository. */
  changes?: { files: number };
  /** Agents whose sessions the rail offers to show. */
  agentHints?: AgentHintView[];
  agentSessionsOffer?: boolean;
}

// The newest page only changes at its ends: matches are appended and the
// oldest leave. So rows a view holds up to `have.last` are still the start of
// the new page, unless the page is sorted, a deeper page that slides with new
// events, or a `last:` window that moves with the clock.
function keptRows(
  msg: Extract<ViewRequest, { type: 'snapshot' }>,
  events: LogEvent[],
  rowsVersion: string,
): number | undefined {
  const have = msg.have;
  if (!have || have.version !== rowsVersion || msg.sort || (msg.page && msg.before === undefined)) return undefined;
  if (parseQuery((msg.query ?? '').slice(0, 256)).some((group) => group.some((token) => token.canonical === 'last')))
    return undefined;
  let low = 0,
    high = events.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const id = events[middle].id;
    if (id === have.last) return middle + 1 <= have.count ? middle + 1 : undefined;
    if (id < have.last) low = middle + 1;
    else high = middle - 1;
  }
  return undefined;
}
export function buildSnapshot(
  msg: Extract<ViewRequest, { type: 'snapshot' }>,
  {
    store,
    config,
    registry,
    state,
    ingestion,
    persistence,
    searches,
    running,
    guideStatus,
    agentAccess,
    terminalCapture,
    otlp,
    spans,
    metrics,
    connections,
    rowLinks,
    doctor,
    agentClients,
    agentAsk,
    markers,
    agentSetup,
    rowLinksVersion,
    changes,
    agentHints,
    agentSessionsOffer,
  }: SnapshotSources,
): Snapshot {
  const options = {
    query: msg.query,
    serverId: msg.serverId,
    sessionId: msg.sessionId,
    levels: msg.levels,
    page: msg.page,
    before: msg.before,
    sort: msg.sort,
    sortDirection: msg.sortDirection,
  };
  const configured = config.get<string[]>('columns', []);
  const columns = configured.length ? configured : store.columns(options.serverId);
  const columnFields = store.columnFields(options.serverId);
  const requestedColumns = Array.isArray(msg.columns)
    ? msg.columns.filter((field): field is string => typeof field === 'string' && columnFields.includes(field))
    : [];
  const projectedColumns = [...new Set([...columns, ...requestedColumns])];
  const result = store.page(options);
  // A row only ever reads the displayed field columns, but a structured
  // payload can carry dozens of keys per event. Trimming here keeps the
  // refresh payload proportional to what is on screen rather than to how
  // wide the log records happen to be.
  // Rows matched by `changed:true` stop matching when the diff changes, so
  // held rows only continue while the diff they were matched against holds.
  const changeVersion = usesChangedScope(parseQuery((msg.query ?? '').slice(0, 256)))
    ? (store.changeScope?.version ?? null)
    : null;
  // Highlighted rows change with the rules, and with the diff when a rule has a `changed:` term.
  const highlights = msg.highlights?.length ? msg.highlights : undefined;
  const highlight = highlighter(highlights, store.changeScope);
  const highlightVersion = highlights
    ? [highlights, highlightsUseChanges(highlights) ? (store.changeScope?.version ?? null) : null]
    : null;
  const rowsVersion = JSON.stringify([
    state.generation,
    projectedColumns,
    rowLinksVersion ?? null,
    changeVersion,
    ...(highlightVersion ? [highlightVersion] : []),
  ]);
  const keep = keptRows(msg, result.events, rowsVersion);
  const highlightOf = (event: LogEvent) => {
    const rule = highlight?.(event);
    return rule === undefined ? {} : { highlight: rule };
  };
  const events = result.events.slice(keep ?? 0).map((event) => {
    const traceId = getField(event, 'traceId');
    return {
      ...event,
      fields: pickColumns(event, projectedColumns),
      ...(typeof traceId === 'string' && traceId ? { traceId } : {}),
      ...rowLinks?.(event),
      ...highlightOf(event),
    };
  });
  const sessions = registry.sessionSummaries();
  const known = new Set(sessions.map((session) => `${session.serverId}\0${session.id}`));
  // Imported files and retained runs whose registry record has been pruned
  // still need to be selectable in the run picker.
  for (const serverId of store.serverIds())
    for (const sessionId of store.sessionIds(serverId)) {
      if (sessionId === '*' || known.has(`${serverId}\0${sessionId}`)) continue;
      const label = store.serverLabel(serverId) ?? serverId;
      sessions.push({
        id: sessionId,
        server: label,
        serverId,
        status: 'exited',
        startedAt: 0,
        sourceKind: 'import',
        owned: false,
        canStop: false,
        captureComplete: true,
        command: label,
      });
    }
  const costs = costSettings(config);
  return {
    type: 'snapshot',
    ...result,
    events,
    rowsVersion,
    ...(keep !== undefined ? { keep, keepFirst: result.events[0].id } : {}),
    columns,
    columnFields,
    fields: store.fieldNames(),
    status: state.status,
    command: state.command,
    running,
    servers: registry.serverSummaries(
      [
        ...config.get<{ id: string; label: string }[]>('servers', []),
        ...(connections ?? []).map((connection) => ({ id: connection.sourceId, label: connection.label })),
      ],
      store,
    ),
    sessions,
    searches: { saved: searches.savedSearches() },
    newest: ingestion.sequence,
    generation: state.generation,
    persistDropped: persistence.persistDropped,
    timezone: config.get('timezone', 'local'),
    newestFirst: config.get('newestFirst', true),
    guideStatus,
    agentSharing: agentAccess.status(),
    captureTerminals: terminalCapture ? terminalCapture.isEnabled : config.get('captureTerminals', false),
    captureStatus: terminalCapture?.status(),
    otlp: otlp?.status(),
    traceCount: spans?.traceCount ?? 0,
    ...(spans?.revision ? { tracesRevision: spans.revision } : {}),
    ...(metrics?.size ? { metrics: { series: metrics.size, revision: metrics.revision } } : {}),
    ...(spans?.genAiCount ? { aiCalls: { calls: spans.genAiCount, revision: spans.genAiRevision ?? 0 } } : {}),
    ...(Object.keys(costs).length ? { pricing: costs } : {}),
    ...(doctor ? { doctor } : {}),
    ...(agentClients?.length ? { agentClients } : {}),
    ...(agentAsk ? { agentAsk } : {}),
    ...(markers?.length ? { markers: [...markers] } : {}),
    ...(agentSetup ? { agentSetup } : {}),
    ...(changes ? { changes } : {}),
    ...(agentHints?.length ? { agentHints } : {}),
    ...(agentSessionsOffer ? { agentSessionsOffer } : {}),
    ...(connections?.length ? { connections } : {}),
  };
}
