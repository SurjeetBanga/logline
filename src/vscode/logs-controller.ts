import { dirname, join } from 'node:path';
import * as vscode from 'vscode';
import { DebugCapture } from '../capture/debug-capture';
import { OtlpReceiver } from '../capture/otlp-receiver';
import type { GenAiCall, GenAiCallDetail, GenAiContentOptions, GenAiSummary } from '../core/otel/gen-ai';
import { localUrls } from '../core/browser-events';
import { SHELL_INTEGRATION_DOCS } from '../core/shell-integration';
import { MetricStore, type MetricSeriesView } from '../core/otel/metrics';
import type { TelemetryFinding } from '../core/telemetry-findings';
import { SpanStore, type SpanDetail, type TraceView } from '../core/otel/traces';
import type { RequestList } from '../core/request-list';
import { OtelIntegration } from './otel-integration';
import { TelemetryViews } from './telemetry-views';
import { BrowserCapture } from '../capture/browser-capture';
import { AgentSessionCapture } from '../capture/agent-sessions';
import type { AgentName } from '../core/agents/agent-session';
import { recordRequestDetails, type BrowserLauncher } from './browser';
import { FileFollower } from '../capture/file-follower';
import { PipeCapture } from '../capture/pipe-capture';
import { TestRuns } from '../capture/test-runs';
import { RemoteSource } from '../capture/remote-source';
import { RemoteMetrics } from '../capture/remote-metrics';
import { ConnectionManager } from './connections/connections';
import { ConnectionOverview } from './connections/connection-overview';
import { ProductionCompare } from './agent/production-compare';
import { Ingestion } from '../capture/ingestion';
import { ProcessRunner } from '../capture/process-runner';
import { RuntimeState } from '../capture/runtime-state';
import { SessionRegistry } from '../capture/session-registry';
import { LogStore } from '../core/log-store';
import { EMPTY_COMMANDS } from '../protocol/empty-actions';
import type { AboutInfo, HostMessage, ViewRequest } from '../protocol/messages';
import { LogPersistence } from '../storage/log-persistence';
import { SavedSearches } from '../storage/saved-searches';
import { Configuration } from './configuration';
import { LogTransfer } from './log-transfer';
import { agentAskView, agentRequest } from './agent/agent-ask';
import { handleMessage } from './message-router';
import { buildSnapshot } from './snapshot';
import { CaptureControl } from './capture-control';
import type { LogsSurfaces, SurfaceId } from './logs-surfaces';
import { PanelRequests } from './panel-requests';
import { TaskLifecycle } from './tasks/lifecycle';
import { ViewNotifications } from './onboarding/view-notifications';
import { TerminalCapture } from './terminal-capture';
import { attachUsage, captureKind, usageSummary, type UsageSummarySource } from './usage-wiring';
import type { GuideProgress } from './onboarding/guide-content';
import { OnboardingProgress } from './onboarding/onboarding-progress';
import { AgentLogAccess } from './agent/agent-access';
import { AgentSessionActions } from './agent/agent-session-actions';
import { AgentSharing, openChat } from './agent/agent-sharing';
import { ChangedLines, ChangeScope } from '../core/code/changed-lines';
import { LogSiteIndex, LogSiteTracker } from '../core/code/log-sites';
import type { LogEvent, SessionSummary } from '../core/types';
import type { AgentHintView, DetailLinks, DoctorAction, RowEvent } from '../protocol/messages';
import type { LogBreakpoints } from './editor/log-breakpoints';
import { doctorMode, type LogDoctor } from './editor/log-doctor';
import type { RuntimeErrors } from './editor/runtime-errors';
import type { InvestigateFrom, Investigator } from './agent/investigate';
import { SensitiveScanner, type SourceSensitive } from '../core/log-findings';
import type { GitChanges } from './editor/git-changes';
import type { LogLens } from './editor/log-lens';
import { LogSiteLinks } from './editor/log-site-links';
import type { AgentBridge } from './agent/agent-bridge';
import type { AgentCheck } from './agent/agent-check';
import type { DetectedAgent } from './agent/agent-onboarding';
import { parseQuery } from '../core/query/query';
import { stageIndex } from '../core/query/stage';
import { queryFeatures } from '../core/usage-events';
import type { Usage } from './usage';
import type { FeedbackOpen } from '../core/feedback';
import type { UpdateCheck } from './onboarding/update-check';
import type { PanelMarkers } from './markers';
import { sendFeedback } from './onboarding/feedback';
import type { Alerts } from './alerts';
import { applyParsers } from './text-parsers';
import { ParserRules } from './parser-rules';
import { SessionShare } from './session-share';

export { SHARE_ON_START_KEY } from './agent/agent-sharing';
export { agentCallQuery } from './agent/agent-session-actions';

