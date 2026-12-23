import type { AgentStage } from '../core/agents/agent-connection';
import { isAgentName, type AgentName } from '../core/agents/agent-session';
import type { IntegrationCause } from '../core/integration-cause';
import type { ShellFamily } from '../core/shell-integration';
import { parseUsageRequest, type UsageRequest } from './usage-messages';
import { parseAgentRequest, type AgentAskView, type AgentRequest, type AgentSessionsMessage } from './agent-messages';
import { parseAggregateRequest, type AggregateMessage, type AggregateRequest } from './aggregate-messages';
import { parseParserRequest, type ParserMessage, type ParserRequest } from './parser-messages';
import type { ServerSummary, SessionRegistry } from '../capture/session-registry';
import type { ConnectionCategory, FormUpdate } from '../core/connections/connection-form';
import type { ExceptionBlock } from '../core/errors/exceptions';
import type { GenAiCallDetail, GenAiSummary } from '../core/otel/gen-ai';
import type { CostSettings } from '../core/model-prices';
import { ANALYSIS_CAPS, parseSeries, type AnalysisLimits, type SeriesSpec } from '../core/analysis-limits';
import type { AnalysisResult } from '../core/log-analysis';
import type { Marker } from '../core/markers';
import type { HighlightSpec } from '../core/highlights';
import { highlightSpecs } from './highlight-specs';
import type { PageOptions, Stats, SuggestedValue } from '../core/log-store';
import type { LogEvent } from '../core/types';
import type { SavedSearch } from '../storage/saved-searches';
import type { AgentShareStatus } from '../core/agents/agent-types';
import type { MetricSeriesView } from '../core/otel/metrics';
import type { MapPart } from '../core/otel/service-map';
import type { SpanDetail, TraceView } from '../core/otel/traces';
import { isRequestId, isTraceId, type RequestList } from '../core/request-list';
import type { ReceiverStatus } from '../capture/otlp-receiver';
import type { RemoteRunInfo } from '../capture/remote-source';
import { RANGE_CHOICES, type ConnectionType } from '../core/connections/connections';
import type { CompareRequest, CompareView } from './compare-messages';
import { parseConnectionTabRequest, type ConnectionTabMessage, type ConnectionTabRequest } from './connection-messages';
import {
  parseMapPart,
  parseTraceViewRequest,
  type TraceViewMessage,
  type TraceViewRequest,
  type TraceViewType,
} from './trace-view-messages';
import type { MetricSeriesData } from '../core/query/metric-query';
import { FEEDBACK_TEXT_LIMIT, type FeedbackOpen, type FeedbackRequest, type FeedbackResult } from '../core/feedback';
import { EMPTY_ACTIONS, type EmptyAction } from './empty-actions';

export interface Filter {
  query?: string;
  serverId?: string;
  sessionId?: string;
  levels?: string[];
}
/**
 * The rows a view already holds for the same request, so a refresh can send
 * only the rows that follow them. `version` is the `rowsVersion` they came with.
 */
export interface HeldRows {
  last: number;
  count: number;
  version: string;
}
/** The panel's Update button: a version to install, being installed, or installed and waiting for a reload. */
export interface UpdateStatus {
  version: string;
  state: 'available' | 'installing' | 'ready';
}

/** What the About dialog shows: Logline's version, the editor, and the system. */
export interface AboutInfo {
  version: string;
  editor: string;
  system: string;
}
/** A button in the About dialog. */
export type AboutAction = 'whatsNew' | 'author' | 'github' | 'issue' | 'copy';
const ABOUT_ACTIONS: readonly AboutAction[] = ['whatsNew', 'author', 'github', 'issue', 'copy'];

