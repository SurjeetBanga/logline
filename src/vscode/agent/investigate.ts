import * as vscode from 'vscode';
import type { AgentShareStatus } from '../../core/agents/agent-types';
import {
  errorLine,
  InvestigationWatch,
  investigationPrompt,
  type InvestigationOutcome,
  type InvestigationTarget,
} from '../../core/investigation';
import { fromAgentSession } from '../../core/agents/agent-session';
import { groupErrors } from '../../core/log-analysis';
import type { LogStore } from '../../core/log-store';
import type { LogEvent, SessionSummary } from '../../core/types';
import {
  agentsWithSkills,
  copilotAvailable,
  hostAgent,
  installedAgentCli,
  promptCommand,
  type Agent,
} from './agent-setup';
import { counted, type Usage } from '../usage';
import type { INVESTIGATE_FROM } from '../../core/usage-events';
import { eventsPrompt, workflowPrompt, type AskWorkflow } from '../../core/agent-asks';
import { hasSessionExtension, openAgentSession } from './agent-session';
import { DiskChanges, generatedPath, gitIgnored, packageRoot, workspaceFile } from './workspace-changes';

export type InvestigateAgent = 'copilot' | Agent | 'copy';
/**
 * Where Investigate was started: Analyze, an open event, the editor, the Command Palette, Send Back, the Overview, a
 * row's Fix, rows picked in the table, or an Ask agent workflow.
 */
export type InvestigateFrom = (typeof INVESTIGATE_FROM)[number];

/** A run of a source, `*` for the events a source logged outside any run. */
export interface SharedRun {
  sourceId: string;
  sessionId: string;
}

export interface InvestigatorSources {
  store: Pick<LogStore, 'find' | 'eventsAfter' | 'all' | 'newestFirst'>;
  runs(): Iterable<SessionSummary>;
  shareStatus(): AgentShareStatus;
  /**
   * Share with agents, with the usual warning; resolves when the user has answered. With an
   * anchor, its run alone; with runs, those runs; with none, everything, or the runs chosen.
   */
  share(sourceIds: string[], anchor?: number, sessionIds?: string[], chooseRuns?: boolean): Promise<void>;
  /** Whether agents may read a run's events, `*` for those logged outside any run. */
  sharesRun(sourceId: string, sessionId: string): boolean;
  /** Add runs to a share of chosen runs, keeping the share agents already read. */
  addRuns(runs: readonly SharedRun[]): void;
  /** Open Copilot's chat with a prompt. */
  openChat(prompt: string): Promise<boolean>;
  showQuery(query: string): Promise<void>;
  globalState: Pick<vscode.Memento, 'get' | 'update'>;
  usage?: Usage;
  /** The agents connected with their skills, by name; for tests. */
  connected?: () => string[];
  /**
   * Connect Claude Code or Codex to Logline, its MCP server and skills, as Connect Claude Code or Codex does, with
   * `after` said once it is added; resolves whether the user went ahead.
   */
  connect?(agent: 'claude' | 'codex', after: string): Promise<boolean>;
  /** Whether a source's newest run has ended and Logline can start it again, to check a fix. */
  canRerun?(serverId: string): boolean;
  /** Start a source's newest run again; resolves whether it started. */
  rerun?(serverId: string): Promise<boolean>;
  /** The paths, of those given in a workspace folder, that git ignores; git itself unless given. */
  ignored?(root: string, paths: readonly string[]): Promise<Set<string>>;
}

/**
 * Where a fix stands: handed to the agent; files changed since; a run after the change is going; or settled, the
 * error gone from that run or seen in it again.
 */
export type FixPhase = 'handed' | 'changed' | 'checking' | 'fixed' | 'failing';

/** One error handed to an agent, as the Overview shows it. */
export interface FixState {
  id: string;
  message: string;
  location?: string;
  /** Who it was handed to: GitHub Copilot, Claude Code, Codex, or your agent for a copied prompt. */
  agent: string;
  phase: FixPhase;
  /** Files saved since it was handed over. */
  files: number;
  /** The source the error came from, as the Logs panel names it. */
  source: string;
  /** Logline will start the source's run again once the saves settle. */
  rerun?: boolean;
  /** Settled: the events of the run that told, the other errors in it, or how often the error happened again. */
  events?: number;
  errors?: number;
  occurrences?: number;
  /** When it was handed over, and when it settled, in ms since the epoch. */
  at: number;
  settledAt?: number;
}