/** Composition root for services used by commands, tasks and the Logs view. */
export class LogsController {
  readonly config = new Configuration();
  readonly notifications = new ViewNotifications(this.config);
  readonly state = new RuntimeState(() => {
    this.notifications.notify();
    this.lens?.schedule();
    this.doctor?.schedule();
    this.runtimeErrors?.schedule();
    this.investigator?.schedule();
    this.scheduleTestRuns();
  });
  readonly store = new LogStore(this.config.get('maxEvents', 50000), this.config.get('maxMemoryMb', 100) * 1024 * 1024);
  readonly registry = new SessionRegistry();
  readonly persistence = new LogPersistence(
    this.config,
    () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
    (message) => {
      void vscode.window.showWarningMessage(message);
    },
  );
  readonly ingestion = new Ingestion(this.store, (raw) => this.persistence.persist(raw));
  readonly runner = new ProcessRunner(this.config, this.registry, this.ingestion, this.state);
  readonly tasks = new TaskLifecycle(this.registry, this.ingestion, this.state, () => this.runner.sessions.size > 0);
  readonly terminalCapture = new TerminalCapture(this.config, this.ingestion, this.registry, this.state);
  /** Reads finished test runs for the tests they failed, which then mark their lines. */
  readonly testRuns = new TestRuns(this.registry, this.store, this.ingestion);
  private testRunTimer?: ReturnType<typeof setTimeout>;
  private testRunGeneration = 0;
  readonly files = new FileFollower(this.config, this.registry, this.ingestion, this.state);
  /** What the `logline` command sends from any terminal. */
  readonly pipes = new PipeCapture(this.config, this.registry, this.ingestion, this.state);
  /** The browser Logline opened, whose console and requests are captured. */
  readonly browser = new BrowserCapture(this.config, this.registry, this.ingestion, this.state);
  readonly agentSessions = new AgentSessionCapture(this.config, this.registry, this.ingestion, this.state);
  /** Opens that browser; set where the extension's storage folder is known. */
  browserLauncher?: BrowserLauncher;
  /** Hears each run as it starts, after usage has counted it. */
  runStarted?: (record: SessionSummary) => void;
  /** Runs fetched from saved connections, and tails that keep reading them. */
  readonly remote = new RemoteSource(this.config, this.registry, this.ingestion, this.state);
  readonly connections: ConnectionManager;
  private readonly connectionOverview: ConnectionOverview;
  /** Metric queries watched on connections, polled into `metrics`. */
  readonly remoteMetrics: RemoteMetrics;
  /** Production errors compared with local runs, for the Compare tab. */
  readonly compare: ProductionCompare;
  readonly debug = new DebugCapture(
    this.config,
    this.registry,
    this.ingestion,
    this.state,
    () => this.terminalCapture.isEnabled,
  );
  readonly spans = new SpanStore();
  readonly metrics = new MetricStore();
  /** The Traces, Metrics, and AI calls tabs. */
  private readonly telemetry = new TelemetryViews(this);
  readonly otlp = new OtlpReceiver(
    this.config,
    this.registry,
    this.ingestion,
    this.state,
    this.spans,
    undefined,
    this.metrics,
  );
  readonly agentAccess = new AgentLogAccess(
    this.store,
    this.registry,
    () => this.ingestion.sequence,
    {
      fields: this.config.get<string[]>('redactionFields', []),
      replacement: this.config.get('redactionReplacement', '[REDACTED]'),
    },
    this.spans,
  );
  readonly logSites = new LogSiteIndex();
  readonly siteTracker = new LogSiteTracker(this.logSites);
  /** Lines changed since the last commit, for `changed:true`. */
  readonly changedLines = new ChangedLines();
  /** Keeps `changedLines` up to date from git, and the dividers between rows; attached at activation. */
  gitChanges?: GitChanges;
  markers?: PanelMarkers;
  /** The alerts of `logline.alerts`; attached at activation. */
  alerts?: Alerts;
  /** Sensitive values in output that no indexed statement accounts for. */
  readonly sensitiveScanner = new SensitiveScanner();
  /** From captured events to the log statements that wrote them. */
  private readonly siteLinks = new LogSiteLinks(this);
  private readonly parserRules = new ParserRules(this);
  /** Editor integration for log statements; attached at activation. */
  lens?: LogLens;
  /** Debugger breakpoints driven by logs; attached at activation. */
  breakpoints?: LogBreakpoints;
  /** Diagnostics on log statements; attached at activation with log lenses. */
  doctor?: LogDoctor;
  /** Marks the lines that raised captured errors. */
  runtimeErrors?: RuntimeErrors;
  /** Hands errors to agents and watches for their fix. */
  investigator?: Investigator;
  /** Carries tool calls from Claude Code, Codex, and other MCP clients; attached at activation. */
  agentBridge?: AgentBridge;
  /** Whether each agent set up has Logline registered and started, attached with the bridge. */
  agentCheck?: AgentCheck;
  /** The open Logs views, which requests from the editor go to. */
  surfaces?: LogsSurfaces;
  /** What the next snapshot carries to the Logs panel. */
  readonly requests = new PanelRequests(this);
  readonly transfer = new LogTransfer(this.store, this.config, this.ingestion, this.state);
  /** Saves and opens sessions shared with a teammate. */
  readonly sharedSessions = (this.transfer.session = new SessionShare({
    store: this.store,
    config: this.config,
    ingestion: this.ingestion,
    state: this.state,
    registry: this.registry,
    spans: this.spans,
    search: (query, sourceId) => (sourceId ? this.showSource(sourceId, undefined, query) : this.showQuery(query)),
  }));
  readonly searches: SavedSearches;
  private readonly configSubscription: vscode.Disposable;
  private readonly sharingSubscriptions: vscode.Disposable[];
  /** Sharing with agents, and connecting them. */
  readonly sharing: AgentSharing;
  /** The guide, its Get started steps, and the first-run welcome. */
  private readonly onboarding: OnboardingProgress;
  /** Agent sessions offered in the rail, and the inspector's actions on an agent's tool call. */
  private readonly agentActions: AgentSessionActions;
  /** Stopping, clearing, and removing what the window captures. */
  private readonly capture: CaptureControl;
  private disposing?: Promise<void>;
  private usageCounter?: Usage;
  /**
   * The last search a snapshot was asked for, and the wait before it counts as one search rather than
   * typing. Undefined until the first snapshot: the search a panel opens with was restored, not typed.
   */
  private countedQuery: string | undefined;
  private searchSettle?: ReturnType<typeof setTimeout>;
  /** Anonymous usage counts; the connections count theirs too. */
  get usage(): Usage | undefined {
    return this.usageCounter;
  }
  set usage(usage: Usage | undefined) {
    this.usageCounter = usage;
    attachUsage(this, usage);
  }
  /** The panel's Update button, in a real editor. */
  updateCheck?: UpdateCheck;
  readonly otel: OtelIntegration;