export type ViewRequest =
  | ({
      type: 'snapshot';
      columns?: string[];
      requestId?: number;
      doctorRevision?: number;
      have?: HeldRows;
      /** Highlight rules' queries: each row says which one it matches first. */
      highlights?: HighlightSpec[];
    } & PageOptions)
  | ({
      type: 'analysis';
      sessionId?: string;
      from?: number;
      to?: number;
      requestId?: number;
      /** More rows of the long sections than a first page, as the reader asked for them. */
      more?: AnalysisLimits;
      /** A window to contrast with the rest of the logs, rather than the errors. */
      focus?: { from: number; to: number };
      /** Searches and numeric fields to chart over time beside volume. */
      series?: SeriesSpec[];
    } & Filter)
  | AggregateRequest
  | ({ type: 'export' | 'exportForAI' } & Filter)
  | ({ type: 'copyFiltered' } & Filter)
  | ({ type: 'saveSearch'; name?: string } & Filter)
  | { type: 'deleteSavedSearch'; id: string }
  | { type: 'watchSavedSearch'; id: string; watch: boolean }
  | { type: 'autocomplete'; input?: string; serverId?: string }
  | { type: 'context'; id: number }
  | { type: 'details' | 'copy'; id: number; target?: 'main' | 'context' }
  | { type: 'openSource'; id: number; block: number; line: number }
  | { type: 'openLogSite' | 'breakOnEvent'; id: number }
  | { type: 'doctorAction'; action: DoctorAction; siteId?: string }
  /** A thumbs up or down on a log doctor finding, by its kind. */
  | { type: 'doctorFeedback'; code: string; helpful: boolean }
  /** The panel tour ended: finished, or skipped. */
  | { type: 'tourEnded'; finished: boolean }
  | { type: 'connectAgent'; agent?: 'claude' | 'codex' | 'host' }
  /** Reload the window, which starts the editor's own agent's MCP servers again. */
  | { type: 'reloadWindow' }
  | { type: 'agentHint'; action: 'show' | 'dismiss'; agent: AgentHintView['agent'] }
  | { type: 'showAgentSessions' }
  | UsageRequest
  | { type: 'installUpdate' }
  | { type: 'panelSize'; width: number }
  | { type: 'showStatus' }
  /** Open the Logline side bar on its Run view. */
  | { type: 'showSideBar' }
  /** A divider at the current time, or taking one away. */
  | { type: 'addMarker' }
  | { type: 'removeMarker'; id: number }
  | { type: 'showAbout' }
  | { type: 'aboutAction'; action: AboutAction }
  | { type: 'emptyAction'; action: EmptyAction }
  | ({ type: 'breakOnQuery' } & Filter)
  | { type: 'trace'; traceId: string; by?: 'requestId' }
  /** With `through`, only the requests behind one part of the service map, drawn with the same filter. */
  | { type: 'traces'; operation?: string; through?: MapPart & Filter }
  | TraceViewRequest
  | { type: 'metrics' }
  | { type: 'aiCalls' }
  | { type: 'aiCall' | 'copyAiCall'; traceId: string; spanId: string }
  | { type: 'span'; traceId: string; spanId: string }
  /** Copies a trace's id, or with a span its id or, with `whole`, the span as JSON. */
  | { type: 'copySpan'; traceId: string; spanId?: string; whole?: boolean }
  | { type: 'toggleOtlp'; enabled: boolean }
  | { type: 'exportContext'; ids: number[] }
  | { type: 'shareWithAgent'; sourceIds?: string[]; sessionIds?: string[]; anchor?: number; chooseRuns?: boolean }
  | { type: 'stopSharing' }
  | { type: 'askCopilot'; anchor?: number }
  | AgentRequest
  | ParserRequest
  /** An agent's tool call: show the app's logs while it ran, open the session's transcript, or paste its command in a terminal. */
  | { type: 'agentCall'; id: number; action: 'logs' | 'transcript' | 'terminal' }
  | { type: 'shareEvent'; id: number }
  /** Keep the headers and bodies of later requests to the origin of this browser request. */
  | { type: 'recordRequestDetails'; id: number }
  | { type: 'toggleTerminalCapture'; enabled: boolean }
  | { type: 'showGuide'; section?: 'guide' | 'whatsNew' }
  | { type: 'run'; serverId?: string }
  | { type: 'stop'; serverId?: string; sessionId?: string }
  | { type: 'removeSource'; serverId: string }
  | { type: 'removeRun'; sessionId: string }
  | { type: 'removeFinishedRuns'; serverId: string }
  /** Read agent sessions again from their start: one run's, one agent's, or with neither every one's. */
  | { type: 'reloadAgentSessions'; serverId?: string; sessionId?: string }
  | { type: 'removeConnection' | 'editConnection'; connectionId: string }
  /** A message from the Connection form; the connection manager checks `request` itself. */
  | { type: 'connectionForm'; session: number; request: Record<string, unknown> }
  | { type: 'connectionPreview'; connectionId: string; query: string; range: string }
  | {
      type: 'connectionFetch';
      connectionId: string;
      query: string;
      range: string;
      /** An exact window, such as one selected on a metric chart, instead of the range. */
      fromMs?: number;
      toMs?: number;
      /** A query in the store's own syntax, sent as typed, instead of `query`. */
      native?: string;
    }
  | { type: 'metricQuery'; connectionId: string; query: string; range: string }
  | { type: 'metricNames'; connectionId: string; search: string }
  | { type: 'metricWatch'; connectionId: string; query: string; enabled: boolean }
  | { type: 'connectionTail'; connectionId: string; query: string; enabled: boolean; native?: string }
  | { type: 'connectionServices'; connectionId: string; range: string }
  | { type: 'connectionSql' | 'connectionLink'; connectionId: string }
  | { type: 'connectionAgents'; connectionId: string; enabled: boolean }
  | ConnectionTabRequest
  | ({ type: 'compare' } & CompareRequest)
  | { type: 'config'; setting?: string }
  | { type: 'import' | 'clear' | 'manageServers' | 'openBrowser' | 'followFile' | 'followSystemLog' }
  | { type: 'followDocker' | 'followKubernetes' }
  /** `category` opens the form on that kind of store only. */
  | { type: 'addConnection'; category?: ConnectionCategory }
  /** Suggest a feature or vote on what's next, from the More actions menu. */
  | { type: 'suggestFeature' | 'voteOnNext' }
  /** What the feedback form submitted. */
  | ({ type: 'feedbackSend' } & FeedbackRequest)
  | { type: 'feedbackPreview'; text: string };