interface Fix {
  id: number;
  watch: InvestigationWatch;
  agent: InvestigateAgent;
  files: Set<string>;
  outcome?: InvestigationOutcome;
  settledAt?: number;
  /** When the first file was saved after the handoff. */
  changedAt?: number;
  rerunTimer?: ReturnType<typeof setTimeout>;
  /** When Logline last started the fix's run again to check it. */
  rerunAt?: number;
}

const LAST_AGENT_KEY = 'logline.investigateAgent';
const NAMES: Record<InvestigateAgent, string> = {
  copilot: 'GitHub Copilot',
  claude: 'Claude Code',
  codex: 'Codex',
  copy: 'Copy prompt for another agent',
};
// Errors watched for a fix at a time; an older watch gives way.
const MAX_WATCHES = 5;
// Captured events are checked at most this often, as the Logs panel refreshes.
const CHECK_DELAY_MS = 500;
// After the last save of a fix, how long Logline waits for more before it runs the failed command again.
export const RERUN_QUIET_MS = 4000;
// For this long after Logline starts a check, what is written to disk is taken as the check's own output, such as
// snapshots or a report, not as the agent's edits; a long-running source, such as a dev server, counts writes again.
const RERUN_WRITES_MS = 60_000;
// Settled fixes the Overview keeps showing until they are dismissed.
const MAX_SETTLED = 3;

/**
 * Investigate: hands one error to an agent the user has, with the evidence
 * it needs to start, then watches the runs that follow and says whether the
 * error is gone.
 */
/** The newest run of a source. */
function newestRun(runs: readonly SessionSummary[], serverId: string): SessionSummary | undefined {
  return runs
    .filter((run) => run.serverId === serverId)
    .reduce<SessionSummary | undefined>(
      (newest, run) => (!newest || run.startedAt > newest.startedAt ? run : newest),
      undefined,
    );
}

export class Investigator implements vscode.Disposable {
  private fixes: Fix[] = [];
  private nextId = 1;
  private readonly listeners = new Set<() => void>();
  private readonly disposables: vscode.Disposable[] = [];
  private diskWatcher?: vscode.FileSystemWatcher;
  private readonly disk = new DiskChanges((paths) => this.written(paths));
  private timer?: ReturnType<typeof setTimeout>;

  private get watches(): InvestigationWatch[] {
    return this.fixes.filter((fix) => !fix.outcome).map((fix) => fix.watch);
  }

  constructor(private readonly sources: InvestigatorSources) {
    this.disposables.push(
      vscode.commands.registerCommand(
        'logline.investigate',
        counted(sources.usage, 'logline.investigate', (target?: unknown) =>
          isTarget(target) ? this.investigate(target, undefined, 'editor') : this.pickError(),
        ),
      ),
      vscode.workspace.onDidSaveTextDocument((document) => {
        // A save in the editor is an edit, wherever in the workspace; a file outside it is another project's.
        const path = document.uri.fsPath;
        if (document.uri.scheme === 'file' && this.watches.length && workspaceFile(path, this.roots()))
          this.fileChanged([path], 'saved');
      }),
    );
    // Watched from the start, so a write right after a handoff is not missed while a watcher gets ready. It shares
    // the editor's own watcher of the workspace, and nothing is done with a change unless a fix is being watched.
    this.watchDisk();
  }

