import * as vscode from 'vscode';
import {
  NO_CODEX_USAGE,
  aiUsageSeverity,
  aiUsageText,
  aiUsageTooltip,
  appUsage,
  todayCosts,
  type AppUsage,
  type CodexUsage,
} from '../../core/agents/codex-usage';
import { NO_CLAUDE_USAGE, type ClaudeUsage } from '../../core/agents/claude-usage';
import type { CopilotToday } from '../../core/agents/copilot-usage';
import { periodHover, periodStatusText, type PeriodOptions } from '../../core/agents/usage-hover';
import { usageCalendar, type UsageCalendar } from '../../core/agents/usage-ledger';
import type { GenAiCall } from '../../core/otel/gen-ai';
import type { Settings } from '../../core/settings';
import { currentPricing, usageWindow } from '../costs';

/** How often usage is read again. Session files are only read where they grew. */
export const AI_USAGE_POLL_MS = 5000;
/** Low, so the item sits at the far right with the other assistants' items. */
const PRIORITY = 1;
const COMMANDS = ['logline.enableCodexUsage', 'logline.enableClaudeUsage', 'workbench.action.openSettings'];
/** The Agents view in the side bar, where each agent's sessions and tokens are. */
const AGENTS_VIEW = 'logline.agents';

/** AI usage as last read. */
export interface LatestAiUsage {
  codex: CodexUsage;
  claude: ClaudeUsage;
  codexOn: boolean;
  claudeOn: boolean;
  calendar?: UsageCalendar;
}

export interface AiUsageSources {
  config: Settings;
  /** The GenAI calls Logline retains: the same array until a call arrives or leaves. */
  calls(): readonly GenAiCall[];
  reader: { poll(): Promise<CodexUsage> };
  /** Claude Code's tokens of today. */
  claudeReader?: { poll(): Promise<ClaudeUsage> };
  /** What Copilot's sessions active today, or since an earlier time, spent, while agent sessions are read. */
  copilot?: (since?: number) => CopilotToday | undefined;
  /** Show the agent sessions captured in the Logs panel. */
  showAgentSessions?: () => void;
  /** The item was chosen, for usage counts. */
  chosen?: () => void;
  now?: () => number;
}

/**
 * AI usage in the status bar: the tokens of today, or of the month, and Codex's fullest plan limit, with what each agent
 * spent over each period and the app's own LLM calls behind a hover. Choosing it opens the Agents view.
 */