export type { CompareRequest, CompareSample, CompareView } from './compare-messages';

/** A saved connection as the Logs panel lists it. */
export interface ConnectionView {
  id: string;
  /** The source its runs are captured under. */
  sourceId: string;
  label: string;
  type: ConnectionType;
  /** Whether searches can run: always for Datadog, once a log table is mapped for a database. */
  mapped: boolean;
  /** Whether it runs queries typed by a person (databases do, Datadog does not). */
  sql: boolean;
  /** What those queries are written in, when not SQL: MongoDB filters and pipelines. */
  language?: 'mongo';
  /** Metric queries watched into the Metrics list. */
  watching: string[];
  /** Whether agents may fetch from it. */
  agents: boolean;
  tailing: boolean;
  /** What the running tail follows, as typed, and whether in the store's own syntax. */
  tail?: { query: string; native: boolean };
  /** The latest fetch or tail. */
  last?: RemoteRunInfo;
}

export interface Snapshot extends Stats {
  type: 'snapshot';
  requestId?: number;
  events?: RowEvent[];
  page?: number;
  pages?: number;
  matched?: number;
  /**
   * Set when `events` only holds rows after the view's held rows: keep the
   * newest `keep` held rows, the first of which has id `keepFirst`.
   */
  keep?: number;
  keepFirst?: number;
  /** Identifies how rows were projected and linked; held rows are reusable only with the same version. */
  rowsVersion?: string;
  /** Show the newest row at the top of the table. */
  newestFirst?: boolean;
  columns: string[];
  columnFields: string[];
  fields: string[];
  status: string;
  command: string;
  running: boolean;
  servers: ServerSummary[];
  sessions: ReturnType<SessionRegistry['sessionSummaries']>;
  searches: { saved: SavedSearch[] };
  newest: number;
  generation: number;
  persistDropped: number;
  timezone: string;
  guideStatus: GuideStatus;
  /** An update to offer, for someone whose editor does not update Logline by itself. */
  update?: UpdateStatus;
  agentSharing: AgentShareStatus;
  captureTerminals: boolean;
  captureStatus?: {
    state: 'off' | 'waiting' | 'capturing' | 'attention';
    detail: string;
    active: number;
    failed: number;
    /** Open terminals without shell integration, whose commands cannot be captured, and the shell of the first. */
    unreadable?: number;
    shell?: ShellFamily;
    /** A terminal of that shell can be opened in a form Logline reads: PowerShell (Logline). */
    fixable?: boolean;
    /** Why the first cannot be read, once found; its PowerShell's version, and false when its profile does not run. */
    cause?: IntegrationCause;
    version?: string;
    profileRuns?: boolean;
  };
  /** A filter requested from the editor, such as a log statement's CodeLens, applied once. */
  applyQuery?: string;
  /** What the search box calls applyQuery, such as `Error: ECONNREFUSED 127.0.0.1:5432`, as one chip. */
  applyName?: string;
  /** A view to open with applyQuery, such as Analyze for the Overview's Show all of its errors, applied once. */
  openView?: 'analysis';
  /** A trace requested from the editor, opened once. */
  openTrace?: string;
  /** A source to select, such as a connection just added, applied once. */
  applySource?: string;
  /** With applySource, a run of that source to select, such as a search just run. */
  applyRun?: string;
  /** Saved connections to log stores outside the editor. */
  connections?: ConnectionView[];
  /** A comparison to open, such as after a local run finished, applied once. */
  openCompare?: CompareRequest;
  /** A control to point at for the guide's Show me, and one to point at while it is hidden, applied once. */
  reveal?: { target: string; fallback?: string };
  /** Start the guided tour of the panel, applied once. */
  startTour?: boolean;
  /** Open the feedback form, applied once. */
  openFeedback?: FeedbackOpen;
  /** Open the About dialog, applied once. */
  openAbout?: AboutInfo;
  /** Open the Share panel, applied once. */
  openShare?: boolean;
  /** Open the Connection form as a tab, applied once; its messages carry `session`. */
  openConnectionForm?: { session: number; title: string; connectionId?: string; category?: ConnectionCategory };
  otlp?: ReceiverStatus;
  /** Traces with spans currently retained. */
  traceCount?: number;
  /** Changes whenever a span arrives or the retained spans are cleared. */
  tracesRevision?: number;
  /** OpenTelemetry metric series retained, and a revision that changes with every new data point. */
  metrics?: { series: number; revision: number };
  /** Retained GenAI spans (model calls, tool executions, agent runs), and a revision that changes with spans. */
  aiCalls?: { calls: number; revision: number };
  /** How the AI tab prices LLM calls, when a setting differs from the defaults. */
  pricing?: CostSettings;
  /**
   * Log doctor findings, worst first, while log doctor is on. `findings` is
   * left out when the view already has this revision.
   */
  doctor?: { revision: number; total: number; findings?: DoctorFindingView[] };
  /** MCP clients such as Claude Code and Codex that read shared logs recently, the latest first. */
  agentClients?: string[];
  agentAsk?: AgentAskView;
  /** Dividers to draw between rows by their time, oldest first; never events. */
  markers?: Marker[];
  /** Which agents can read shared logs, for the Share panel. */
  agentSetup?: AgentSetupView;
  /** Files changed since the last commit, while the workspace is a git repository. */
  changes?: { files: number };
  /** Agents the rail offers: with recent sessions here while agent sessions are off, or removed while on. */
  agentHints?: AgentHintView[];
  /** Add logs offers agent sessions: they are off, or an agent's source was removed. */
  agentSessionsOffer?: boolean;
}
/** An agent whose sessions the rail offers to show. */
export interface AgentHintView {
  agent: AgentName;
  label: string;
  /** Its sessions in an open folder in the last day. */
  sessions: number;
}
/** Which agents are set up to read shared logs. */
export interface AgentSetupView {
  /** Whether Logline accepts MCP clients such as Claude Code and Codex in this window (logline.externalAgents). */
  external: boolean;
  /** Whether GitHub Copilot Chat is installed. */
  copilot: boolean;
  /** Agents with Logline's skills installed, which Connect set up: `Claude Code`, `Codex`. */
  connected: string[];
  /** By agent name, how far each one got: set up, its server registered, and started by the agent since. */
  stages?: Record<string, AgentStage>;
  /** The agent built into this editor, such as `Cursor`, when Logline runs in one. */
  host?: string;
}
/**
 * A table row: the event with its displayed fields, plus what the row links
 * to: its trace, whether its log statement is known, and that statement's
 * worst log doctor finding.
 */