  private roots(): string[] {
    return (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
  }

  /**
   * Files of the workspace were saved in the editor or written on disk. Claude Code and Codex write their edits to
   * disk without the editor saving them, so a fix is told of either. A write while the check Logline started is
   * going is the check's own output; a save in the editor always counts.
   */
  private fileChanged(paths: readonly string[], how: 'saved' | 'written'): void {
    const runs = [...this.sources.runs()];
    const now = Date.now();
    const fixes = this.fixes.filter(
      (fix) => !fix.outcome && now >= fix.watch.startedAt && (how === 'saved' || !this.selfChecking(fix, runs, now)),
    );
    if (!fixes.length) return;
    // Events logged before the change are read as before it.
    this.check();
    const last = this.newestId();
    for (const fix of fixes) {
      fix.watch.saved(now, last);
      for (const path of paths) fix.files.add(path);
      fix.changedAt ??= now;
      this.scheduleRerun(fix);
    }
    this.changed();
  }

  /** A batch of files written on disk: those that are edits to the code, not what git ignores, move the fixes on. */
  private async written(paths: readonly string[]): Promise<void> {
    if (!this.watches.length) return;
    const byRoot = new Map<string, Map<string, string>>();
    const roots = this.roots();
    for (const path of paths) {
      const file = workspaceFile(path, roots);
      if (!file) continue;
      if (!byRoot.has(file.root)) byRoot.set(file.root, new Map());
      byRoot.get(file.root)?.set(file.path, path);
    }
    const edits: string[] = [];
    for (const [root, files] of byRoot) {
      const ignored = await (this.sources.ignored ?? gitIgnored)(root, [...files.keys()]).catch(
        () => new Set<string>(),
      );
      for (const [inside, path] of files) if (!ignored.has(inside)) edits.push(path);
    }
    if (edits.length) this.fileChanged(edits, 'written');
  }

  /** Resolves once the writes to disk seen so far have been looked at. */
  settled(): Promise<void> {
    return this.disk.flush();
  }

  /** Watch the workspace's files on disk, for the fixes being watched. */
  private watchDisk(): void {
    if (this.diskWatcher) return;
    const watcher = vscode.workspace.createFileSystemWatcher?.('**/*', false, false, true);
    if (!watcher) return;
    this.diskWatcher = watcher;
    const changed = (uri: vscode.Uri) => {
      if (uri.scheme !== 'file' || !this.watches.length) return;
      // Only the part inside the workspace is looked at: a project may itself sit under a folder named `build`.
      const file = workspaceFile(uri.fsPath, this.roots());
      if (file && !generatedPath(file.path, packageRoot(file.root))) this.disk.add(uri.fsPath);
    };
    this.disposables.push(watcher, watcher.onDidChange(changed), watcher.onDidCreate(changed));
  }

  /** Whether the run Logline started to check the fix is going, and recently enough to be writing its own output. */
  private selfChecking(fix: Fix, runs: readonly SessionSummary[], now: number): boolean {
    if (fix.rerunAt === undefined || now - fix.rerunAt > RERUN_WRITES_MS) return false;
    const latest = newestRun(runs, fix.watch.target.serverId ?? '');
    return (
      latest !== undefined &&
      latest.startedAt >= fix.rerunAt &&
      (latest.status === 'running' || latest.status === 'stopping')
    );
  }

  /** Whether a run of the fix's source started after its change and is still going: the check under way. */
  private checking(fix: Fix, runs: readonly SessionSummary[]): boolean {
    const latest = newestRun(runs, fix.watch.target.serverId ?? '');
    return (
      fix.changedAt !== undefined &&
      latest !== undefined &&
      latest.startedAt >= fix.changedAt &&
      (latest.status === 'running' || latest.status === 'stopping')
    );
  }

  dispose(): void {
    this.disk.dispose();
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const fix of this.fixes) clearTimeout(fix.rerunTimer);
    for (const disposable of this.disposables) disposable.dispose();
    this.listeners.clear();
  }

