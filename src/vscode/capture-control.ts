import * as vscode from 'vscode';
import type { AgentSessionCapture } from '../capture/agent-sessions';
import type { BrowserCapture } from '../capture/browser-capture';
import type { DebugCapture } from '../capture/debug-capture';
import type { FileFollower } from '../capture/file-follower';
import type { Ingestion } from '../capture/ingestion';
import type { PipeCapture } from '../capture/pipe-capture';
import type { ProcessRunner } from '../capture/process-runner';
import type { RemoteSource } from '../capture/remote-source';
import type { RuntimeState } from '../capture/runtime-state';
import type { SessionRegistry } from '../capture/session-registry';
import { fromAgentSession } from '../core/agents/agent-session';
import type { LogStore } from '../core/log-store';
import type { MetricStore } from '../core/otel/metrics';
import type { SpanStore } from '../core/otel/traces';
import type { SessionSummary } from '../core/types';
import type { AgentLogAccess } from './agent/agent-access';
import type { ProductionCompare } from './agent/production-compare';
import type { TaskLifecycle } from './tasks/lifecycle';

/** Every capture of the window, and what holds what they captured. */
export interface CaptureHost {
  readonly store: LogStore;
  readonly ingestion: Ingestion;
  readonly registry: SessionRegistry;
  readonly state: RuntimeState;
  readonly agentAccess: AgentLogAccess;
  readonly spans: SpanStore;
  readonly metrics: MetricStore;
  readonly compare: ProductionCompare;
  readonly runner: ProcessRunner;
  readonly tasks: TaskLifecycle;
  readonly files: FileFollower;
  readonly pipes: PipeCapture;
  readonly browser: BrowserCapture;
  readonly agentSessions: AgentSessionCapture;
  readonly debug: DebugCapture;
  readonly remote: RemoteSource;
  readonly markers?: { clear(): void };
  readonly alerts?: { clear(): void };
}

/** Stopping what the window captures, and clearing or removing its sources and runs with their logs. */
export class CaptureControl {
  constructor(
    private readonly host: CaptureHost,
    /** Whether the window is shutting down, so an answer given afterwards changes nothing. */
    private readonly disposing: () => boolean,
    /** A source was stopped by name, such as an agent's, whose offer then comes back. */
    private readonly sourceStopped: (serverId: string) => void,
  ) {}

  clear(): void {
    // A window sharing everything goes on with the same share; a share of chosen runs ends with its runs.
    this.host.agentAccess.cleared();
    // Agent sessions are a record of the agents' work, not of the app being debugged, so a clear keeps them.
    this.host.store.clearExcept(fromAgentSession);
    this.host.markers?.clear();
    this.host.alerts?.clear();
    this.host.ingestion.crashes.clear();
    this.host.spans.clear();
    this.host.metrics.clear();
    this.host.remote.clearResults();
    this.host.compare.unpin();
    this.host.registry.clearCompleted(fromAgentSession);
    // A clear must also remove a completed import's status. Active capture is
    // intentionally retained, so keep its truthful running state instead.
    this.host.state.reset(this.isRunning());
  }
  /**
   * Stop a source if it is running, then drop its logs and runs, like closing
   * a terminal. A saved server command stays in settings, so it can run again.
   */
  async removeSource(serverId: string): Promise<number> {
    if (!serverId) return 0;
    const label = this.host.store.serverLabel(serverId) ?? serverId;
    const belongsTo = (id: string) => id === serverId || id.startsWith(`${serverId}::`);
    const running = [...this.host.registry.records.values()].some(
      (record) => belongsTo(record.serverId) && record.status === 'running' && record.canStop === true,
    );
    // Removing a source that is running stops its process, which one key press should not do unasked.
    if (running) {
      const answer = await vscode.window.showWarningMessage(
        `Stop ${label} and remove its logs?`,
        {
          modal: true,
          detail: `${
            serverId.startsWith('pipe:') ? 'Its command goes on without Logline' : 'Its process is stopped'
          }, and its logs and runs leave the panel. This cannot be undone.`,
        },
        'Stop and Remove',
      );
      if (answer !== 'Stop and Remove' || this.disposing()) return 0;
    }
    this.stop(serverId);
    const removed = this.host.store.removeSource(serverId);
    // A run that is still capturing, such as OpenTelemetry, a terminal, or a process that is
    // shutting down, keeps adding logs under its record, so only finished runs are dropped. A
    // browser being closed adds nothing more (BrowserCapture stops ingesting once it is asked to
    // close), so its run goes now, not at a second press.
    for (const [id, record] of this.host.registry.records)
      if (
        belongsTo(record.serverId) &&
        record.status !== 'running' &&
        (record.status !== 'stopping' || record.sourceKind === 'browser')
      )
        this.host.registry.records.delete(id);
    this.host.agentAccess.forgetSource(serverId);
    this.host.state.status = `Removed ${label}${removed ? ` and its ${removed.toLocaleString()} log${removed === 1 ? '' : 's'}` : ''}`;
    // The view's rows and pages no longer line up with what is retained.
    this.host.state.invalidate();
    return removed;
  }
  /** Drop one finished run and its logs, such as a fetch no longer needed; a run still capturing stays. */
  removeRun(sessionId: string): number {
    const record = this.host.registry.records.get(sessionId);
    if (!record || record.status === 'running' || record.status === 'stopping') return 0;
    return this.removeRuns([record], record.command || record.taskName || record.server || 'the run');
  }