export type RowEvent = LogEvent & {
  traceId?: string;
  site?: boolean;
  finding?: { severity: FindingSeverity; message: string };
  /** The highlight rule the row matches first. */
  highlight?: number;
};
export type FindingSeverity = 'warning' | 'information' | 'hint';
/** A log doctor finding as the Logs panel shows it. */
/**
 * A log doctor finding as the Logs panel shows it: on a log statement (`siteId`,
 * `file`, `line`), or in a source's output that no statement accounts for
 * (`source`, and `eventId` of an example).
 */
export interface DoctorFindingView {
  siteId?: string;
  code: string;
  severity: FindingSeverity;
  message: string;
  file?: string;
  line?: number;
  source?: string;
  eventId?: number;
  /** A trace that shows an OpenTelemetry finding. */
  traceId?: string;
}
/** What the Logs panel can do with a finding; `report` opens the health report. */
export type DoctorAction = 'open' | 'showEvents' | 'fix' | 'report';
/** Links offered with an open event, resolved by the host. */
export interface DetailLinks {
  /** The log statement that produced the event, as `path:line`. */
  site?: string;
  traceId?: string;
  /** Log doctor findings on that statement. */
  findings?: DoctorFindingView[];
  /** The crash or stack trace that followed this JSON error, with its own frames. */
  crash?: { id: number; message: string; exceptions: ExceptionBlock[] };
  /** For a crash, the JSON error it followed. */
  attachedTo?: { id: number; message: string };
  /** The event is an error as Analyze counts them, so Investigate can watch for it. */
  error?: boolean;
  /** The plain-text format its fields were read from, such as `Access log`. */
  format?: string;
}
export interface GuideStatus {
  version: string;
  unread: boolean;
}
export type HostMessage =
  | Snapshot
  | AgentSessionsMessage
  | ParserMessage
  | ({ type: 'feedbackResult' } & FeedbackResult)
  | { type: 'feedbackPreview'; text: string; sent: string }
  | { type: 'snapshotError'; requestId?: number; message: string }
  | { type: 'update' | 'serversChanged' }
  | ({ type: 'guideStatus' } & GuideStatus)
  | { type: 'context'; id: number; events: LogEvent[]; server?: string; missing: boolean }
  | ({
      type: 'details';
      id: number;
      text: string;
      target: 'main' | 'context';
      exceptions: ExceptionBlock[];
      /** The event is no longer retained. */
      missing?: boolean;
    } & DetailLinks)
  | { type: 'searches'; searches: { saved: SavedSearch[] }; saved?: SavedSearch }
  | { type: 'autocomplete'; input: string; serverId?: string; fields: string[]; values: SuggestedValue[] }
  | { type: 'analysis'; analysis: AnalysisResult; requestId?: number }
  | AggregateMessage
  /** A view's request failed on the host; `traceId` names the trace a waterfall asked for. */
  | {
      type: 'viewError';
      view: 'analysis' | 'traces' | 'trace' | 'span' | TraceViewType;
      requestId?: number;
      traceId?: string;
      spanId?: string;
      message: string;
    }
  | { type: 'trace'; trace: TraceView; by?: 'requestId' }
  | ({ type: 'traces'; operation?: string; through?: MapPart } & RequestList)
  | TraceViewMessage
  | { type: 'span'; traceId: string; spanId: string; detail?: SpanDetail }
  | { type: 'aiCalls'; aiCalls: GenAiSummary }
  | { type: 'aiCall'; traceId: string; spanId: string; detail?: GenAiCallDetail }
  | { type: 'metrics'; metrics: MetricSeriesView[] }
  | { type: 'compare'; view?: CompareView; error?: string }
  | {
      type: 'metricQuery';
      connectionId: string;
      query: string;
      range: string;
      result?: { series: MetricSeriesData[]; statement: string; elapsedMs: number; fromMs: number; toMs: number };
      error?: string;
    }
  | { type: 'metricNames'; connectionId: string; search: string; names: string[] }
  | {
      type: 'connectionServices';
      connectionId: string;
      range: string;
      /** The services that logged in the range, most logs first; without counts from a store that cannot count them. */
      services: { name: string; count?: number }[];
      error?: string;
    }
  | { type: 'connectionForm'; session: number; update: FormUpdate }
  | ConnectionTabMessage
  | {
      type: 'connectionPreview';
      connectionId: string;
      query: string;
      range: string;
      /** The SQL the search would run, and the terms Logline would apply to the fetched rows. */
      statement?: string;
      local: string[];
      error?: string;
    };