  /** Hears that a fix moved on, for the Overview. */
  onChange(listener: () => void): vscode.Disposable {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  /**
   * Once the saves of a fix settle, run the command the error came from again, so the fix is checked without
   * anyone starting it: only a run that has ended and that Logline can start again, such as a test command.
   */
  private scheduleRerun(fix: Fix): void {
    const serverId = fix.watch.target.serverId;
    if (!serverId || !this.sources.rerun || !this.sources.canRerun?.(serverId)) return;
    clearTimeout(fix.rerunTimer);
    fix.rerunTimer = setTimeout(() => {
      fix.rerunTimer = undefined;
      if (fix.outcome || !this.sources.canRerun?.(serverId)) return;
      fix.rerunAt = Date.now();
      // A run that cannot start leaves the fix waiting for one; the card still moves on.
      void this.sources
        .rerun?.(serverId)
        .catch(() => false)
        .finally(() => this.changed());
    }, RERUN_QUIET_MS);
    fix.rerunTimer.unref?.();
  }

  /** The errors handed to an agent, newest first, as the Overview shows them. */
  fixStates(): FixState[] {
    const runs = [...this.sources.runs()];
    return [...this.fixes].reverse().map((fix) => {
      const { target } = fix.watch;
      const serverId = target.serverId ?? '';
      const latest = newestRun(runs, serverId);
      const checking = this.checking(fix, runs);
      const phase: FixPhase = fix.outcome
        ? fix.outcome.state
        : checking
          ? 'checking'
          : fix.changedAt !== undefined
            ? 'changed'
            : 'handed';
      const outcome = fix.outcome;
      return {
        id: String(fix.id),
        message: shortMessage(target.message, 200),
        ...(target.location ? { location: target.location } : {}),
        agent: fix.agent === 'copy' ? 'your agent' : NAMES[fix.agent],
        phase,
        files: fix.files.size,
        source: outcome?.run.server ?? latest?.server ?? serverId,
        ...(!outcome && serverId && this.sources.rerun && this.sources.canRerun?.(serverId) ? { rerun: true } : {}),
        ...(outcome?.state === 'fixed' ? { events: outcome.events, errors: outcome.errors } : {}),
        ...(outcome?.state === 'failing' ? { occurrences: outcome.occurrences } : {}),
        at: fix.watch.startedAt,
        ...(fix.settledAt !== undefined ? { settledAt: fix.settledAt } : {}),
      };
    });
  }

  /** Forget a fix: stop watching it, or clear its result. */
  dismissFix(id: string): void {
    const fix = this.fixes.find((entry) => String(entry.id) === id);
    if (!fix) return;
    clearTimeout(fix.rerunTimer);
    this.fixes = this.fixes.filter((entry) => entry !== fix);
    this.changed();
  }

  /** Show the event a fix settled on: the error seen again, or the one it started from. */
  showFix(id: string): Promise<void> {
    const fix = this.fixes.find((entry) => String(entry.id) === id);
    if (!fix) return Promise.resolve();
    const eventId = fix.outcome?.state === 'failing' ? fix.outcome.eventId : fix.watch.target.eventId;
    return this.sources.showQuery(`id:${eventId}`);
  }

  /** Hand a fix that failed back to the agent it went to, with the error as it happened again. */
  async fixAgain(id: string): Promise<void> {
    const fix = this.fixes.find((entry) => String(entry.id) === id);
    if (fix?.outcome?.state !== 'failing') return;
    const { target } = fix.watch;
    const { eventId, occurrences } = fix.outcome;
    await this.investigate({ ...target, eventId, count: occurrences }, fix.agent, 'again');
  }

  /** The agents Investigate can hand an error to here, most recently used first. */
  agents(): InvestigateAgent[] {
    const connected = (this.sources.connected ?? agentsWithSkills)();
    const agents: InvestigateAgent[] = [];
    if (copilotAvailable()) agents.push('copilot');
    // An agent whose extension is installed is offered too: choosing it connects it first.
    for (const agent of ['claude', 'codex'] as const)
      if (connected.includes(NAMES[agent]) || (this.sources.connect && hasSessionExtension(agent))) agents.push(agent);
    agents.push('copy');
    const last = this.sources.globalState.get<InvestigateAgent>(LAST_AGENT_KEY);
    return last && agents.includes(last) ? [last, ...agents.filter((agent) => agent !== last)] : agents;
  }

  /** Hand an error to an agent; resolves to the agent chosen, or undefined when nothing was handed over. */
  async investigate(
    target: InvestigationTarget,
    agent?: InvestigateAgent,
    from: InvestigateFrom = 'editor',
  ): Promise<InvestigateAgent | undefined> {
    const event = this.sources.store.find(target.eventId);
    if (!event) {
      void vscode.window.showInformationMessage('Logline: That error is no longer in the retained logs.');
      return undefined;
    }
    target = { ...target, serverId: target.serverId ?? event.serverId };
    const status = await this.shareRuns(runsOf([{ ...event, serverId: target.serverId }]), target.eventId);
    if (!status) return undefined;
    const chosen = await this.handOff(
      agent,
      (skill) =>
        investigationPrompt(target, { shareId: status.shareId!, runs: sharedRunIds(status), skill: skill('triage') }),
      { from, ci: target.ci !== undefined, what: 'the error' },
    );
    if (chosen) this.watch(target, chosen);
    return chosen;
  }

  /** Start an Ask agent workflow, sharing first when nothing is shared; resolves to the agent chosen. */
  async ask(
    workflow: AskWorkflow,
    query?: string,
    chooseRuns = false,
    agent?: InvestigateAgent,
    from: 'workflow' | 'notification' = 'workflow',
  ): Promise<InvestigateAgent | undefined> {
    let status = this.sources.shareStatus();
    const allowed = (status.connections ?? []).filter((connection) => connection.agents).map((item) => item.label);
    if (workflow === 'reproduce-prod' && !allowed.length) {
      // Only connections with a log table are listed, and only they appear in the AI tab's Sharing.
      void vscode.window.showInformationMessage(
        status.connections?.length
          ? 'Logline: Allow agents to fetch from a connection first: AI tab → Sharing → Connections agents may fetch from.'
          : 'Logline: Connect a log service, or a database with a log table, first: Add logs → Remote. Then allow agents to fetch from it in the AI tab’s Sharing.',
      );
      return undefined;
    }
    if (!status.active) {
      await this.sources.share([], undefined, undefined, chooseRuns);
      status = this.sources.shareStatus();
    }
    if (!status.active || !status.shareId) return undefined;
    const context = { shareId: status.shareId, runs: sharedRunIds(status), query, connections: allowed };
    return this.handOff(agent, (skill) => workflowPrompt(workflow, { ...context, skill: skill(workflow) }), {
      from,
      workflow,
      what: 'the request',
    });
  }

  /** Hand rows picked in the table to an agent, sharing their runs first; resolves to the agent chosen. */
  async sendEvents(ids: readonly number[]): Promise<InvestigateAgent | undefined> {
    const events = ids.map((id) => this.sources.store.find(id)).filter((event) => event !== undefined);
    if (!events.length) {
      void vscode.window.showInformationMessage('Logline: Those rows are no longer in the retained logs.');
      return undefined;
    }
    const status = await this.shareRuns(runsOf(events));
    if (!status) return undefined;
    const picked = events.map((event) => ({ id: event.id, level: String(event.level), message: errorLine(event) }));
    return this.handOff(
      undefined,
      (skill) => eventsPrompt(picked, { shareId: status.shareId!, runs: sharedRunIds(status), skill: skill('triage') }),
      { from: 'selection', what: 'the rows' },
    );
  }

  /**
   * Share the runs an agent needs to read, unless they are shared already: with nothing shared, with an anchor its
   * run alone, otherwise those runs; while only some runs are shared, these are added to the share. Resolves to the
   * share once every run is in it, or undefined.
   */
  private async shareRuns(runs: readonly SharedRun[], anchor?: number): Promise<AgentShareStatus | undefined> {
    const unshared = () => runs.filter((run) => !this.sources.sharesRun(run.sourceId, run.sessionId));
    const missing = unshared();
    if (missing.length && !this.sources.shareStatus().active) {
      const sourceIds = [...new Set(runs.map((run) => run.sourceId))];
      const sessionIds = anchor === undefined ? [...new Set(runs.map((run) => run.sessionId))] : undefined;
      await this.sources.share(sourceIds, anchor, sessionIds);
    } else if (missing.length) this.sources.addRuns(missing);
    const status = this.sources.shareStatus();
    return status.active && status.shareId && !unshared().length ? status : undefined;
  }

  /**
   * Hand a prompt to the agent given or chosen: Copilot's chat, a new Claude Code or Codex session, or the clipboard.
   * `prompt` is told how the agent starts a skill. Resolves to the agent, or undefined when nothing was handed over.
   */
  private async handOff(
    agent: InvestigateAgent | undefined,
    prompt: (skill: (name: string) => string | undefined) => string,
    how: { from: InvestigateFrom; ci?: boolean; workflow?: AskWorkflow; what: string },
  ): Promise<InvestigateAgent | undefined> {
    agent ??= await this.chooseAgent(how.what);
    if (!agent) return undefined;
    // An agent not yet connected could not read the shared logs or follow the skill: connect it first.
    if ((agent === 'claude' || agent === 'codex') && this.sources.connect && !this.isConnected(agent)) {
      const after = `Logline then opens a new ${NAMES[agent]} session with ${how.what}; send it once the command has run.`;
      if (!(await this.sources.connect(agent, after))) return undefined;
    }
    await this.sources.globalState.update(LAST_AGENT_KEY, agent);
    const text = prompt((name) =>
      agent === 'claude' ? `/logline-${name}` : agent === 'codex' ? `$logline-${name}` : undefined,
    );
    this.sources.usage?.investigated(agent, how.from, how.ci === true, how.workflow);
    if (agent === 'copilot') {
      if (!(await this.sources.openChat(text))) return undefined;
    } else if (agent === 'claude' || agent === 'codex') {
      // A new session in the agent's own extension; its CLI in a terminal only without the extension.
      if (!(await openAgentSession(agent, text))) this.startInTerminal(agent, text);
    } else {
      await vscode.env.clipboard.writeText(text);
      const host = hostAgent();
      void vscode.window.showInformationMessage(
        `Logline: The ${how.from === 'workflow' || how.from === 'notification' || how.from === 'selection' ? '' : 'investigation '}prompt was copied. Paste it into ${host ? `${host.name}'s` : "your agent's"} chat; agents connected to Logline can read the shared logs.`,
      );
    }
    return agent;
  }

  private startInTerminal(agent: 'claude' | 'codex', prompt: string): void {
    const terminal = vscode.window.createTerminal({
      name: `Logline · ${NAMES[agent]}`,
      cwd: vscode.workspace.workspaceFolders?.[0]?.uri,
    });
    terminal.show();
    terminal.sendText(promptCommand(agent, prompt, undefined, installedAgentCli(agent)));
  }

  /** Check for new events soon; captured events arrive in bursts. */
  schedule(delay = CHECK_DELAY_MS): void {
    if (!this.watches.length || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.check();
    }, delay);
    this.timer.unref?.();
  }