  constructor(
    context: Pick<vscode.ExtensionContext, 'globalState'> &
      Partial<
        Pick<vscode.ExtensionContext, 'environmentVariableCollection' | 'secrets' | 'storageUri' | 'workspaceState'>
      >,
  ) {
    this.onboarding = new OnboardingProgress(this, context.globalState);
    this.agentActions = new AgentSessionActions(this, context.globalState);
    this.capture = new CaptureControl(
      this,
      () => this.disposing !== undefined,
      (serverId) => this.agentActions.sourceStopped(serverId),
    );
    this.sharing = new AgentSharing(
      this,
      context.globalState,
      () => this.disposing !== undefined,
      (enabled) => this.setCapture(enabled),
      context.workspaceState,
    );
    this.remoteMetrics = new RemoteMetrics(this.metrics, this.state);
    this.connections = new ConnectionManager(
      this.config,
      this.remote,
      context.secrets,
      (sourceId, runId, query) => this.showSource(sourceId, runId, query),
      this.remoteMetrics,
      context.globalState,
      (open, focus) => this.requests.showConnectionForm(open, focus),
    );
    this.connectionOverview = new ConnectionOverview(this.store, this.connections);
    this.compare = new ProductionCompare(
      this.store,
      this.registry,
      (view) => void this.requests.comparisonFinished(view),
    );
    this.registry.records.onStart = (record) => {
      const kind = captureKind(record);
      this.usage?.capture(kind, kind === 'terminal' ? this.captureByDefault() : undefined);
      this.runStarted?.(record);
    };
    // Agents fetch from connections the user allowed, and compare with production, through the sharing boundary.
    this.agentAccess.production = {
      connections: () => this.connections.agentConnections(),
      fetch: (input) => this.connections.agentFetch(input),
      compare: (request, allowed) => this.compare.build(request, false, allowed),
    };
    this.store.changeScope = new ChangeScope(this.changedLines, this.logSites);
    this.agentAccess.changes = () => this.gitChanges?.status();
    this.otel = new OtelIntegration(
      this.config,
      this.otlp,
      () => this.notifications.send({ type: 'update' }),
      context.environmentVariableCollection,
    );
    this.runner.environment = (server, env) => this.otel.processEnvironment(server, env);
    this.agentSessions.folders = () => (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
    // This extension's storage is workspaceStorage/<workspace>/<extension>; Copilot Chat keeps the workspace's sessions beside it.
    const storage = context.storageUri?.fsPath;
    if (storage) this.agentSessions.chatSessions = () => join(dirname(storage), 'chatSessions');
    this.searches = new SavedSearches(context.globalState);
    const workspaceApi = vscode.workspace as typeof vscode.workspace & {
      onDidChangeWorkspaceFolders?: typeof vscode.workspace.onDidChangeWorkspaceFolders;
      onDidGrantWorkspaceTrust?: typeof vscode.workspace.onDidGrantWorkspaceTrust;
    };
    this.sharingSubscriptions = [];
    if (workspaceApi.onDidChangeWorkspaceFolders)
      this.sharingSubscriptions.push(workspaceApi.onDidChangeWorkspaceFolders(() => this.revokeChosenRuns()));
    if (workspaceApi.onDidGrantWorkspaceTrust)
      this.sharingSubscriptions.push(workspaceApi.onDidGrantWorkspaceTrust(() => this.revokeChosenRuns()));
    this.configSubscription = vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration('logline')) return;
      this.config.refresh();
      if (event.affectsConfiguration('logline.maxEvents') || event.affectsConfiguration('logline.maxMemoryMb')) {
        const maxRows = this.config.get('maxEvents', 50000),
          maxBytes = this.config.get('maxMemoryMb', 100) * 1024 * 1024;
        if (maxRows !== this.store.maxRows || maxBytes !== this.store.maxBytes) {
          this.store.resize(maxRows, maxBytes);
          this.state.invalidate();
        }
      }
      if (event.affectsConfiguration('logline.persistLogs') || event.affectsConfiguration('logline.maxDiskMb'))
        this.persistence.invalidate();
      // Display settings travel with snapshots; an idle view should still apply them now.
      if (['newestFirst', 'timezone', 'aiUsage'].some((key) => event.affectsConfiguration(`logline.${key}`)))
        this.notifications.notify();
      if (
        event.affectsConfiguration('logline.redactionFields') ||
        event.affectsConfiguration('logline.redactionReplacement')
      )
        this.agentAccess.updateRedaction({
          fields: this.config.get<string[]>('redactionFields', []),
          replacement: this.config.get('redactionReplacement', '[REDACTED]'),
        });
      if (event.affectsConfiguration('logline.captureTerminals'))
        this.terminalCapture.followSetting(this.config.get('captureTerminals', false));
      if (event.affectsConfiguration('logline.servers')) this.notifications.send({ type: 'serversChanged' });
      if (event.affectsConfiguration('logline.connections')) {
        this.connections.refresh();
        this.notifications.send({ type: 'update' });
      }
      if (event.affectsConfiguration('logline.parsers')) applyParsers(this.config, this.ingestion);
      if (event.affectsConfiguration('logline.alerts')) this.alerts?.apply();
      if (event.affectsConfiguration('logline.otlp.enabled')) this.otel.settingChanged();
      if (event.affectsConfiguration('logline.otlp')) void this.otel.sync();
    });
    if (this.config.get('otlp.enabled', false)) void this.otel.sync();
    applyParsers(this.config, this.ingestion);
  }
  snapshot(request: Extract<ViewRequest, { type: 'snapshot' }>, surface?: SurfaceId) {
    this.terminalCapture.pruneStale();
    // A connection's run stays even when it matched nothing: that is its result.
    this.registry.pruneEmptyCompleted(['debug', 'otel', 'import'], (serverId, id) =>
      this.store.sessionEventCount(serverId, id),
    );
    this.compare.check();
    const {
      applyQuery,
      applyName,
      openView,
      openTrace,
      applySource,
      applyRun,
      openCompare,
      reveal,
      startTour,
      openConnectionForm,
      openFeedback,
      openAbout,
      openShare,
    } = this.requests.take(surface);
    // The guide's first steps tick off from what was done; a search is remembered once it happens.
    const query = request.query?.trim() ?? '';
    if (query) this.onboarding.markProgress('searched');
    if (this.countedQuery === undefined) this.countedQuery = query;
    const changed = query !== this.countedQuery && this.usage?.enabled;
    const started = changed ? performance.now() : 0;
    const snapshot = this.buildSnapshot(request);
    const update = this.updateCheck?.status();
    if (changed) {
      this.countedQuery = query;
      clearTimeout(this.searchSettle);
      const ms = performance.now() - started;
      if (query) {
        const { matched } = snapshot;
        this.searchSettle = setTimeout(() => {
          const { operators, fields } = queryFeatures(parseQuery(query));
          if (stageIndex(query) >= 0) operators.add('summary');
          this.usage?.search(operators, fields, ms, matched);
        }, SEARCH_SETTLE_MS);
        this.searchSettle.unref?.();
      }
    }
    return {
      ...(openCompare ? { openCompare } : {}),
      ...(reveal ? { reveal } : {}),
      ...(openConnectionForm ? { openConnectionForm } : {}),
      ...(startTour ? { startTour } : {}),
      ...(update ? { update } : {}),
      ...(openFeedback ? { openFeedback } : {}),
      ...(openAbout ? { openAbout } : {}),
      ...(openShare ? { openShare } : {}),
      ...snapshot,
      ...(applyQuery !== undefined ? { applyQuery, ...(applyName ? { applyName } : {}) } : {}),
      ...(openView ? { openView } : {}),
      ...(openTrace ? { openTrace } : {}),
      ...(applySource !== undefined ? { applySource } : {}),
      ...(applySource && applyRun ? { applyRun } : {}),
    };
  }
  private buildSnapshot(request: Extract<ViewRequest, { type: 'snapshot' }>) {
    return buildSnapshot(request, {
      store: this.store,
      config: this.config,
      registry: this.registry,
      state: this.state,
      ingestion: this.ingestion,
      persistence: this.persistence,
      searches: this.searches,
      running: this.capture.isRunning(),
      agentAccess: this.agentAccess,
      guideStatus: this.guideStatus(),
      terminalCapture: this.terminalCapture,
      otlp: this.otlp,
      spans: this.spans,
      metrics: this.metrics,
      connections: this.connections.views(),
      rowLinks: (event) => this.rowLinks(event),
      rowLinksVersion: `${this.lens?.enabled ?? false}:${this.logSites.version}:${this.siteTracker.generation}:${this.doctor?.revision ?? 0}`,
      agentClients: this.agentBridge?.recentClients() ?? [],
      agentAsk: agentAskView(this),
      markers: this.markers?.list(),
      agentSetup: this.sharing.agentSetup(),
      changes: this.gitChanges?.status(),
      agentHints: this.agentHints(),
      agentSessionsOffer: !this.agentSessions.enabled || this.agentSessions.removedAgents.length > 0,
      doctor:
        this.doctor && doctorMode(this.config) !== 'off'
          ? {
              revision: this.doctor.revision,
              total: this.doctor.total,
              // The list only travels when the view does not have this revision yet.
              ...(request.doctorRevision === this.doctor.revision ? {} : { findings: this.doctor.views() }),
            }
          : undefined,
    });
  }
  /** Agents whose sessions the rail offers, leaving out those dismissed in an open folder. */
  agentHints(): AgentHintView[] {
    return this.agentActions.agentHints();
  }
  agentHint(action: 'show' | 'dismiss', agent: AgentName): Promise<void> {
    return this.agentActions.agentHint(action, agent);
  }
  /** An agent's tool call, from its actions in the inspector. */
  agentCall(id: number, action: 'logs' | 'transcript' | 'terminal'): Promise<void> {
    return this.agentActions.agentCall(id, action);
  }
  /** Read agent sessions again from their start; returns how many are read again. */
  reloadAgentSessions(serverId?: string, sessionId?: string): number {
    return this.agentActions.reloadAgentSessions(serverId, sessionId);
  }
  guideStatus() {
    return this.onboarding.guideStatus();
  }
  /** The guide's sections still marked New: new in this release, and not opened yet. */
  guideNewSections(): string[] {
    return this.onboarding.guideNewSections();
  }
  /** A new section of the guide was opened, so it stops being marked New. */
  guideSectionSeen(id: string): Promise<void> {
    return this.onboarding.guideSectionSeen(id);
  }
  acknowledgeGuide(): Promise<void> {
    return this.onboarding.acknowledgeGuide();
  }
  setGuideOpener(opener: (section: 'guide' | 'whatsNew') => void): void {
    this.onboarding.setGuideOpener(opener);
  }
  /** How far someone has got, for the guide's Get started steps. Each step stays done once it is. */
  guideProgress(): GuideProgress {
    return this.onboarding.guideProgress();
  }
  /** Whether the Logs panel should welcome someone: only on a fresh install, in the window that welcomed. */
  firstRun(): boolean {
    return this.onboarding.firstRun();
  }
  /** The welcome was shown: it does not show again, whether or not it was answered. */
  welcomed(): void {
    this.onboarding.welcomed();
  }
  handleMessage(send: (message: HostMessage) => void, message: unknown, surface?: SurfaceId): Promise<void> {
    return handleMessage(
      {
        usage: this.usage,
        feedback: (request) => sendFeedback(this.usage, request),
        store: this.store,
        config: this.config,
        transfer: this.transfer,
        searches: this.searches,
        snapshot: (request) => this.snapshot(request, surface),
        clear: () => this.clear(),
        markers: this.markers,
        stop: (serverId, sessionId) => this.stop(serverId, sessionId),
        removeSource: (serverId) => this.removeSource(serverId),
        about: () => this.requests.about(),
        removeRun: (sessionId) => this.removeRun(sessionId),
        removeFinishedRuns: (serverId) => this.removeFinishedRuns(serverId),
        reloadAgentSessions: (serverId, sessionId) => this.reloadAgentSessions(serverId, sessionId),
        welcomed: () => this.welcomed(),
        runner: this.runner,
        showGuide: (section) => this.onboarding.openGuide(section),
        agentAccess: this.agentAccess,
        shareWithAgent: (sourceIds, anchor, sessionIds, chooseRuns) =>
          this.shareWithAgent(sourceIds, anchor, sessionIds, chooseRuns),
        stopSharing: () => this.stopSharing(),
        askCopilot: (anchor) => this.askCopilot(anchor),
        investigate: (id, query, from) => this.investigateEvent(id, query, from),
        agentRequest: (msg) => agentRequest(this, msg),
        agentCall: (id, action) => this.agentCall(id, action),
        recordRequestDetails,
        toggleTerminalCapture: async (enabled) => void (await this.toggleTerminalCapture(enabled)),
        detailLinks: (event) => this.detailLinks(event),
        parserRules: this.parserRules,
        openLogSite: (id) => this.openLogSite(id),
        traceView: (traceId, by) => this.traceView(traceId, by),
        requestList: (operation, through) => this.telemetry.requestList(operation, through),
        traceViews: this.telemetry,
        metricList: () => this.metricList(),
        aiCallList: () => this.aiCallList(),
        aiCallDetail: (traceId, spanId) => this.aiCallDetail(traceId, spanId),
        copyAiCall: (traceId, spanId) => this.copyAiCall(traceId, spanId),
        spanDetail: (traceId, spanId) => this.spanDetail(traceId, spanId),
        copySpan: (traceId, spanId, whole) => this.copySpan(traceId, spanId, whole),
        toggleOtlp: (enabled) => this.toggleOtlp(enabled),
        breakOnEvent: (id) => this.breakOnEvent(id),
        breakOnQuery: (query, levels) => this.breakOnQuery(query, levels),
        doctorAction: (action, siteId) => this.doctorAction(action, siteId),
        connectAgent: async (agent) => void (await this.connectAgent(agent)),
        installUpdate: async () => this.updateCheck?.press(),
        emptyAction: async (action) => {
          if (action === 'capture') await this.toggleTerminalCapture(true);
          else if (action === 'agent') await this.setUpForAgent();
          else if (action === 'shellDocs') await vscode.env.openExternal(vscode.Uri.parse(SHELL_INTEGRATION_DOCS));
          else await vscode.commands.executeCommand(EMPTY_COMMANDS[action] ?? 'logline.followFile');
        },
        showStatus: async () => {
          await vscode.commands.executeCommand('logline.showStatus');
        },
        agentHint: (action, agent) => this.agentHint(action, agent),
        showAgentSessions: async () => {
          await vscode.commands.executeCommand('logline.showAgentSessions');
        },
        connections: this.connections,
        connectionOverview: this.connectionOverview,
        compare: (request) => this.compare.build(request),
      },
      send,
      message,
    );
  }
  /** Filter the Logs panel from the editor, and open a view such as Analyze on the result; a loading panel applies it too. */
  showQuery(query: string, view?: 'analysis', name?: string): Promise<void> {
    return this.requests.showQuery(query, view, name);
  }
  /** Select a source, and maybe one of its runs and a named search, in the Logs panel, delivered like showQuery. */
  showSource(sourceId: string, runId?: string, query?: string, name?: string): Promise<void> {
    return this.requests.showSource(sourceId, runId, query, name);
  }
  /** Point at a control in the Logs panel for the guide's Show me, delivered with the next snapshot like showQuery. */
  reveal(target: string, fallback?: string): Promise<void> {
    return this.requests.reveal(target, fallback);
  }
  /** Start the panel tour from the Command Palette or the guide, with the next snapshot like showQuery. */
  startTour(): Promise<void> {
    return this.requests.startTour();
  }
  /** Open Suggest a feature or Vote on what's next in the Logs panel, with the next snapshot like the tour. */
  openFeedback(mode: FeedbackOpen['mode']): Promise<void> {
    return this.requests.openFeedback(mode);
  }
  /** Open the About dialog in the Logs panel, with the next snapshot like the feedback form. */
  openAbout(info: AboutInfo): Promise<void> {
    return this.requests.openAbout(info);
  }
  /** Open a trace in the Logs panel, delivered with the next snapshot like showQuery. */
  showTrace(traceId: string): Promise<void> {
    return this.requests.showTrace(traceId);
  }
  logSiteFor(event: LogEvent): { label: string; open(): Promise<void> } | undefined {
    return this.siteLinks.logSiteFor(event);
  }
  detailLinks(event: LogEvent): DetailLinks {
    return this.siteLinks.detailLinks(event);
  }
  unclaimedSensitive(): { findings: SourceSensitive[]; version: number; more: boolean } {
    return this.siteLinks.unclaimedSensitive();
  }
  rowLinks(event: LogEvent): Pick<RowEvent, 'site' | 'finding'> {
    return this.siteLinks.rowLinks(event);
  }
  openLogSite(id: number): Promise<void> {
    return this.siteLinks.openLogSite(id);
  }
  doctorAction(action: DoctorAction, siteId?: string): Promise<void> {
    return this.siteLinks.doctorAction(action, siteId);
  }
  breakOnEvent(id: number): Promise<void> {
    return this.siteLinks.breakOnEvent(id);
  }
  breakOnQuery(query: string, levels: string[]): Promise<void> {
    return this.siteLinks.breakOnQuery(query, levels);
  }
  /** Investigate the error an event shows, from the Logs panel. */
  investigateEvent(id: number, query?: string, from?: InvestigateFrom): Promise<void> {
    return this.siteLinks.investigateEvent(id, query, from);
  }
  clear(): void {
    this.capture.clear();
  }
  /**
   * Stop a source if it is running, then drop its logs and runs, like closing
   * a terminal. A saved server command stays in settings, so it can run again.
   */
  removeSource(serverId: string): Promise<number> {
    return this.capture.removeSource(serverId);
  }
  /** Drop one finished run and its logs, such as a fetch no longer needed; a run still capturing stays. */
  removeRun(sessionId: string): number {
    return this.capture.removeRun(sessionId);
  }
  /** Drop every finished run of a source, and of its containers, with their logs; running runs stay. */
  removeFinishedRuns(serverId: string): number {
    return this.capture.removeFinishedRuns(serverId);
  }
  stop(serverId?: string, sessionId?: string): void {
    this.capture.stop(serverId, sessionId);
  }
  shareWithAgent(sourceIds?: string[], anchor?: number, sessionIds?: string[], chooseRuns = false): Promise<void> {
    return this.sharing.shareWithAgent(sourceIds, anchor, sessionIds, chooseRuns);
  }
  stopSharing(): void {
    this.sharing.stopSharing();
  }
  /** Register Logline with Claude Code, Codex, or another MCP client; resolves whether the user went ahead. */
  connectAgent(agent?: 'claude' | 'codex' | 'host', after?: string): Promise<boolean> {
    return this.sharing.connectAgent(agent, after);
  }
  /** Whether agents read this window's logs now, or every window shares from its start. */
  agentReady(): boolean {
    return this.sharing.agentReady();
  }
  /** The one-step setup: capture terminals, share everything, and connect the agent found in this editor. */
  setUpForAgent(found?: DetectedAgent): Promise<void> {
    return this.sharing.setUpForAgent(found);
  }
  /** Share everything again in a window whose profile asked for that in the one-step setup. */
  restoreSharing(): void {
    this.sharing.restoreSharing();
  }
  askCopilot(anchor?: number): Promise<boolean> {
    return this.sharing.askCopilot(anchor);
  }
  /** Open Copilot chat with a prompt, or copy the prompt for another agent when Copilot chat is unavailable. */
  openChat(prompt: string, what?: string): Promise<boolean> {
    return openChat(prompt, what);
  }
  toggleOtlp(enabled: boolean): Promise<void> {
    return this.otel.toggle(enabled);
  }
  traceView(traceId: string, by?: 'requestId'): TraceView {
    return this.telemetry.traceView(traceId, by);
  }
  requestList(operation?: string): RequestList {
    return this.telemetry.requestList(operation);
  }
  telemetryFindings(): { findings: TelemetryFinding[]; version: number } {
    return this.telemetry.telemetryFindings();
  }
  aiCallList(): GenAiSummary {
    return this.telemetry.aiCallList();
  }
  aiCallRecords(): readonly GenAiCall[] {
    return this.telemetry.aiCallRecords();
  }
  aiCallDetail(traceId: string, spanId: string, options?: GenAiContentOptions): GenAiCallDetail | undefined {
    return this.telemetry.aiCallDetail(traceId, spanId, options);
  }
  copyAiCall(traceId: string, spanId: string): Promise<void> {
    return this.telemetry.copyAiCall(traceId, spanId);
  }
  spanDetail(traceId: string, spanId: string): SpanDetail | undefined {
    return this.telemetry.spanDetail(traceId, spanId);
  }
  copySpan(traceId: string, spanId?: string, whole?: boolean): Promise<void> {
    return this.telemetry.copySpan(traceId, spanId, whole);
  }
  metricList(): MetricSeriesView[] {
    return this.telemetry.metricList();
  }
  /**
   * Turn terminal capture on or off for this workspace, or with `everywhere` for
   * every one. A window with no folder open has no workspace to save the setting
   * in: capture changes for that window alone, and the answer is false.
   */
  async toggleTerminalCapture(enabled: boolean, everywhere = false): Promise<boolean> {
    let saved = true;
    // A workspace whose setting already says so has nothing to save, which lets a window set apart be set back.
    if (!everywhere && this.captureSetting() === enabled) {
      this.setCapture(enabled);
      return true;
    }
    try {
      await vscode.workspace
        .getConfiguration('logline')
        .update(
          'captureTerminals',
          enabled,
          everywhere ? vscode.ConfigurationTarget.Global : vscode.ConfigurationTarget.Workspace,
        );
    } catch (error) {
      if (everywhere || vscode.workspace.workspaceFolders?.length) throw error;
      saved = false;
    }
    this.setCapture(enabled);
    return saved;
  }
  /** What `logline.captureTerminals` says for this window now. */
  private captureSetting(): boolean {
    this.config.refresh();
    return this.config.get('captureTerminals', false);
  }
  /**
   * Set this window's capture. Where the setting says otherwise, because it could not be saved
   * or the workspace overrides what was saved, the window keeps its choice apart from it.
   */
  private setCapture(enabled: boolean): void {
    this.terminalCapture.setEnabled(enabled, this.captureSetting() !== enabled);
    this.notifications.send({ type: 'update' });
  }
  /**
   * The newest local address in what a run printed, such as `http://localhost:5173/` from a dev
   * server; of any run but a browser's or a connection's when none is named.
   */
  recentLocalUrl(sessionId?: string): string | undefined {
    // Newest first, stopping at the first address or after a bounded look: never the whole store.
    let looked = 0;
    let read = 0;
    for (const event of this.store.newestFirst()) {
      if (++looked > RECENT_URL_LOOKED) break;
      if (sessionId ? event.sessionId !== sessionId : this.printsOtherAddresses(event.sessionId)) continue;
      const url = localUrls(event.raw ?? event.message ?? '').at(-1);
      if (url) return url;
      if (++read >= RECENT_URL_EVENTS) break;
    }
    return undefined;
  }
  /** A browser's events hold the addresses it requested, and a connection's or a shared session's those of another machine. */
  private printsOtherAddresses(sessionId?: string): boolean {
    const kind = sessionId ? this.registry.records.get(sessionId)?.sourceKind : undefined;
    return kind === 'browser' || kind === 'remote' || kind === 'import';
  }
  /** Whether terminal capture is on only because nobody set it; on a remote host it is off by default. */
  captureByDefault(): boolean {
    return !vscode.env?.remoteName && this.config.isDefault('captureTerminals');
  }
  /** What a usage summary reads when it is sent: sizes and counts only. */
  usageSummary(): UsageSummarySource {
    return usageSummary(this);
  }
  dispose(): Promise<void> {
    return (this.disposing ??= this.shutdown());
  }
  /** Read finished test runs soon: a run's last lines arrive just after it ends. */
  private scheduleTestRuns(): void {
    if (this.testRunTimer || this.disposing) return;
    this.testRunTimer = setTimeout(() => {
      this.testRunTimer = undefined;
      this.checkTestRuns();
    }, 300);
    this.testRunTimer.unref?.();
  }
  /** Record the tests finished runs failed, and clear the marks of those a later run of their command passed. */
  checkTestRuns(): void {
    if (this.state.generation !== this.testRunGeneration) {
      this.testRunGeneration = this.state.generation;
      this.testRuns.reset();
    }
    for (const { record, command, failed, fixed, framework } of this.testRuns.check()) {
      if (failed.length || fixed.length) this.usage?.testRun(framework, failed.length, fixed.length);
      if (!fixed.length) continue;
      this.runtimeErrors?.testsPassed(record.serverId, command, fixed);
      const tests = fixed.length === 1 ? '1 test' : `${fixed.length.toLocaleString()} tests`;
      vscode.window.setStatusBarMessage?.(`$(check) ${tests} fixed since the last ${command}`, 10_000);
    }
  }
  /**
   * A workspace that changed folders or became trusted stops sharing runs chosen before it. Sharing everything
   * goes on: it covers what this window captures, whatever the folders.
   */
  private revokeChosenRuns(): void {
    const status = this.agentAccess.status();
    if (!status.active || status.scope === 'all') return;
    this.agentAccess.revoke();
    this.notifications.send({ type: 'update' });
  }
  private async shutdown(): Promise<void> {
    clearTimeout(this.searchSettle);
    clearTimeout(this.testRunTimer);
    this.agentAccess.revoke();
    this.configSubscription.dispose();
    for (const subscription of this.sharingSubscriptions) subscription.dispose();
    this.notifications.dispose();
    this.tasks.disposeObservation();
    this.terminalCapture.dispose();
    this.debug.dispose();
    await this.otel.dispose();
    await this.files.dispose();
    this.pipes.dispose();
    await this.browser.dispose();
    this.agentSessions.dispose();
    await this.remote.dispose();
    await this.remoteMetrics.dispose();
    this.connections.dispose();
    // Closing streams may emit a final partial line; flush persistence afterwards.
    await this.runner.dispose();
    await this.persistence.dispose();
  }
}

/** How many of the newest events are read for an address a dev server printed. */
const RECENT_URL_EVENTS = 500;
/** How many events are passed over, at most, to find those. */
const RECENT_URL_LOOKED = 5000;

/** How long a search stays unchanged before it counts as one, so typing it is not many. */
const SEARCH_SETTLE_MS = 1500;