  /** Drop every finished run of a source, and of its containers, with their logs; running runs stay. */
  removeFinishedRuns(serverId: string): number {
    const belongsTo = (id: string) => id === serverId || id.startsWith(`${serverId}::`);
    const finished = [...this.host.registry.records.values()].filter(
      (record) => belongsTo(record.serverId) && record.status !== 'running' && record.status !== 'stopping',
    );
    if (!finished.length) return 0;
    const label = this.host.store.serverLabel(serverId) ?? finished[0].server ?? serverId;
    return this.removeRuns(
      finished,
      `${finished.length.toLocaleString()} finished run${finished.length === 1 ? '' : 's'} of ${label}`,
    );
  }

  private removeRuns(records: SessionSummary[], name: string): number {
    const removed = this.host.store.removeSessions(new Set(records.map((record) => record.id)));
    for (const record of records) {
      this.host.registry.records.delete(record.id);
      this.host.remote.forgetRun(record.id);
      // A removed agent session leaves the Agents view and the usage counts, as a clear never takes it.
      this.host.agentSessions.forgetRun(record.id);
    }
    this.host.state.status = `Removed ${name}${removed ? ` and ${records.length === 1 ? 'its' : 'their'} ${removed.toLocaleString()} log${removed === 1 ? '' : 's'}` : ''}`;
    this.host.state.invalidate();
    return removed;
  }
  /** Whether anything is capturing: a process, a task, a followed file, a pipe, a connection, or the browser. */
  isRunning(): boolean {
    return (
      this.host.runner.sessions.size > 0 ||
      this.host.tasks.executions.size > 0 ||
      this.host.files.active > 0 ||
      this.host.pipes.active > 0 ||
      this.host.remote.active > 0 ||
      !!this.host.browser.active
    );
  }
  stop(serverId?: string, sessionId?: string): void {
    if (sessionId) {
      const record = this.host.registry.records.get(sessionId);
      if (
        !record ||
        record.status !== 'running' ||
        record.canStop !== true ||
        (serverId && record.serverId !== serverId)
      )
        return;
      this.host.runner.stopSessionById(sessionId);
      this.host.tasks.stopSessionById(sessionId);
      this.host.files.stopSessionById(sessionId);
      this.host.pipes.stopSessionById(sessionId);
      this.host.browser.stopSessionById(sessionId);
      this.host.agentSessions.stopSessionById(sessionId);
      this.host.debug.stopSessionById(sessionId);
      this.host.remote.stopSessionById(sessionId);
      return;
    }
    // Stop all leaves debug sessions alone: VS Code owns them, so only an
    // explicit source or run selection asks to end one.
    if (serverId) {
      this.host.runner.stopServer(serverId);
      this.host.files.stopServer(serverId);
      this.host.pipes.stopServer(serverId);
      this.host.browser.stopServer(serverId);
      this.host.agentSessions.stopServer(serverId);
      this.sourceStopped(serverId);
      this.host.debug.stopServer(serverId);
      this.host.remote.stopServer(serverId);
    } else {
      this.host.runner.stop();
      this.host.files.stop();
      this.host.pipes.stop();
      this.host.browser.stop();
      this.host.remote.stop();
    }
    this.host.tasks.stop(serverId);
  }
}