  /** Look at the runs after each investigation for whether its error is gone. */
  check(): void {
    if (!this.watches.length) return;
    const runs = [...this.sources.runs()];
    let moved = false;
    for (const fix of this.fixes) {
      if (fix.outcome) continue;
      const { watch } = fix;
      const outcome = watch.check(runs, (afterId) => this.sources.store.eventsAfter(afterId));
      if (!outcome) continue;
      fix.outcome = outcome;
      fix.settledAt = Date.now();
      clearTimeout(fix.rerunTimer);
      moved = true;
      const name = shortMessage(watch.target.message);
      if (outcome.state === 'fixed') {
        this.sources.usage?.record('investigate_outcome', { fixed: true });
        const others = outcome.errors
          ? ` It logged ${outcome.errors.toLocaleString()} other ${outcome.errors === 1 ? 'error' : 'errors'}.`
          : ' No other errors were logged.';
        void vscode.window.showInformationMessage(
          `Logline: Fixed locally. ${name} did not happen in ${outcome.events.toLocaleString()} events from ${outcome.run.server} since the change.${others}`,
        );
      } else {
        this.sources.usage?.record('investigate_outcome', { fixed: false });
        void vscode.window
          .showWarningMessage(
            `Logline: Still failing. ${name} happened ${outcome.occurrences === 1 ? 'again' : `${outcome.occurrences.toLocaleString()} more times`} in ${outcome.run.server}.`,
            'Show Error',
            'Send Back',
          )
          .then((action) => {
            if (action === 'Show Error') void this.sources.showQuery(`id:${outcome.eventId}`);
            // Back to the agent it went to, as the Overview's Send back does.
            if (action === 'Send Back')
              void this.investigate(
                { ...watch.target, eventId: outcome.eventId, count: outcome.occurrences },
                fix.agent,
                'again',
              );
          });
      }
    }
    if (moved) {
      // Keep the latest few results on show; older ones give way.
      const settled = this.fixes.filter((fix) => fix.outcome);
      const extra = new Set(settled.slice(0, Math.max(0, settled.length - MAX_SETTLED)));
      if (extra.size) this.fixes = this.fixes.filter((fix) => !extra.has(fix));
      this.changed();
    }
  }

