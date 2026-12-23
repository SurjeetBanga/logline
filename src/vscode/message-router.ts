import * as vscode from 'vscode';
import type { AgentName } from '../core/agents/agent-session';
import type { ProcessRunner } from '../capture/process-runner';
import { extractExceptions } from '../core/errors/exceptions';
import { formatDetails } from '../core/format-details';
import type { LogStore } from '../core/log-store';
import type { Markers } from '../core/markers';
import { resolveRunTarget } from '../core/server-config';
import type { Settings } from '../core/settings';
import {
  parseViewRequest,
  type DetailLinks,
  type DoctorAction,
  type HostMessage,
  type Snapshot,
  type ViewRequest,
} from '../protocol/messages';
import type { LogEvent } from '../core/types';
import type { TIMED_REQUESTS } from '../core/usage-events';
import type { GenAiCallDetail, GenAiSummary } from '../core/otel/gen-ai';
import type { MetricSeriesView } from '../core/otel/metrics';
import type { SpanDetail, TraceView } from '../core/otel/traces';
import type { RequestList } from '../core/request-list';
import type { SavedSearches } from '../storage/saved-searches';
import type { LogTransfer } from './log-transfer';
import { runAboutAction } from './onboarding/about';
import { manageServers } from './servers';
import { openSource } from './editor/source-navigation';
import type { AgentLogAccess } from './agent/agent-access';
import type { AgentRequest, AgentSessionsMessage, PanelInvestigateFrom } from '../protocol/agent-messages';
import type { ConnectionManager } from './connections/connections';
import type { ConnectionOverview } from './connections/connection-overview';
import type { EmptyAction } from '../protocol/empty-actions';
import type { AboutInfo, CompareRequest, CompareView, Filter } from '../protocol/messages';
import type { Usage } from './usage';
import type { MapPart } from '../core/otel/service-map';
import { answerTraceView, type TraceViews } from './trace-view-requests';
import type { ParserRules } from './parser-rules';
import type { PanelAction } from '../core/usage-events';
import { type FeedbackRequest, type FeedbackResult, scrubFeedback } from '../core/feedback';

/** The panel's requests that open a view, as usage counts name the view. */
/** Panel messages that are something a person did, by the name usage counts give them. */
const PANEL_REQUESTS: Partial<Record<ViewRequest['type'], PanelAction>> = {
  details: 'inspect_event',
  copy: 'copy_event',
  context: 'show_context',
  openLogSite: 'open_log_site',
  recordRequestDetails: 'request_details',
  saveParser: 'save_parser',
  openSource: 'open_source',
  export: 'export',
  copyFiltered: 'copy_filtered',
  copyEvents: 'copy_rows',
  exportContext: 'export_context',
  import: 'import',
  saveSearch: 'save_search',
  deleteSavedSearch: 'delete_saved_search',
  watchSavedSearch: 'watch_search',
  clear: 'clear',
  removeSource: 'remove_source',
  removeRun: 'remove_run',
  removeFinishedRuns: 'remove_finished_runs',
  reloadAgentSessions: 'reload_agent_sessions',
  stop: 'stop',
  run: 'run',
  metricQuery: 'metric_query',
  metricWatch: 'metric_watch',
  copyAiCall: 'copy_ai_call',
  copySpan: 'copy_span',
  toggleOtlp: 'toggle_otlp',
  // Through 1.24.0 these counted as `view_opened` with `connection`, which now means the Connection tab was shown.
  connectionPreview: 'connection_preview',
  connectionFetch: 'connection_fetch',
  connectionRead: 'connection_read',
  connectionSignIn: 'connection_sign_in',
  addFoundConnection: 'connection_found',
};

// The panel says which tab it shows, and how; these open a trace or an AI call beside its list.
const VIEW_REQUESTS: Partial<Record<ViewRequest['type'], string>> = { trace: 'trace', aiCall: 'aiCall' };

/** Requests whose answers read many events, timed for usage counts. */
const TIMED: Partial<Record<ViewRequest['type'], (typeof TIMED_REQUESTS)[number]>> = {
  analysis: 'analysis',
  traces: 'traces',
  trace: 'trace',
  aiCalls: 'ai_calls',
  details: 'details',
  context: 'context',
};
/** An agent call's action, as the panel action it counts as. */
const AGENT_CALL_ACTIONS = { logs: 'agent_logs', transcript: 'agent_transcript', terminal: 'agent_terminal' } as const;
/** A fix's buttons, apart from Send back, which counts as handing the error to the agent again. */
const FIX_BUTTON_ACTIONS = { show: 'fix_show', changes: 'fix_review', dismiss: 'fix_dismiss' } as const;

