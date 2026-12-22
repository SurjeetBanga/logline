import { homedir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { agentClient, shellVariant, WILL_FILE } from './core/usage-events';
import { registerCommands, startAutoServers } from './vscode/commands';
import { LogsController } from './vscode/logs-controller';
import { LOGS_EDITOR, LogsEditor, LogsProvider } from './vscode/logs-view-provider';
import { logsLocation, registerLogsLocation } from './vscode/logs-location';
import { LogsSurfaces, PANEL_VIEW, SIDE_VIEW, supportsSecondarySideBar } from './vscode/logs-surfaces';
import { registerTasks } from './vscode/tasks/provider';
import { GuidePanel } from './vscode/onboarding/guide-panel';
import { GUIDE_SECTIONS, latestGuideRelease } from './vscode/onboarding/guide-content';
import { registerAgentTools, runAgentTool } from './vscode/agent/agent-tools';
import { AgentBridge, installMcpScript } from './vscode/agent/agent-bridge';
import { AgentReachNotice } from './vscode/agent/agent-reach';
import { copilotAvailable, hostAgent, refreshCopilot, refreshInstalledSkills } from './vscode/agent/agent-setup';
import { AgentCheck } from './vscode/agent/agent-check';
import { AgentOnboarding } from './vscode/agent/agent-onboarding';
import { BROWSER_OFFER_DELAYS_MS, BrowserLauncher, BrowserOffer } from './vscode/browser';
import { CaptureNotice } from './vscode/onboarding/capture-notice';
import { CaptureOffer } from './vscode/onboarding/capture-offer';
import { looksLikeDevServer } from './capture/dev-command';
import { IntegrationNotice } from './vscode/onboarding/integration-notice';
import { IntegrationDiagnosis } from './vscode/integration-diagnosis';
import { registerIntegrationFix } from './vscode/integration-fix';
import { profileAllowed } from './core/integration-cause';
import { ReadablePowershell, registerReadablePowershell } from './vscode/readable-powershell';
import { claudeConfigDirs, namedClaudeDirs } from './capture/claude-dirs';
import { ClaudeUsageReader } from './capture/claude-usage-reader';
import { copilotToday } from './core/agents/copilot-usage';
import { CodexUsageReader } from './capture/codex-usage-reader';
import { UsageCache } from './capture/usage-cache';
import { usageWindow } from './vscode/costs';
import { AiUsageStatus } from './vscode/status/ai-usage-status';
import { CaptureStatus } from './vscode/status/capture-status';
import { Alerts } from './vscode/alerts';
import { WatchStatus } from './vscode/status/watch-status';
import { controllerOverview } from './vscode/overview/overview-host';
import { WorkspaceRunnables } from './vscode/overview/runnables';
import { endedAndRerunnable, rerun } from './vscode/overview/run-actions';
import { OverviewTrees } from './vscode/overview/overview-trees';
import { registerDebugCapture } from './vscode/debug-capture';
import { registerCommandLinePipe } from './vscode/pipe/command-line-pipe';
import { LogBreakpoints } from './vscode/editor/log-breakpoints';
import { LogDoctor } from './vscode/editor/log-doctor';
import { LogLens } from './vscode/editor/log-lens';
import { RuntimeErrors } from './vscode/editor/runtime-errors';
import { Investigator } from './vscode/agent/investigate';
import { LogInserter } from './vscode/editor/log-insert';
import { PanelMarkers } from './vscode/markers';
import { GitChanges } from './vscode/editor/git-changes';
import { SourceMapLoader } from './capture/source-map-loader';
import { sourceMaps } from './core/errors/source-maps';
import { RatingPrompt } from './vscode/onboarding/rating-prompt';
import { Usage, usageEnvironment, usageVocabulary } from './vscode/usage';
import { FeedbackPrompt } from './vscode/onboarding/feedback';
import { UpdateCheck } from './vscode/onboarding/update-check';

let controller: LogsController | undefined;
let usage: Usage | undefined;

export function activate(context: vscode.ExtensionContext): { provider: LogsProvider } {
  try {
    return start(context);
  } catch (error) {
    // Counted by area only, once usage counts exist; the failure itself still reaches VS Code.
    usage?.record('error', { area: 'activation', code: 'start_failed' });
    throw error;
  }
}

function start(context: vscode.ExtensionContext): { provider: LogsProvider } {
  const started = performance.now();
  const packageJSON = context.extension?.packageJSON as { version?: string } | undefined;
  usage = new Usage(context, {
    vocabulary: usageVocabulary(
      packageJSON,
      GUIDE_SECTIONS.map((section) => section.id),
    ),
    environment: usageEnvironment(packageJSON?.version ?? ''),
    // What an uninstall reports, kept in Logline's own folder for the vscode:uninstall script.
    willFile: context.extensionPath ? join(context.extensionPath, WILL_FILE) : undefined,
  });
  // Built-in Copilot shows only as a chat command, which can only be looked up asynchronously.
  void refreshCopilot().then(() => controller?.notifications.notify());
  controller = new LogsController(context);
  controller.usage = usage;
  usage.start(controller.usageSummary());
  controller.restoreSharing();
  const guide = new GuidePanel(context, () => controller!.acknowledgeGuide(), {
    progress: () => controller!.guideProgress(),
    reveal: (target, fallback) => void controller!.reveal(target, fallback),
    takeTour: () => void controller!.startTour(),
    unreadHighlights: () => (controller!.guideStatus().unread ? (latestGuideRelease.highlights.length ?? 0) : 0),
    newSections: () => controller!.guideNewSections(),
    sectionSeen: (id) => void controller!.guideSectionSeen(id),
  });
  controller.setGuideOpener((section) => guide.open(section));
  // The Logs views: in the panel, in the secondary side bar, and in an editor tab, wherever the setting puts them.
  const surfaces = new LogsSurfaces({
    location: logsLocation,
    sideBar: supportsSecondarySideBar(),
    openEditor: () => editor.open(),
  });
  controller.surfaces = surfaces;
  const provider = new LogsProvider(context, controller, surfaces, 'panel');
  const editor = new LogsEditor(context, controller, surfaces);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(PANEL_VIEW, provider),
    vscode.window.registerWebviewViewProvider(SIDE_VIEW, new LogsProvider(context, controller, surfaces, 'side')),
    vscode.window.registerWebviewPanelSerializer?.(LOGS_EDITOR, editor) ?? { dispose() {} },
    ...registerLogsLocation(surfaces, () => editor.open()),
    ...registerCommands(controller, (section) => guide.open(section), packageJSON?.version, usage),
    ...registerTasks(controller.runner, controller.registry, controller.tasks),
    ...registerAgentTools(context, controller.agentAccess, usage, () => copilotRead(controller)),
    ...registerDebugCapture(controller.debug, usage),
    ...controller.otel.registerDebugEnvironment(),
    controller,
    guide,
  );
  const logs = controller;
  const rating = new RatingPrompt(
    context.globalState,
    () => logs.store.captured > 0,
    undefined,
    (answer) => usage?.record('prompt_answered', { prompt: 'rating', answer }),
  );
  rating.start();
  const feedback = new FeedbackPrompt(
    context.globalState,
    () => logs.openFeedback('vote'),
    () => logs.store.captured > 0,
    undefined,
    (answer) => usage?.record('prompt_answered', { prompt: 'feedback', answer }),
  );
  feedback.start();
  const update = (logs.updateCheck = new UpdateCheck(
    context.globalState,
    packageJSON?.version ?? '',
    () => logs.notifications.send({ type: 'update' }),
    (answer) => usage?.record('prompt_answered', { prompt: 'update', answer }),
  ));
  // A development host runs what is being worked on, whatever the store has.
  if (context.extensionMode === (vscode.ExtensionMode?.Production ?? 1)) update.start();
  context.subscriptions.push(rating, feedback, update);
  // Editor surfaces are optional: hosts without CodeLens support still capture logs.
  if (typeof vscode.languages?.registerCodeLensProvider === 'function') {
    const logController = controller;
    controller.lens = new LogLens(
      {
        store: logController.store,
        config: logController.config,
        index: logController.logSites,
        tracker: logController.siteTracker,
        generation: () => logController.state.generation,
        showQuery: (query) => logController.showQuery(query),
        usage,
      },
      context.extensionUri,
    );
    context.subscriptions.push(controller.lens);
    if (typeof vscode.languages.createDiagnosticCollection === 'function') {
      controller.doctor = new LogDoctor({
        usage,
        config: logController.config,
        index: logController.logSites,
        tracker: logController.siteTracker,
        lens: controller.lens,
        askCopilot: (prompt) => logController.openChat(prompt),
        copilot: copilotAvailable,
        showQuery: (query) => logController.showQuery(query),
        onChanged: () => {
          if (usage?.enabled && logController.doctor)
            usage.findings(logController.doctor.views().map((finding) => finding.code));
          logController.notifications.notify();
        },
        unclaimed: () => logController.unclaimedSensitive(),
        telemetry: () => logController.telemetryFindings(),
      });
      context.subscriptions.push(controller.doctor);
      controller.runtimeErrors = new RuntimeErrors({
        store: logController.store,
        config: logController.config,
        generation: () => logController.state.generation,
        showQuery: (query) => logController.showQuery(query),
        runAgain: (serverId, command) => logController.terminalCapture.runAgain(serverId, command),
        usage,
      });
      context.subscriptions.push(controller.runtimeErrors);
    }
  }
  // What the workspace can run, for the Overview's Run section and for checking a fix by running it again.
  const runnables = new WorkspaceRunnables();
  context.subscriptions.push(runnables);
  if (typeof vscode.window?.createTerminal === 'function') {
    const logController = controller;
    controller.investigator = new Investigator({
      store: logController.store,
      runs: () => logController.registry.records.values(),
      // With the connections agents may fetch from, which reproducing a production error needs.
      shareStatus: () => ({
        ...logController.agentAccess.status(),
        connections: logController.connections.agentConnections(),
      }),
      share: (sourceIds, anchor, sessionIds, chooseRuns) =>
        logController.shareWithAgent(sourceIds, anchor, sessionIds, chooseRuns),
      sharesRun: (sourceId, sessionId) => logController.agentAccess.sharesRun(sourceId, sessionId),
      addRuns: (runs) => {
        logController.agentAccess.addRuns(runs);
        logController.notifications.send({ type: 'update' });
      },
      openChat: (prompt) => logController.openChat(prompt, 'investigation prompt'),
      showQuery: (query) => logController.showQuery(query),
      connect: (agent, after) => logController.connectAgent(agent, after),
      globalState: context.globalState,
      usage,
      canRerun: (serverId) => endedAndRerunnable(logController, runnables, serverId),
      rerun: (serverId) => rerun(logController, runnables, serverId),
    });
    // The Logs panel's fix banner follows the fix, as the Overview does.
    context.subscriptions.push(
      controller.investigator,
      controller.investigator.onChange(() => logController.notifications.notify()),
    );
  }
  // Insert Log edits documents; hosts without document events still capture logs.
  if (typeof vscode.workspace?.onDidOpenTextDocument === 'function') context.subscriptions.push(new LogInserter(usage));
  // Changed lines come from the built-in git extension; without it, no code counts as changed.
  if (typeof vscode.extensions?.getExtension === 'function') {
    const logController = controller;
    controller.gitChanges = new GitChanges(logController.changedLines, () => logController.notifications.notify());
    context.subscriptions.push(controller.gitChanges);
  }
  {
    // Stack frames in compiled code map to the source they were built from once their map loads.
    const logController = controller;
    const folders = () => (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
    const loader = new SourceMapLoader({
      index: sourceMaps,
      roots: folders,
      changed: () => {
        logController.runtimeErrors?.schedule();
        logController.notifications.notify();
      },
    });
    context.subscriptions.push(
      { dispose: () => loader.dispose() },
      vscode.workspace.onDidChangeWorkspaceFolders?.(() => loader.reset()) ?? { dispose() {} },
    );
  }
  {
    const logController = controller;
    controller.markers = new PanelMarkers(
      controller.config,
      controller.registry,
      () => logController.terminalCapture.isEnabled,
      () => logController.notifications.notify(),
    );
    context.subscriptions.push(controller.markers);
  }
  if (typeof vscode.debug?.addBreakpoints === 'function') {
    const logController = controller;
    const breakpoints = (controller.breakpoints = new LogBreakpoints({
      store: logController.store,
      index: logController.logSites,
      lens: () => logController.lens,
      showEvent: (id) => logController.showQuery(`id:${id}`),
      usage,
    }));
    controller.debug.onEvent = (event, session) => breakpoints.onDebugEvent(event, session);
    context.subscriptions.push(breakpoints);
  }
  // Claude Code, Codex, and other MCP clients reach shared logs through a local bridge.
  const agentController = controller;
  const reachNotice = new AgentReachNotice();
  // Which agents set up have Logline registered, and have started its server since: the step each one misses.
  const agentCheck = (controller.agentCheck = new AgentCheck({
    global: context.globalState,
    claudeDirs: () =>
      namedClaudeDirs({
        extensionEnv: vscode.workspace.getConfiguration('claudeCode').get('environmentVariables'),
        named: agentController.config.get<unknown>('claudeConfigDirs', []),
      }),
    folders: () => (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
    record: (agent, result) => usage?.record('agent_check', { agent, result }),
  }));
  const bridge = (controller.agentBridge = new AgentBridge({
    run: (tool, input, token, client) =>
      runAgentTool(agentController.agentAccess, tool, input, token, { usage, client }),
    folders: () => (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
    name: () => vscode.workspace.name ?? 'VS Code',
    onClient: (client) => {
      usage?.agentConnected(agentClient(client));
      agentController.notifications.notify();
    },
    // Whether logs were shared then: an agent that finds nothing shared has nothing to call a tool for.
    onHello: (hello) => {
      agentCheck.started(hello.client, hostAgent()?.name);
      const shared = agentController.agentAccess.grant !== undefined;
      usage?.record('agent_handshake', {
        client: agentClient(hello.client),
        matched: hello.matched,
        reason: hello.reason,
        shared,
      });
      reachNotice.unreachable(hello);
    },
    onToolsListed: (listed) => {
      const shared = agentController.agentAccess.grant !== undefined;
      usage?.record('agent_tools_listed', { client: agentClient(listed.client), shared });
    },
    grant: () => agentController.agentAccess.grant,
  }));
  // Claude Code keeps an account apart in the folder CLAUDE_CONFIG_DIR names; its sessions and tokens are read from each.
  const claudeDirs = () =>
    claudeConfigDirs(
      namedClaudeDirs({
        extensionEnv: vscode.workspace.getConfiguration('claudeCode').get('environmentVariables'),
        named: agentController.config.get<unknown>('claudeConfigDirs', []),
      }),
    );
  agentController.agentSessions.claudeDirs = claudeDirs;
  const window = () => usageWindow(agentController.config);
  const usageCache = (agent: string) =>
    context.globalStorageUri && new UsageCache(join(context.globalStorageUri.fsPath, `usage-${agent}.json`));
  const aiUsage = new AiUsageStatus({
    config: agentController.config,
    calls: () => agentController.aiCallRecords(),
    reader: new CodexUsageReader({
      codexDir: process.env.CODEX_HOME || join(homedir(), '.codex'),
      removed: () => agentController.agentSessions.removedTranscripts(),
      window,
      cache: usageCache('codex'),
    }),
    claudeReader: new ClaudeUsageReader({
      claudeDirs,
      removed: () => agentController.agentSessions.removedTranscripts(),
      window,
      cache: usageCache('claude'),
    }),
    copilot: (since) =>
      agentController.agentSessions.enabled
        ? copilotToday(agentController.agentSessions.sessionStats(), Date.now(), since)
        : undefined,
    showAgentSessions: () => {
      // The command also brings back agents whose source was removed.
      agentController.agentSessions.restore();
      void agentController.agentSessions.poll();
      void agentController.showQuery('kind:agent');
    },
    chosen: () => usage?.overviewAction('aiUsageStatus'),
  });
  const syncBridge = async () => {
    try {
      if (agentController.config.get('externalAgents', true)) {
        installMcpScript(join(context.extensionUri.fsPath, 'out', 'mcp.js'));
        refreshInstalledSkills();
        await bridge.start();
      } else await bridge.stop();
    } catch (error) {
      usage?.record('error', { area: 'bridge', code: 'start_failed' });
      console.warn(
        `Logline could not start the agent bridge: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };
  void syncBridge();
  context.subscriptions.push(
    { dispose: () => void bridge.stop() },
    vscode.workspace.onDidChangeWorkspaceFolders?.(() => bridge.publish()) ?? { dispose() {} },
    vscode.workspace.onDidChangeConfiguration?.((event) => {
      if (event.affectsConfiguration('logline.externalAgents')) void syncBridge();
    }) ?? { dispose() {} },
  );
  context.subscriptions.push(
    ...registerCommandLinePipe(
      controller.pipes,
      join(context.extensionUri.fsPath, 'out', 'pipe.js'),
      usage,
      controller.terminalCapture,
    ),
  );
  startAutoServers(controller);
  const onboarding = new AgentOnboarding({
    memento: context.globalState,
    ready: () => agentController.agentReady(),
    setUp: (agent) => agentController.setUpForAgent(agent),
    record: (step, agent) => usage?.record('agent_onboarding', { step, agent }),
  });
  if (offersAgentSetup(usage.newInstall, context.extensionMode, vscode.env?.remoteName)) onboarding.start();
  // Watched saved searches: their new matches, counted on the status bar item and in the overview.
  const watch = new WatchStatus({
    store: agentController.store,
    generation: () => agentController.state.generation,
    searches: () => agentController.searches.savedSearches(),
    changed: () => agentController.notifications.notify(),
  });
  // Alerts on thresholds, shown in the same two places.
  const alerts = (agentController.alerts = new Alerts(agentController));
  const captured = new CaptureStatus({
    alerts: () => alerts.views(),
    watched: () => watch.total,
    store: agentController.store,
    generation: () => agentController.state.generation,
    enabled: () => agentController.config.get('statusBar.enabled', true),
    showQuery: (query) => agentController.showQuery(query),
    entered: () => usage?.record('entry', { from: 'status_bar' }),
  });
  const captureOffer = new CaptureOffer({
    workspace: context.workspaceState,
    global: context.globalState,
    enable: (everywhere) => agentController.toggleTerminalCapture(true, everywhere),
    record: (step) => usage?.record('nudge', { kind: 'capture_offer', step }),
  });
  // Capture that is on because nobody turned it off says so the first time it captures, with a way out.
  if (context.extensionMode === (vscode.ExtensionMode?.Production ?? 1)) {
    const captureNotice = new CaptureNotice({
      global: context.globalState,
      // On a remote host capture is off by default, so capture there was always someone's choice.
      byDefault: () => !vscode.env?.remoteName && agentController.config.isDefault('captureTerminals'),
      turnOff: () => agentController.toggleTerminalCapture(false, true),
      showLogs: () => void vscode.commands.executeCommand('logline.showLogs'),
      record: (step) => usage?.record('nudge', { kind: 'capture_notice', step }),
    });
    let marked = false;
    agentController.terminalCapture.captured = () => {
      if (!marked) {
        // The walkthrough's capture step ticks off on the first capture; once is enough.
        marked = true;
        void vscode.commands.executeCommand('setContext', 'logline.terminalCaptured', true);
      }
      if (!captureNotice.finished) void captureNotice.captured();
    };
  }
  // The side bar's empty Run view offers capture only while it is off.
  const capturing = (enabled: boolean) =>
    void vscode.commands.executeCommand('setContext', 'logline.capturing', enabled);
  agentController.terminalCapture.enabledChanged = capturing;
  capturing(agentController.terminalCapture.isEnabled);
  // PowerShell whose execution policy blocks VS Code's shell integration script can be opened in a form Logline reads.
  const powershell = new ReadablePowershell({
    global: context.globalState,
    record: (step) => usage?.record('nudge', { kind: 'default_profile', step }),
  });
  if (typeof vscode.window.registerTerminalProfileProvider === 'function')
    context.subscriptions.push(...registerReadablePowershell(powershell, usage));
  agentController.terminalCapture.fixable = (shell) => shell === 'powershell' && powershell.available();
  // Capture that is on but cannot read a terminal says so, rather than staying silent.
  const integrationNotice =
    context.extensionMode === (vscode.ExtensionMode?.Production ?? 1)
      ? new IntegrationNotice({
          global: context.globalState,
          record: (step) => usage?.record('nudge', { kind: 'no_integration', step }),
          fixable: (shell) => /pwsh|powershell/i.test(shell ?? '') && powershell.available(),
        })
      : undefined;
  // Why a terminal cannot be read is found once it is judged so: the empty Logs panel and the notice name the cause.
  const diagnosis = new IntegrationDiagnosis({ defaultShell: () => vscode.env.shell });
  const capture = agentController.terminalCapture;
  capture.cause = (terminal) => {
    const found = diagnosis.of(terminal);
    return (
      found && {
        cause: found.cause,
        version: found.powershell?.version,
        profileRuns: profileAllowed(found.powershell, found.args),
      }
    );
  };
  context.subscriptions.push(
    registerIntegrationFix(
      {
        current: (terminal) => {
          const found = terminal && diagnosis.of(terminal);
          if (found) return found;
          const first = capture.firstUnreadable();
          return first && diagnosis.of(first);
        },
      },
      usage,
    ),
  );
  capture.noIntegration = (shell, terminal) => {
    powershell.remember(shell);
    void diagnosis.diagnose(terminal).then((found) => {
      const variant = found.shell === 'powershell' && found.shellPath ? shellVariant(found.shellPath) : undefined;
      if (usage && diagnosis.firstOf(found, variant))
        usage.record('terminal_cause', { shell: found.shell, cause: found.cause, ...(variant ? { variant } : {}) });
      capture.changed();
      // Capture on only by default was never asked for: a terminal it cannot read is no reason to warn.
      // The Status panel and the empty Logs panel still say so.
      if (!integrationNotice || agentController.config.isDefault('captureTerminals')) return;
      void integrationNotice.noIntegration(shell, {
        cause: found.cause,
        version: found.powershell?.version,
        profileRuns: profileAllowed(found.powershell, found.args),
        terminal,
      });
    });
  };
  // Like the agent setup, capture is offered only where an answer lasts.
  if (context.extensionMode === (vscode.ExtensionMode?.Production ?? 1) && !vscode.env?.remoteName)
    agentController.terminalCapture.uncaptured = (commandLine) => void captureOffer.commandStarted(commandLine);
  const browser = new BrowserLauncher({
    capture: agentController.browser,
    config: agentController.config,
    // Beside Logline's other files when the editor names no storage folder.
    storagePath: context.globalStorageUri?.fsPath ?? join(homedir(), '.logline'),
    workspace: context.workspaceState,
    recentUrl: () => agentController.recentLocalUrl(),
    show: (serverId) => agentController.showSource(serverId),
  });
  agentController.browserLauncher = browser;
  const browserOffer = new BrowserOffer({
    workspace: context.workspaceState,
    global: context.globalState,
    enabled: () => agentController.config.get('browser.offer', true),
    available: () => !browser.unavailable() && !agentController.browser.active && !!browser.executable(),
    open: (url) => browser.open(url),
    record: (step) => usage?.record('nudge', { kind: 'browser_offer', step }),
  });
  // A dev server prints its address a moment after it starts: read what the run has said then, off the
  // ingestion path. Offered, like capture, only where an answer lasts.
  const offerTimers = new Set<ReturnType<typeof setTimeout>>();
  if (context.extensionMode === (vscode.ExtensionMode?.Production ?? 1) && !vscode.env?.remoteName)
    agentController.runStarted = (record) => {
      // Only a dev server's address is the app's: a test or a backend prints the addresses of other things.
      // Whether it could be offered at all is checked before anything is scheduled or read.
      if (!looksLikeDevServer(record.command ?? '') || !browserOffer.canAsk()) return;
      for (const delay of BROWSER_OFFER_DELAYS_MS) {
        const timer = setTimeout(() => {
          offerTimers.delete(timer);
          if (!browserOffer.canAsk()) return;
          const url = agentController.recentLocalUrl(record.id);
          if (url) void browserOffer.found(url);
        }, delay);
        timer.unref?.();
        offerTimers.add(timer);
      }
    };
  context.subscriptions.push(usage, onboarding, captured, aiUsage, {
    dispose: () => {
      for (const timer of offerTimers) clearTimeout(timer);
    },
  });
  // Run, Needs attention, and Agents in the side bar, counting errors as the status bar item does.
  const overview = new OverviewTrees(
    controllerOverview(agentController, { ids: () => captured.errorIdList() }, runnables, aiUsage),
    { extensionUri: context.extensionUri, state: context.workspaceState },
  );
  context.subscriptions.push(overview, watch, alerts);
  const opensPanel = opensPanelOnInstall(usage.newInstall, context.extensionMode, vscode.env?.remoteName);
  if (opensPanel) void vscode.commands.executeCommand('logline.showLogs');
  // The Get started walkthrough is listed on the Welcome page, but not opened over the panel's own welcome. Where
  // the panel does not open, such as on a remote host, VS Code opens the walkthrough as the first-run screen.
  const listWalkthrough = () => void vscode.commands.executeCommand('setContext', WALKTHROUGH_CONTEXT, true);
  const listDelay = walkthroughListDelay(opensPanel);
  if (listDelay) {
    const timer = setTimeout(listWalkthrough, listDelay);
    timer.unref?.();
    context.subscriptions.push({ dispose: () => clearTimeout(timer) });
  } else listWalkthrough();
  usage.activated(performance.now() - started);
  return { provider };
}

/**
 * A new install opens the Logs panel once, so its welcome is seen. Not on a remote
 * host: a synced extension installs afresh in every new Codespace or container.
 */
export function opensPanelOnInstall(
  newInstall: boolean,
  mode: vscode.ExtensionMode | undefined,
  remoteName: string | undefined,
): boolean {
  return newInstall && mode === (vscode.ExtensionMode?.Production ?? 1) && !remoteName;
}

/** Lists the Get started walkthrough; until it is set, the Welcome page neither lists nor opens it. */
export const WALKTHROUGH_CONTEXT = 'logline.walkthroughListed';

/**
 * How long a new install keeps the Get started walkthrough unlisted. VS Code opens an extension's walkthrough
 * when it is installed, if the walkthrough's `when` holds within five seconds of the extension's arrival, and
 * Logline is activated only after that arrival. When the install opens the Logs panel, its welcome is the one
 * first-run screen, so the walkthrough is listed after that window; otherwise it is listed at once.
 */
export function walkthroughListDelay(opensPanel: boolean): number {
  return opensPanel ? 15_000 : 0;
}

/**
 * The one-step agent setup is offered where Logline is settled: not in the
 * session that installs it, which already opens the welcome, and not on a
 * remote host, where every new Codespace or container starts afresh.
 */
export function offersAgentSetup(
  newInstall: boolean,
  mode: vscode.ExtensionMode | undefined,
  remoteName: string | undefined,
): boolean {
  return !newInstall && mode === (vscode.ExtensionMode?.Production ?? 1) && !remoteName;
}

export async function deactivate(): Promise<void> {
  await Promise.all([controller?.dispose(), usage?.close()]);
}

/** Copilot read shared logs through its own tools; the Ask agent button counts it as a reader all the same. */
function copilotRead(controller: LogsController | undefined): void {
  controller?.agentBridge?.read('GitHub Copilot');
  controller?.notifications.notify();
}