  private watch(target: InvestigationTarget, agent: InvestigateAgent): void {
    // Without a source there is no run to tell the fix by.
    if (!target.serverId) return;
    // The same error handed over again replaces its earlier fix, settled or not.
    for (const fix of this.fixes)
      if (fix.watch.target.message === target.message && fix.watch.target.serverId === target.serverId)
        clearTimeout(fix.rerunTimer);
    this.fixes = this.fixes.filter(
      (fix) => !(fix.watch.target.message === target.message && fix.watch.target.serverId === target.serverId),
    );
    this.fixes.push({
      id: this.nextId++,
      watch: new InvestigationWatch(target, Date.now(), this.newestId()),
      agent,
      files: new Set(),
    });
    const active = this.fixes.filter((fix) => !fix.outcome);
    if (active.length > MAX_WATCHES) {
      clearTimeout(active[0].rerunTimer);
      this.fixes = this.fixes.filter((fix) => fix !== active[0]);
    }
    this.changed();
  }

  private newestId(): number {
    return this.sources.store.newestFirst().next().value?.id ?? 0;
  }

  private isConnected(agent: 'claude' | 'codex'): boolean {
    return (this.sources.connected ?? agentsWithSkills)().includes(NAMES[agent]);
  }

  private async chooseAgent(what: string): Promise<InvestigateAgent | undefined> {
    const agents = this.agents();
    if (agents.length === 1) return agents[0];
    const picked = await vscode.window.showQuickPick(
      agents.map((agent) => ({
        label: NAMES[agent],
        description:
          agent === 'copilot'
            ? 'Opens chat in agent mode'
            : agent === 'copy'
              ? 'For the agent in this editor or another tool'
              : !this.isConnected(agent)
                ? 'Connects it to Logline, then opens a new session'
                : hasSessionExtension(agent)
                  ? 'Opens a new session'
                  : 'Starts it in a terminal',
        agent,
      })),
      what === 'the error'
        ? { title: 'Fix with', placeHolder: 'Choose the agent to hand this error to' }
        : { title: 'Ask', placeHolder: `Choose the agent to hand ${what} to` },
    );
    return picked?.agent;
  }