interface MessageServices {
  usage?: Pick<Usage, 'view' | 'record' | 'findingHelpful' | 'panelAction' | 'panelSize' | 'timed'>;
  /** Send what the feedback form submitted. */
  feedback?(request: FeedbackRequest): Promise<FeedbackResult>;
  store: LogStore;
  config: Settings;
  runner: ProcessRunner;
  transfer: LogTransfer;
  searches: SavedSearches;
  snapshot(request: Extract<ViewRequest, { type: 'snapshot' }>): Snapshot;
  clear(): void;
  markers?: Pick<Markers, 'add' | 'remove'>;
  stop(serverId?: string, sessionId?: string): void;
  removeSource(serverId: string): Promise<number>;
  removeRun(sessionId: string): number;
  removeFinishedRuns(serverId: string): number;
  /** Read agent sessions again from their start: one run's, one agent's, or every one's. */
  reloadAgentSessions?(serverId?: string, sessionId?: string): number;
  welcomed?(): void;
  /** The panel's Update button was pressed. */
  installUpdate?(): Promise<void>;
  showGuide(section: 'guide' | 'whatsNew'): void;
  agentAccess: AgentLogAccess;
  shareWithAgent(sourceIds?: string[], anchor?: number, sessionIds?: string[], chooseRuns?: boolean): Promise<void>;
  stopSharing(): void;
  askCopilot(anchor?: number): Promise<boolean>;
  investigate?(id: number, query?: string, from?: PanelInvestigateFrom): Promise<void>;
  /** Start an Ask agent workflow, send or copy picked rows, act on a fix, or list the agent sessions. */
  agentRequest?(msg: Exclude<AgentRequest, { type: 'investigate' }>): Promise<AgentSessionsMessage | undefined>;
  agentCall?(id: number, action: 'logs' | 'transcript' | 'terminal'): Promise<void>;
  /** Keep the headers and bodies of later browser requests to the origin of this address. */
  recordRequestDetails?(url: string): Promise<void>;
  toggleTerminalCapture(enabled: boolean): Promise<void>;
  detailLinks(event: LogEvent): DetailLinks;
  /** The Parse lines like this… form: previews, saving, and a statement's example line. */
  parserRules?: Pick<ParserRules, 'formatOf' | 'preview' | 'save' | 'forSite'>;
  openLogSite(id: number): Promise<void>;
  traceView(traceId: string, by?: 'requestId'): TraceView;
  requestList(operation?: string, through?: MapPart & Filter): RequestList;
  /** The service map, flame graphs, and trace comparisons. */
  traceViews: TraceViews;
  metricList(): MetricSeriesView[];
  aiCallList(): GenAiSummary;
  aiCallDetail(traceId: string, spanId: string): GenAiCallDetail | undefined;
  copyAiCall(traceId: string, spanId: string): Promise<void>;
  spanDetail(traceId: string, spanId: string): SpanDetail | undefined;
  copySpan(traceId: string, spanId?: string, whole?: boolean): Promise<void>;
  toggleOtlp(enabled: boolean): Promise<void>;
  breakOnEvent(id: number): Promise<void>;
  breakOnQuery(query: string, levels: string[]): Promise<void>;
  doctorAction(action: DoctorAction, siteId?: string): Promise<void>;
  connectAgent(agent?: 'claude' | 'codex' | 'host'): Promise<void>;
  showStatus(): Promise<void>;
  /** The details About Logline last showed, which its Copy button copies. */
  about?(): AboutInfo | undefined;
  /** A way in chosen from the empty Logs panel. */
  emptyAction?(action: EmptyAction): Promise<void>;
  /** The rail's offer of an agent's sessions: show them, or stop offering them in this workspace. */
  agentHint?(action: 'show' | 'dismiss', agent: AgentName): Promise<void>;
  /** Add logs › Agent sessions: turn them on after asking, and restore removed agents. */
  showAgentSessions?(): Promise<void>;
  connections?: Pick<
    ConnectionManager,
    | 'fetch'
    | 'tail'
    | 'runSql'
    | 'preview'
    | 'add'
    | 'openLink'
    | 'metricQuery'
    | 'metricNames'
    | 'services'
    | 'watchMetric'
    | 'allowAgents'
    | 'revokeAgents'
    | 'remove'
    | 'edit'
    | 'formRequest'
    | 'read'
    | 'signIn'
  >;
  connectionOverview?: Pick<ConnectionOverview, 'activity' | 'logs'>;
  compare?(request: CompareRequest): CompareView;
}
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function handleMessage(
  services: MessageServices,
  send: (message: HostMessage) => void,
  value: unknown,
): Promise<void> {
  const msg = parseViewRequest(value);
  if (!msg) return;
  const timed = services.usage && TIMED[msg.type];
  if (!timed) return route(services, send, msg);
  const started = performance.now();
  try {
    await route(services, send, msg);
  } finally {
    services.usage?.timed(timed, performance.now() - started, services.store.total);
  }
}

