import * as vscode from 'vscode';
import { NO_CLAUDE_USAGE } from '../../core/agents/claude-usage';
import { NO_CODEX_USAGE } from '../../core/agents/codex-usage';
import { statusItems } from '../../core/status';
import type { OverviewCommand, OverviewRequest } from '../../protocol/overview';
import type { LogsController } from '../logs-controller';
import { statusInput } from '../status/status';
import type { OverviewHost } from './overview-provider';
import { overviewView } from './overview-view';
import type { AiUsageStatus } from '../status/ai-usage-status';

/** What each overview button runs. */
function runCommand(controller: LogsController, command: OverviewCommand): Promise<unknown> {
  switch (command) {
    case 'showLogs':
      return Promise.resolve(vscode.commands.executeCommand('logline.showLogs'));
    case 'addConnection':
      return Promise.resolve(vscode.commands.executeCommand('logline.addConnection'));
    case 'shareWithAgent':
      return controller.shareWithAgent();
    case 'stopSharing':
      controller.stopSharing();
      return Promise.resolve();
    case 'captureTerminals':
      return controller.toggleTerminalCapture(true);
    case 'openFile':
      return Promise.resolve(vscode.commands.executeCommand('logline.followFile'));
    case 'setUpAgent':
      return controller.setUpForAgent();
    case 'showStatus':
      return Promise.resolve(vscode.commands.executeCommand('logline.showStatus'));
    case 'showAgentSessions':
      return Promise.resolve(vscode.commands.executeCommand('logline.showAgentSessions'));
    case 'enableClaudeUsage':
      return Promise.resolve(vscode.commands.executeCommand('logline.enableClaudeUsage'));
    case 'enableCodexUsage':
      return Promise.resolve(vscode.commands.executeCommand('logline.enableCodexUsage'));
    case 'addLogs':
      return addLogs();
  }
}

/** The ways to bring logs in, each an existing command. */
const ADD_LOGS = [
  { label: 'Run Command', description: 'Run a command and capture its output', command: 'logline.runCommand' },
  { label: 'Follow Log File', description: 'Tail a file as it grows', command: 'logline.followFile' },
  { label: 'Open Browser with Capture', description: 'Capture a browser', command: 'logline.openBrowser' },
  {
    label: 'Enable Terminal Capture',
    description: 'Capture what runs in VS Code terminals',
    command: 'logline.enableTerminalCapture',
  },
  {
    label: 'Show Agent Sessions',
    description: 'Read Claude Code, Codex, and Copilot sessions',
    command: 'logline.showAgentSessions',
  },
];

/** Offer the ways to add logs, and run the one chosen. */
async function addLogs(): Promise<void> {
  const picked = await vscode.window.showQuickPick(ADD_LOGS, { title: 'Add logs' });
  if (picked) await vscode.commands.executeCommand(picked.command);
}

export function runOverviewRequest(controller: LogsController, request: OverviewRequest): Promise<unknown> {
  switch (request.type) {
    case 'ready':
      return Promise.resolve();
    case 'command':
      return runCommand(controller, request.command);
    case 'showSource':
      return controller.showSource(request.id);
    case 'stopSource':
      controller.stop(request.id);
      return Promise.resolve();
    case 'showSession': {
      // Only a session being listed can be shown, so the page cannot name a run of its own.
      const session = controller.agentSessions.sessionStats().find((stat) => stat.id === request.id);
      return session ? controller.showSource(session.serverId, session.id) : Promise.resolve();
    }
    case 'runStatus': {
      // The fix is looked up again here, so the page can only ask for what Show Status offers now.
      const action = statusItems(statusInput(controller)).find((item) => item.area === request.area)?.action;
      return action
        ? Promise.resolve(vscode.commands.executeCommand(action.command, ...(action.args ?? [])))
        : Promise.resolve();
    }
  }
}

/** The overview of this window's Logline. `errors` is the retained errors the status bar counts. */
export function controllerOverview(
  controller: LogsController,
  errors: () => number,
  ai?: Pick<AiUsageStatus, 'latest' | 'onDidRead'>,
): OverviewHost {
  let counted = false;
  return {
    view: () => {
      const { config, store } = controller;
      const stats = store.stats();
      const sharing = controller.agentAccess.status();
      const connections = controller.connections.views();
      return overviewView({
        status: statusItems(statusInput(controller)),
        retained: stats.retained,
        bytes: stats.bytes,
        maxBytes: stats.maxBytes,
        errors: errors(),
        servers: controller.registry.serverSummaries(
          [
            ...config.get<{ id: string; label: string }[]>('servers', []),
            ...connections.map((connection) => ({ id: connection.sourceId, label: connection.label })),
          ],
          store,
        ),
        events: (serverId) => store.serverEventCount(serverId),
        connections,
        ai: {
          ...(ai?.latest() ?? {
            codex: NO_CODEX_USAGE,
            claude: NO_CLAUDE_USAGE,
            codexOn: false,
            claudeOn: false,
          }),
          sessionsEnabled: controller.agentSessions.enabled,
          sessions: controller.agentSessions.sessionStats(),
          sharing: { active: sharing.active, sources: sharing.sources.length },
          agents: controller.agentBridge?.recentClients() ?? [],
          now: Date.now(),
        },
      });
    },
    onChange: (listener) => {
      const subscriptions = [controller.notifications.subscribe(() => listener()), ai?.onDidRead(listener)];
      return { dispose: () => subscriptions.forEach((subscription) => subscription?.dispose()) };
    },
    run: (request) => runOverviewRequest(controller, request),
    opened: () => {
      if (counted) return;
      counted = true;
      controller.usage?.record('view_opened', { view: 'overview', from: 'other' });
    },
  };
}