  // From the Command Palette: choose one of the error groups in the retained logs.
  private async pickError(): Promise<InvestigateAgent | undefined> {
    const groups = groupErrors(this.sources.store.all().filter((event) => !fromAgentSession(event))).slice(0, 30);
    if (!groups.length) {
      void vscode.window.showInformationMessage('Logline: No errors in the retained logs to fix.');
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(
      groups.map((group) => ({
        label: shortMessage(group.message, 100),
        description: `${group.count.toLocaleString()}×${group.location ? ` · ${group.location}` : ''}`,
        group,
      })),
      { title: 'Fix an error', placeHolder: 'Choose the error to hand to an agent' },
    );
    if (!picked) return undefined;
    const { group } = picked;
    return this.investigate(
      {
        message: group.message,
        eventId: group.sampleIds[group.sampleIds.length - 1],
        query: group.query,
        count: group.count,
        location: group.location,
      },
      undefined,
      'palette',
    );
  }
}

/** The runs events came from, once each, leaving out events with no source. */
function runsOf(events: readonly Pick<LogEvent, 'serverId' | 'sessionId'>[]): SharedRun[] {
  const runs = new Map<string, SharedRun>();
  for (const { serverId, sessionId = '*' } of events)
    if (serverId) runs.set(`${serverId}\0${sessionId}`, { sourceId: serverId, sessionId });
  return [...runs.values()];
}

/** The runs a share holds, by id. */
function sharedRunIds(status: AgentShareStatus): string[] {
  return status.sources.flatMap((source) => source.runs.map((run) => run.id));
}

function shortMessage(message: string, limit = 80): string {
  const line = message.split('\n')[0].trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

function isTarget(value: unknown): value is InvestigationTarget {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as InvestigationTarget).message === 'string' &&
    Number.isSafeInteger((value as InvestigationTarget).eventId)
  );
}