async function route(services: MessageServices, send: (message: HostMessage) => void, msg: ViewRequest): Promise<void> {
  const view = VIEW_REQUESTS[msg.type];
  if (view) services.usage?.view(view);
  const action = PANEL_REQUESTS[msg.type];
  if (action) services.usage?.panelAction(action);
  if (msg.type === 'exportForAI') services.usage?.record('exported_for_ai');
  const { store, config, transfer, searches } = services;
  switch (msg.type) {
    case 'snapshot':
      try {
        send({ ...services.snapshot(msg), requestId: msg.requestId });
      } catch (error) {
        send({
          type: 'snapshotError',
          requestId: msg.requestId,
          message: errorText(error),
        });
      }
      return;
    case 'context':
      send({ type: 'context', id: msg.id, ...store.context(msg.id) });
      return;
    case 'openSource':
      await openSource(store, msg);
      return;
    case 'openLogSite':
      await services.openLogSite(msg.id);
      return;
    case 'trace':
      try {
        const by = msg.by ? { by: msg.by } : {};
        send({ type: 'trace', trace: services.traceView(msg.traceId, msg.by), ...by });
      } catch (error) {
        const traceId = msg.by ? msg.traceId : msg.traceId.toLowerCase();
        send({ type: 'viewError', view: 'trace', traceId, message: errorText(error) });
      }
      return;
    case 'traces':
      try {
        const operation = msg.operation ? { operation: msg.operation } : {};
        const through = msg.through ? { through: { from: msg.through.from, to: msg.through.to } } : {};
        send({ type: 'traces', ...services.requestList(msg.operation, msg.through), ...operation, ...through });
      } catch (error) {
        send({ type: 'viewError', view: 'traces', message: errorText(error) });
      }
      return;
    case 'serviceMap':
    case 'flameGraph':
    case 'compareTraces':
    case 'compareCandidates':
      send(answerTraceView(services.traceViews, msg));
      return;
    case 'metrics':
      send({ type: 'metrics', metrics: services.metricList() });
      return;
    case 'aiCalls':
      send({ type: 'aiCalls', aiCalls: services.aiCallList() });
      return;
    case 'aiCall':
      send({
        type: 'aiCall',
        traceId: msg.traceId,
        spanId: msg.spanId,
        detail: services.aiCallDetail(msg.traceId, msg.spanId),
      });
      return;
    case 'copyAiCall':
      await services.copyAiCall(msg.traceId, msg.spanId);
      return;
    case 'span': {
      const ids = { traceId: msg.traceId.toLowerCase(), spanId: msg.spanId.toLowerCase() };
      try {
        send({ type: 'span', ...ids, detail: services.spanDetail(ids.traceId, ids.spanId) });
      } catch (error) {
        send({ type: 'viewError', view: 'span', ...ids, message: errorText(error) });
      }
      return;
    }
    case 'copySpan':
      await services.copySpan(msg.traceId, msg.spanId, msg.whole);
      return;
    case 'toggleOtlp':
      await services.toggleOtlp(msg.enabled);
      return;
    case 'breakOnEvent':
      await services.breakOnEvent(msg.id);
      return;
    case 'doctorAction':
      await services.doctorAction(msg.action, msg.siteId);
      return;
    case 'doctorFeedback':
      services.usage?.findingHelpful(msg.code, msg.helpful);
      return;
    case 'tourEnded':
      services.usage?.record('tour', { step: msg.finished ? 'finished' : 'skipped' });
      return;
    case 'breakOnQuery':
      await services.breakOnQuery(msg.query ?? '', msg.levels ?? []);
      return;
    case 'saveSearch': {
      const saved = searches.saveSearch(msg.name, msg.query ?? '', msg.levels, msg.serverId);
      send({ type: 'searches', searches: { saved: searches.savedSearches() }, saved });
      return;
    }
    case 'deleteSavedSearch':
      searches.deleteSavedSearch(msg.id);
      send({ type: 'searches', searches: { saved: searches.savedSearches() } });
      return;
    case 'watchSavedSearch':
      searches.setWatch(msg.id, msg.watch);
      send({ type: 'searches', searches: { saved: searches.savedSearches() } });
      return;
    case 'autocomplete':
      send({
        type: 'autocomplete',
        input: msg.input ?? '',
        serverId: msg.serverId,
        ...store.fieldSuggestions(msg.input, msg.serverId),
      });
      return;
    case 'analysis':
      try {
        send({ type: 'analysis', analysis: store.analysis(msg), requestId: msg.requestId });
      } catch (error) {
        send({ type: 'viewError', view: 'analysis', requestId: msg.requestId, message: errorText(error) });
      }
      return;
    case 'aggregate':
      try {
        send({ type: 'aggregate', requestId: msg.requestId, result: store.aggregate(msg) });
      } catch (error) {
        send({ type: 'aggregate', requestId: msg.requestId, error: errorText(error) });
      }
      return;
    case 'export':
      await transfer.exportLogs(msg);
      return;
    case 'exportForAI':
      await transfer.exportForAI(msg);
      return;
    case 'copyFiltered':
      await transfer.copyFiltered(msg);
      return;
    case 'exportContext':
      await transfer.exportContext(msg.ids);
      return;
    case 'shareWithAgent':
      await services.shareWithAgent(msg.sourceIds, msg.anchor, msg.sessionIds, msg.chooseRuns);
      return;
    case 'stopSharing':
      services.stopSharing();
      return;
    case 'connectAgent':
      await services.connectAgent(msg.agent);
      return;
    case 'reloadWindow':
      await vscode.commands.executeCommand('workbench.action.reloadWindow');
      return;
    case 'addMarker':
      services.markers?.add('Marker');
      return;
    case 'removeMarker':
      services.markers?.remove(msg.id);
      return;
    case 'showStatus':
      await services.showStatus();
      return;
    case 'showSideBar':
      services.usage?.panelAction('tour_side_bar');
      await vscode.commands.executeCommand('logline.run.focus');
      return;
    case 'showAbout':
      await vscode.commands.executeCommand('logline.about');
      return;
    case 'aboutAction':
      await runAboutAction(msg.action, services.about?.());
      return;
    case 'agentHint':
      if (msg.action === 'show') services.usage?.record('entry', { from: 'agent_hint' });
      await services.agentHint?.(msg.action, msg.agent);
      return;
    case 'showAgentSessions':
      services.usage?.record('entry', { from: 'add_menu' });
      await services.showAgentSessions?.();
      return;
    case 'emptyAction':
      services.usage?.record('entry', { from: 'empty_state' });
      await services.emptyAction?.(msg.action);
      return;
    case 'askCopilot':
      await services.askCopilot(msg.anchor);
      return;
    case 'investigate':
      await services.investigate?.(msg.id, msg.query, msg.from);
      return;
    case 'askAgent':
    case 'sendEvents':
    case 'copyEvents':
    case 'fixAction':
    case 'agentSessions': {
      if (msg.type === 'fixAction' && msg.action !== 'again')
        services.usage?.panelAction(FIX_BUTTON_ACTIONS[msg.action]);
      // Review, on a fix, shows the changes in Source Control, as the Overview's does.
      if (msg.type === 'fixAction' && msg.action === 'changes')
        return void (await vscode.commands.executeCommand('workbench.view.scm'));
      const reply = await services.agentRequest?.(msg);
      if (reply) send(reply);
      return;
    }
    case 'agentCall':
      services.usage?.panelAction(AGENT_CALL_ACTIONS[msg.action]);
      await services.agentCall?.(msg.id, msg.action);
      return;
    case 'recordRequestDetails': {
      const url = store.find(msg.id)?.fields?.url;
      if (typeof url === 'string') await services.recordRequestDetails?.(url);
      else void vscode.window.showWarningMessage('This request is no longer available.');
      return;
    }
    case 'shareEvent': {
      const event = store.find(msg.id);
      if (event?.serverId) await services.shareWithAgent([event.serverId], msg.id);
      else void vscode.window.showWarningMessage('This event is no longer available to share.');
      return;
    }
    case 'toggleTerminalCapture':
      await services.toggleTerminalCapture(msg.enabled);
      return;
    case 'showGuide':
      services.showGuide(msg.section ?? 'guide');
      return;
    case 'import':
      await transfer.importLogs();
      return;
    case 'panelError': {
      const { type: _, ...failure } = msg;
      services.usage?.record('error', { area: 'panel', code: 'script_failed', ...failure });
      return;
    }
    case 'viewOpened':
      services.usage?.view(msg.view, msg.from);
      return;
    case 'panelAction':
      services.usage?.panelAction(msg.action);
      return;
    case 'details':
    case 'copy': {
      const event = store.find(msg.id);
      let text = event?.raw ?? 'This event has been discarded from the retained history.';
      if (event?.isJson && event.raw !== undefined) text = formatDetails(event.raw, config.get('indentation', 2));
      if (event?.truncated)
        text += `\n[Truncated: line exceeded ${config.get('maxLineLength', 65536).toLocaleString()} characters]`;
      if (msg.type === 'copy' && event) await vscode.env.clipboard.writeText(text);
      const format = msg.type === 'details' && event ? services.parserRules?.formatOf(event) : undefined;
      if (msg.type === 'details')
        send({
          type: 'details',
          id: msg.id,
          text,
          target: msg.target ?? 'main',
          exceptions: event ? extractExceptions(event) : [],
          ...(event ? services.detailLinks(event) : { missing: true }),
          ...(format ? { format } : {}),
        });
      return;
    }
    case 'parserPreview': {
      const preview = services.parserRules?.preview(msg.rule, msg.sample, msg.serverId);
      if (preview) send({ type: 'parserPreview', pattern: msg.rule.pattern, ...preview });
      return;
    }
    case 'saveParser': {
      const result = await services.parserRules?.save(msg.rule);
      if (result) send({ type: 'parserSaved', ...result });
      return;
    }
    case 'parserForSite': {
      const found = services.parserRules?.forSite(msg.siteId);
      if (found) send({ type: 'parserForm', ...found });
      else void vscode.window.showInformationMessage('This statement has no plain-text line in the Logs panel yet.');
      return;
    }
    case 'clear':
      services.clear();
      return;
    case 'onboardingSeen':
      if (msg.choice) services.usage?.record('welcome', { choice: msg.choice });
      if (msg.offer) services.usage?.record('tour_offer', { choice: msg.offer });
      services.welcomed?.();
      return;
    case 'panelSize':
      services.usage?.panelSize(msg.width);
      return;
    case 'installUpdate':
      await services.installUpdate?.();
      return;
    case 'removeSource':
      // Asks first when the source is running.
      await services.removeSource(msg.serverId);
      return;
    case 'removeRun':
      services.removeRun(msg.sessionId);
      return;
    case 'removeFinishedRuns':
      services.removeFinishedRuns(msg.serverId);
      return;
    case 'reloadAgentSessions':
      services.reloadAgentSessions?.(msg.serverId, msg.sessionId);
      return;
    case 'editConnection':
      await services.connections?.edit(msg.connectionId);
      return;
    case 'connectionForm':
      await services.connections?.formRequest(msg.session, msg.request, (update) =>
        send({ type: 'connectionForm', session: msg.session, update }),
      );
      return;
    case 'removeConnection':
      // Asks first: it changes settings, and can forget the password.
      await services.connections?.remove(msg.connectionId);
      return;
    case 'stop':
      services.stop(msg.serverId, msg.sessionId);
      return;
    case 'config':
      await vscode.commands.executeCommand('workbench.action.openSettings', msg.setting ?? '@ext:surjeetbanga.logline');
      return;
    case 'manageServers':
      await manageServers();
      return;
    case 'openBrowser':
      await vscode.commands.executeCommand('logline.openBrowser');
      return;
    case 'followFile':
      await vscode.commands.executeCommand('logline.followFile');
      return;
    case 'followSystemLog':
      await vscode.commands.executeCommand('logline.followSystemLog');
      return;
    case 'followDocker':
    case 'followKubernetes':
      await vscode.commands.executeCommand(`logline.${msg.type}`);
      return;
    case 'feedbackPreview':
      send({ type: 'feedbackPreview', text: msg.text, sent: scrubFeedback(msg.text) });
      return;
    case 'feedbackSend': {
      const { type: _type, ...request } = msg;
      const result = await services.feedback?.(request);
      if (result) send({ type: 'feedbackResult', ...result });
      return;
    }
    case 'suggestFeature':
    case 'voteOnNext':
      // The commands, so the menu and the Command Palette count and behave the same.
      await vscode.commands.executeCommand(`logline.${msg.type}`);
      return;
    case 'addConnection':
      await services.connections?.add(msg.category);
      return;
    case 'compare':
      try {
        if (services.compare) send({ type: 'compare', view: services.compare(msg) });
      } catch (error) {
        send({ type: 'compare', error: error instanceof Error ? error.message : String(error) });
      }
      return;
    case 'connectionFetch':
      await services.connections?.fetch(
        msg.connectionId,
        msg.query,
        msg.range,
        msg.fromMs !== undefined && msg.toMs !== undefined ? { fromMs: msg.fromMs, toMs: msg.toMs } : undefined,
        msg.native,
      );
      return;
    case 'connectionActivity': {
      const activity = await services.connectionOverview?.activity();
      if (activity) send(activity);
      return;
    }
    case 'connectionLogs': {
      const logs = services.connectionOverview?.logs(msg.connectionId, msg.atMs);
      if (logs) send(logs);
      return;
    }
    case 'connectionRead':
      await services.connections?.read(msg.connectionId);
      return;
    case 'connectionSignIn':
      await services.connections?.signIn(msg.connectionId);
      return;
    case 'addFoundConnection':
      await services.connections?.add(undefined, msg.store);
      return;
    case 'connectionServices':
      send({
        type: 'connectionServices',
        connectionId: msg.connectionId,
        range: msg.range,
        ...((await services.connections?.services(msg.connectionId, msg.range)) ?? { services: [] }),
      });
      return;
    case 'metricQuery': {
      const answer = (await services.connections?.metricQuery(msg.connectionId, msg.query, msg.range)) ?? {
        error: 'Connections are not available.',
      };
      send({ type: 'metricQuery', connectionId: msg.connectionId, query: msg.query, range: msg.range, ...answer });
      return;
    }
    case 'metricNames':
      send({
        type: 'metricNames',
        connectionId: msg.connectionId,
        search: msg.search,
        names: (await services.connections?.metricNames(msg.connectionId, msg.search)) ?? [],
      });
      return;
    case 'metricWatch':
      await services.connections?.watchMetric(msg.connectionId, msg.query, msg.enabled);
      return;
    case 'connectionAgents':
      if (msg.enabled) await services.connections?.allowAgents(msg.connectionId);
      else await services.connections?.revokeAgents(msg.connectionId);
      return;
    case 'connectionTail':
      await services.connections?.tail(msg.connectionId, msg.query, msg.enabled, msg.native);
      return;
    case 'connectionSql':
      await services.connections?.runSql(msg.connectionId);
      return;
    case 'connectionLink':
      await services.connections?.openLink(msg.connectionId);
      return;
    case 'connectionPreview': {
      const preview = (await services.connections?.preview(msg.connectionId, msg.query, msg.range)) ?? { local: [] };
      send({
        type: 'connectionPreview',
        connectionId: msg.connectionId,
        query: msg.query,
        range: msg.range,
        ...preview,
      });
      return;
    }
    case 'run': {
      if (!vscode.workspace.isTrusted) {
        void vscode.window.showWarningMessage('Trust this workspace before running a server command.');
        return;
      }
      const target = resolveRunTarget(
        config.get('servers', []),
        msg.serverId ?? '',
        vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
      );
      if (target) services.runner.run(target.command, target.cwd, target.server, undefined, target.env);
      else await vscode.commands.executeCommand('logline.runCommand');
    }
  }
}