// Snapshots also carry sharing status, so the webview keeps its indicator after a notification-driven refresh.

/** How many more rows of each long section to list, each a count no larger than its cap. */
function analysisMore(value: unknown): AnalysisLimits | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const more: AnalysisLimits = {};
  for (const key of Object.keys(ANALYSIS_CAPS) as (keyof AnalysisLimits)[]) {
    const wanted = (value as Record<string, unknown>)[key];
    if (Number.isSafeInteger(wanted) && (wanted as number) > 0)
      more[key] = Math.min(wanted as number, ANALYSIS_CAPS[key]);
  }
  return Object.keys(more).length ? more : undefined;
}

/** A window of time, its ends finite and in order. */
function analysisFocus(value: unknown): { from: number; to: number } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { from, to } = value as Record<string, unknown>;
  return Number.isFinite(from) && Number.isFinite(to) && (from as number) < (to as number)
    ? { from: from as number, to: to as number }
    : undefined;
}

function heldRows(value: unknown): HeldRows | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { last, count, version } = value as Record<string, unknown>;
  return Number.isSafeInteger(last) &&
    Number.isSafeInteger(count) &&
    (count as number) > 0 &&
    typeof version === 'string'
    ? { last: last as number, count: count as number, version }
    : undefined;
}

/** Normalize untrusted webview input once, before dispatching any host action. */
export function parseViewRequest(value: unknown): ViewRequest | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const msg = value as Record<string, unknown>;
  const string = (key: string) => (typeof msg[key] === 'string' ? (msg[key] as string) : undefined);
  const strings = (key: string) =>
    Array.isArray(msg[key]) ? (msg[key] as unknown[]).filter((v): v is string => typeof v === 'string') : undefined;
  const number = (key: string) =>
    typeof msg[key] === 'number' && Number.isFinite(msg[key]) ? (msg[key] as number) : undefined;
  const index = (key: string) =>
    Number.isSafeInteger(msg[key]) && (msg[key] as number) >= 0 ? (msg[key] as number) : undefined;
  const filter = {
    query: string('query'),
    serverId: string('serverId'),
    levels: strings('levels'),
    ...(string('sessionId') ? { sessionId: string('sessionId') } : {}),
  };
  switch (msg.type) {
    case 'snapshot':
      return {
        type: msg.type,
        ...filter,
        page: index('page'),
        before: number('before'),
        sort: string('sort'),
        sortDirection: msg.sortDirection === 'desc' ? 'desc' : 'asc',
        columns: strings('columns'),
        requestId: index('requestId'),
        doctorRevision: index('doctorRevision'),
        have: heldRows(msg.have),
        highlights: highlightSpecs(msg.highlights),
      };
    case 'analysis':
      return {
        type: msg.type,
        ...filter,
        from: number('from'),
        to: number('to'),
        requestId: index('requestId'),
        more: analysisMore(msg.more),
        focus: analysisFocus(msg.focus),
        series: parseSeries(msg.series),
      };
    case 'aggregate':
      return parseAggregateRequest(msg, filter);
    case 'export':
    case 'exportForAI':
    case 'copyFiltered':
      return { type: msg.type, ...filter };
    case 'saveSearch':
      return { type: msg.type, ...filter, name: string('name') };
    case 'deleteSavedSearch': {
      const id = string('id');
      return id === undefined ? undefined : { type: msg.type, id };
    }
    case 'watchSavedSearch': {
      const id = string('id');
      return id === undefined ? undefined : { type: msg.type, id, watch: msg.watch === true };
    }
    case 'autocomplete':
      return { type: msg.type, input: string('input')?.slice(0, 256), serverId: filter.serverId };
    case 'context':
    case 'details':
    case 'copy': {
      const id = index('id');
      if (id === undefined) return;
      return msg.type === 'context'
        ? { type: msg.type, id }
        : { type: msg.type, id, target: msg.target === 'context' ? 'context' : 'main' };
    }
    case 'openSource': {
      const id = index('id'),
        block = index('block'),
        line = index('line');
      if (id === undefined || block === undefined || line === undefined) return;
      return { type: msg.type, id, block, line };
    }
    case 'removeMarker': {
      const id = index('id');
      return id === undefined ? undefined : { type: msg.type, id };
    }
    case 'openLogSite':
    case 'breakOnEvent': {
      const id = index('id');
      return id === undefined ? undefined : { type: msg.type, id };
    }
    case 'doctorFeedback': {
      const code = string('code')?.slice(0, 64);
      return code && typeof msg.helpful === 'boolean' ? { type: msg.type, code, helpful: msg.helpful } : undefined;
    }
    case 'tourEnded':
      return { type: msg.type, finished: msg.finished === true };
    case 'doctorAction': {
      const action = ['open', 'showEvents', 'fix', 'report'].includes(msg.action as string)
        ? (msg.action as DoctorAction)
        : undefined;
      const siteId = string('siteId')?.slice(0, 4096);
      return action && (action === 'report' || siteId)
        ? { type: msg.type, action, ...(siteId ? { siteId } : {}) }
        : undefined;
    }
    case 'breakOnQuery':
      return { type: msg.type, query: filter.query, levels: filter.levels };
    case 'traces': {
      const operation = string('operation')?.slice(0, 512);
      const through = parseMapPart(msg.through);
      return { type: msg.type, ...(operation ? { operation } : {}), ...(through ? { through } : {}) };
    }
    case 'serviceMap':
    case 'flameGraph':
    case 'compareTraces':
    case 'compareCandidates':
      return parseTraceViewRequest(msg);
    case 'metrics':
      return { type: msg.type };
    case 'trace': {
      // Any id the Requests tab lists: a log may spell a request id as it likes, which the host searches for quoted.
      const traceId = string('traceId');
      const by = msg.by === 'requestId' ? ('requestId' as const) : undefined;
      return (by ? isRequestId : isTraceId)(traceId) ? { type: msg.type, traceId, ...(by ? { by } : {}) } : undefined;
    }
    case 'aiCalls':
      return { type: msg.type };
    case 'copySpan': {
      const traceId = string('traceId'),
        spanId = string('spanId');
      const id = /^[A-Za-z0-9_-]{1,128}$/;
      return traceId && id.test(traceId) && (spanId === undefined || id.test(spanId))
        ? { type: msg.type, traceId, ...(spanId ? { spanId, ...(msg.whole === true ? { whole: true } : {}) } : {}) }
        : undefined;
    }
    case 'span':
    case 'aiCall':
    case 'copyAiCall': {
      const traceId = string('traceId'),
        spanId = string('spanId');
      const id = /^[A-Za-z0-9_-]{1,128}$/;
      return traceId && spanId && id.test(traceId) && id.test(spanId) ? { type: msg.type, traceId, spanId } : undefined;
    }
    case 'toggleOtlp':
      return { type: msg.type, enabled: msg.enabled === true };
    case 'exportContext':
      return Array.isArray(msg.ids)
        ? { type: msg.type, ids: msg.ids.filter((id): id is number => Number.isSafeInteger(id) && id >= 0) }
        : undefined;
    case 'shareWithAgent':
      return {
        type: msg.type,
        sourceIds: strings('sourceIds'),
        sessionIds: strings('sessionIds'),
        anchor: index('anchor'),
        chooseRuns: msg.chooseRuns === true,
      };
    case 'connectAgent':
      return msg.agent === 'claude' || msg.agent === 'codex' || msg.agent === 'host'
        ? { type: msg.type, agent: msg.agent }
        : { type: msg.type };
    case 'stopSharing':
    case 'addMarker':
    case 'showStatus':
    case 'showSideBar':
    case 'showAbout':
    case 'installUpdate':
    case 'reloadWindow':
      return { type: msg.type };
    case 'aboutAction':
      return ABOUT_ACTIONS.includes(msg.action as AboutAction)
        ? { type: msg.type, action: msg.action as AboutAction }
        : undefined;
    case 'agentHint':
      return (msg.action === 'show' || msg.action === 'dismiss') && isAgentName(msg.agent)
        ? { type: msg.type, action: msg.action, agent: msg.agent }
        : undefined;
    case 'emptyAction':
      return EMPTY_ACTIONS.includes(msg.action as EmptyAction)
        ? { type: msg.type, action: msg.action as EmptyAction }
        : undefined;
    case 'panelSize':
      return typeof msg.width === 'number' && Number.isFinite(msg.width) && msg.width > 0
        ? { type: msg.type, width: msg.width }
        : undefined;
    case 'askCopilot':
      return { type: msg.type, anchor: index('anchor') };
    case 'agentCall': {
      const id = index('id');
      const action =
        msg.action === 'logs' || msg.action === 'transcript' || msg.action === 'terminal' ? msg.action : undefined;
      return id === undefined || !action ? undefined : { type: msg.type, id, action };
    }
    case 'shareEvent':
    case 'recordRequestDetails': {
      const id = index('id');
      return id === undefined ? undefined : { type: msg.type, id };
    }
    case 'toggleTerminalCapture':
      return { type: msg.type, enabled: msg.enabled === true };
    case 'showGuide':
      return { type: msg.type, section: msg.section === 'whatsNew' ? 'whatsNew' : 'guide' };
    case 'run':
      return { type: msg.type, serverId: filter.serverId };
    case 'stop':
      return { type: msg.type, serverId: filter.serverId, sessionId: filter.sessionId };
    case 'removeSource':
      return filter.serverId ? { type: msg.type, serverId: filter.serverId } : undefined;
    case 'removeRun':
      return filter.sessionId ? { type: msg.type, sessionId: filter.sessionId } : undefined;
    case 'removeFinishedRuns':
      return filter.serverId ? { type: msg.type, serverId: filter.serverId } : undefined;
    case 'reloadAgentSessions':
      return {
        type: msg.type,
        ...(filter.serverId ? { serverId: filter.serverId } : {}),
        ...(filter.sessionId ? { sessionId: filter.sessionId } : {}),
      };
    case 'connectionForm':
      return Number.isSafeInteger(msg.session) &&
        msg.request &&
        typeof msg.request === 'object' &&
        !Array.isArray(msg.request) &&
        typeof (msg.request as { type?: unknown }).type === 'string'
        ? { type: msg.type, session: msg.session as number, request: msg.request as Record<string, unknown> }
        : undefined;
    case 'removeConnection':
    case 'editConnection': {
      const connectionId = string('connectionId')?.slice(0, 128);
      return connectionId ? { type: msg.type, connectionId } : undefined;
    }
    case 'connectionAgents': {
      const connectionId = string('connectionId')?.slice(0, 128);
      return connectionId ? { type: msg.type, connectionId, enabled: msg.enabled === true } : undefined;
    }
    case 'metricQuery':
    case 'metricNames':
    case 'metricWatch': {
      const connectionId = string('connectionId')?.slice(0, 128);
      const query = (string(msg.type === 'metricNames' ? 'search' : 'query') ?? '').slice(0, 2048);
      if (!connectionId) return;
      if (msg.type === 'metricNames') return { type: msg.type, connectionId, search: query.slice(0, 256) };
      if (!query.trim()) return;
      if (msg.type === 'metricWatch') return { type: msg.type, connectionId, query, enabled: msg.enabled === true };
      const range = string('range');
      return { type: msg.type, connectionId, query, range: range && RANGE_CHOICES.includes(range) ? range : '1h' };
    }
    case 'connectionFetch':
    case 'connectionPreview':
    case 'connectionTail':
    case 'connectionSql':
    case 'connectionLink': {
      const connectionId = string('connectionId')?.slice(0, 128);
      if (!connectionId) return;
      if (msg.type === 'connectionSql' || msg.type === 'connectionLink') return { type: msg.type, connectionId };
      const query = (string('query') ?? '').slice(0, 1024);
      const typed = string('native')?.slice(0, 2048);
      const native = typed?.trim() && msg.type !== 'connectionPreview' ? { native: typed } : {};
      if (msg.type === 'connectionTail')
        return { type: msg.type, connectionId, query, enabled: msg.enabled === true, ...native };
      const range = string('range');
      const valid = range && RANGE_CHOICES.includes(range) ? range : '1h';
      const fromMs = number('fromMs');
      const toMs = number('toMs');
      if (msg.type === 'connectionFetch' && fromMs !== undefined && toMs !== undefined && fromMs < toMs)
        return { type: msg.type, connectionId, query, range: valid, fromMs, toMs, ...native };
      return { type: msg.type, connectionId, query, range: valid, ...native };
    }
    case 'connectionActivity':
    case 'connectionLogs':
    case 'connectionRead':
    case 'connectionSignIn':
    case 'addFoundConnection':
      return parseConnectionTabRequest(msg);
    case 'connectionServices': {
      const connectionId = string('connectionId')?.slice(0, 128);
      const range = string('range');
      return connectionId
        ? { type: msg.type, connectionId, range: range && RANGE_CHOICES.includes(range) ? range : '1h' }
        : undefined;
    }
    case 'compare': {
      const baselineServerId = string('baselineServerId')?.slice(0, 4096);
      const localServerId = string('localServerId')?.slice(0, 4096);
      const baselineSessionId = string('baselineSessionId')?.slice(0, 128);
      if (!baselineServerId || !localServerId) return;
      return {
        type: msg.type,
        baselineServerId,
        localServerId,
        ...(baselineSessionId ? { baselineSessionId } : {}),
      };
    }
    case 'config': {
      // Only a Logline setting can be opened by name.
      const setting = string('setting');
      return setting && /^logline\.[A-Za-z][\w.]{0,63}$/.test(setting)
        ? { type: msg.type, setting }
        : { type: msg.type };
    }
    case 'panelError':
    case 'viewOpened':
    case 'panelAction':
    case 'onboardingSeen':
      return parseUsageRequest(msg);
    case 'investigate':
    case 'askAgent':
    case 'sendEvents':
    case 'copyEvents':
    case 'fixAction':
    case 'agentSessions':
      return parseAgentRequest(msg);
    case 'parserPreview':
    case 'saveParser':
    case 'parserForSite':
      return parseParserRequest(msg);
    case 'addConnection': {
      const { category } = msg as { category?: ConnectionCategory };
      return ['logs', 'ci', 'database'].includes(category!)
        ? { type: 'addConnection', category }
        : { type: 'addConnection' };
    }
    case 'import':
    case 'showAgentSessions':
    case 'clear':
    case 'manageServers':
    case 'openBrowser':
    case 'followFile':
    case 'followSystemLog':
    case 'followDocker':
    case 'followKubernetes':
    case 'suggestFeature':
    case 'voteOnNext':
      return { type: msg.type };
    case 'feedbackPreview':
      return { type: msg.type, text: string('text')?.slice(0, FEEDBACK_TEXT_LIMIT * 2) ?? '' };
    case 'feedbackSend': {
      const github = msg.github === true;
      if (msg.mode === 'suggest') {
        const area = string('area')?.slice(0, 60);
        const text = string('text')?.slice(0, FEEDBACK_TEXT_LIMIT * 2);
        return area !== undefined && text ? { type: msg.type, mode: 'suggest', area, text, github } : undefined;
      }
      if (msg.mode === 'vote') {
        const picks = (Array.isArray(msg.picks) ? msg.picks : [])
          .filter((pick): pick is string => typeof pick === 'string')
          .slice(0, 10)
          .map((pick) => pick.slice(0, 200));
        return picks.length ? { type: msg.type, mode: 'vote', picks, github } : undefined;
      }
      return undefined;
    }
  }
  return undefined;
}