export class AiUsageStatus implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly timer: ReturnType<typeof setInterval>;
  private usage: CodexUsage = NO_CODEX_USAGE;
  private claudeUsage: ClaudeUsage = NO_CLAUDE_USAGE;
  private reading?: Promise<void>;
  private readonly readers = new Set<() => void>();
  private app?: { calls: readonly GenAiCall[]; usage: AppUsage };
  /** What the item shows, so a poll that changes nothing leaves it alone instead of redrawing it. */
  private shown?: string;
  /** What `latest()` said when the last read ended, so a change made before the next read is noticed. */
  private lastRead?: string;

  constructor(private readonly sources: AiUsageSources) {
    this.item = vscode.window.createStatusBarItem?.('logline.aiUsage', vscode.StatusBarAlignment.Right, PRIORITY);
    if (this.item) {
      this.item.name = 'Logline AI usage';
      this.item.command = 'logline.showAiUsage';
    }
    const register = (id: string, handler: (...args: any[]) => unknown) =>
      this.disposables.push(vscode.commands.registerCommand(id, handler));
    register('logline.showAiUsage', () => {
      sources.chosen?.();
      return vscode.commands.executeCommand(`${AGENTS_VIEW}.focus`);
    });
    register('logline.enableCodexUsage', () => this.enableCodex());
    register('logline.enableClaudeUsage', () => this.enableClaude());
    register('logline.showAgentSessions', (agents?: unknown) =>
      this.showAgentSessions(
        Array.isArray(agents) ? agents.filter((agent): agent is string => typeof agent === 'string') : undefined,
      ),
    );
    const changed = vscode.workspace.onDidChangeConfiguration?.((event) => {
      if (event.affectsConfiguration('logline.aiUsage') || event.affectsConfiguration('logline.agentSessions'))
        void this.refresh();
    });
    if (changed) this.disposables.push(changed);
    this.timer = setInterval(() => void this.refresh(), AI_USAGE_POLL_MS);
    this.timer.unref?.();
    void this.refresh();
  }

  private get codex(): boolean {
    return this.sources.config.get('aiUsage.codex', false);
  }

  private get claude(): boolean {
    return this.sources.config.get('aiUsage.claude', false);
  }

  /**
   * What was last read, with whether each assistant's usage is on, and the periods when more than today is read. Both
   * are off while AI usage is disabled.
   */
  latest(): LatestAiUsage {
    const window = usageWindow(this.sources.config);
    const enabled = this.sources.config.get('aiUsage.enabled', true);
    return {
      codex: this.usage,
      claude: this.claudeUsage,
      codexOn: enabled && this.codex,
      claudeOn: enabled && this.claude && !!this.sources.claudeReader,
      ...(window.history === 'today' ? {} : { calendar: usageCalendar(window, (this.sources.now ?? Date.now)()) }),
    };
  }

  /** Hears each time usage was read and something of it changed. */
  onDidRead(listener: () => void): { dispose(): void } {
    this.readers.add(listener);
    return { dispose: () => void this.readers.delete(listener) };
  }

  /** Read usage again and show it. A read still under way is waited for, not repeated. */
  refresh(): Promise<void> {
    this.reading ??= this.read().finally(() => (this.reading = undefined));
    return this.reading;
  }

  private async read(): Promise<void> {
    const enabled = this.sources.config.get('aiUsage.enabled', true);
    if (!enabled || !this.codex) this.usage = NO_CODEX_USAGE;
    else
      try {
        this.usage = await this.sources.reader.poll();
      } catch {
        /* keep what was read last */
      }
    if (!enabled || !this.claude || !this.sources.claudeReader) this.claudeUsage = NO_CLAUDE_USAGE;
    else
      try {
        this.claudeUsage = await this.sources.claudeReader.poll();
      } catch {
        /* keep what was read last */
      }
    this.render();
    const after = JSON.stringify(this.latest());
    const before = this.lastRead;
    this.lastRead = after;
    if (after !== before) for (const listener of this.readers) listener();
  }

  private render(): void {
    if (!this.item) return;
    const calls = this.sources.calls();
    if (this.app?.calls !== calls) this.app = { calls, usage: appUsage(calls) };
    const { text, tooltip } = this.sources.config.get('aiUsage.enabled', true)
      ? this.describe(this.app.usage)
      : { text: '', tooltip: '' };
    if (!text) {
      if (this.shown !== undefined) this.item.hide();
      this.shown = undefined;
      return;
    }
    const severity = aiUsageSeverity(this.usage);
    const shown = `${text}\n${severity}\n${tooltip}`;
    if (shown === this.shown) return;
    this.item.text = text;
    this.item.backgroundColor = severity && new vscode.ThemeColor(`statusBarItem.${severity}Background`);
    const markdown = new vscode.MarkdownString(tooltip, true);
    markdown.isTrusted = { enabledCommands: COMMANDS };
    markdown.supportHtml = true;
    this.item.tooltip = markdown;
    if (this.shown === undefined) this.item.show();
    this.shown = shown;
  }

  /** The item's text and hover: over each period, or for today alone when no more is read. */
  private describe(app: AppUsage): { text: string; tooltip: string } {
    const { config, copilot, claudeReader } = this.sources;
    const costs = currentPricing(config);
    const options = {
      codex: this.codex,
      ...(claudeReader ? { claude: this.claude, claudeUsage: this.claudeUsage } : {}),
      costs,
      now: (this.sources.now ?? Date.now)(),
    };
    const window = usageWindow(config);
    if (window.history !== 'today') {
      const shows = config.get<unknown>('aiUsage.statusBarPeriod', 'today') === 'month' ? 'month' : 'today';
      const periods: PeriodOptions = { ...options, window, shows, ...(copilot ? { copilotSince: copilot } : {}) };
      return { text: periodStatusText(this.usage, app, periods), tooltip: periodHover(this.usage, app, periods) };
    }
    const spent = copilot?.();
    const today = todayCosts(this.usage, app, this.claudeUsage, costs);
    // The app's own calls are left out of the tokens, and so of their cost.
    const agents = (today.codex ?? 0) + (today.claude ?? 0);
    return {
      text: aiUsageText(this.usage, app, this.claudeUsage, spent, agents || undefined),
      tooltip: aiUsageTooltip(this.usage, app, { ...options, ...(spent ? { copilot: spent } : {}) }),
    };
  }

  private async update(key: string, value: unknown): Promise<void> {
    await vscode.workspace.getConfiguration('logline').update(key, value, vscode.ConfigurationTarget.Global);
  }

  async enableCodex(): Promise<void> {
    const choice = await vscode.window.showInformationMessage(
      'Show Codex usage?',
      {
        modal: true,
        detail:
          'Logline reads the session files Codex keeps under ~/.codex for the plan limits it records and its tokens, back to the start of the month unless you choose otherwise. Nothing is sent anywhere.',
      },
      'Show Usage',
    );
    if (choice !== 'Show Usage') return;
    await this.enableUsage();
    await this.update('aiUsage.codex', true);
  }

  async enableClaude(): Promise<void> {
    const choice = await vscode.window.showInformationMessage(
      'Show Claude Code usage?',
      {
        modal: true,
        detail:
          'Logline reads the session files Claude Code keeps under ~/.claude/projects, and in each other folder it keeps an account in, for its tokens, back to the start of the month unless you choose otherwise. Claude Code does not record its plan limits there, so there is no percentage to show. Nothing is sent anywhere.',
      },
      'Show Usage',
    );
    if (choice !== 'Show Usage') return;
    await this.enableUsage();
    await this.update('aiUsage.claude', true);
  }

  /** Turning an assistant's usage on does nothing while AI usage as a whole is off. */
  private async enableUsage(): Promise<void> {
    if (!this.sources.config.get('aiUsage.enabled', true)) await this.update('aiUsage.enabled', true);
  }

  /**
   * Open the agent sessions in the Logs panel, turning their capture on first
   * if the person agrees. `agents` names the ones found in this workspace,
   * such as the rail's offer of Claude Code; without it, both are named.
   */
  async showAgentSessions(agents?: string[]): Promise<void> {
    if (!this.sources.config.get('agentSessions.enabled', false)) {
      const choice = await vscode.window.showInformationMessage(
        'Show agent sessions as logs?',
        {
          modal: true,
          detail: `Logline reads the transcripts ${agentNames(agents)} on this machine, for sessions in this workspace from the last day, and shows each prompt, tool call, and reply beside your app's logs. Nothing is sent anywhere unless you share it with an agent.`,
        },
        'Show Sessions',
      );
      if (choice !== 'Show Sessions') return;
      await this.update('agentSessions.enabled', true);
    }
    this.sources.showAgentSessions?.();
  }

  dispose(): void {
    clearInterval(this.timer);
    this.item?.dispose();
    for (const disposable of this.disposables) disposable.dispose();
  }
}

/** `Claude Code keeps`, `Claude Code and Codex keep`: who keeps the transcripts, as the dialog says it. */
export function agentNames(agents?: string[]): string {
  const names = agents?.length ? agents : ['Claude Code', 'Codex', 'Copilot'];
  return names.length === 1 ? `${names[0]} keeps` : `${names.slice(0, -1).join(', ')} and ${names.at(-1)} keep`;
}
