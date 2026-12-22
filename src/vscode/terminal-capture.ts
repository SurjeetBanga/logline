import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import type { Settings } from '../core/settings';
import type { SessionSummary } from '../core/types';
import type { Ingestion } from '../capture/ingestion';
import { LinePipeline, linePipelineOptions } from '../capture/line-pipeline';
import type { ContainerTag } from '../core/container-prefix';
import { TerminalNormalizer } from '../capture/terminal-normalizer';
import type { RuntimeState } from '../capture/runtime-state';
import type { SessionRegistry } from '../capture/session-registry';
import type { IntegrationCause } from '../core/integration-cause';
import type { ShellFamily } from '../core/shell-integration';
import { shellKind } from './agent/agent-setup';
import { terminalShell } from './integration-diagnosis';

type TerminalLike = Pick<vscode.Terminal, 'name'> & {
  shellIntegration?: vscode.TerminalShellIntegration;
  exitStatus?: { code: number | undefined };
  state?: { shell?: string };
  creationOptions?: { shellPath?: string; shellArgs?: readonly string[] | string; pty?: unknown };
};
type ExecutionLike = Pick<vscode.TerminalShellExecution, 'commandLine' | 'cwd' | 'read'>;
/** What terminal capture is doing, for the status bar and the empty Logs panel. */
export interface TerminalCaptureStatus {
  state: 'off' | 'waiting' | 'capturing' | 'attention';
  detail: string;
  active: number;
  failed: number;
  /** How many open terminals have no shell integration, and the shell of the first: none when every one can be read. */
  unreadable?: number;
  shell?: ShellFamily;
  /** That shell can be opened in a form Logline reads. */
  fixable?: boolean;
  /** Why the first of them cannot be read, once that is found; its PowerShell's version, and whether its profile runs. */
  cause?: IntegrationCause;
  version?: string;
  profileRuns?: boolean;
}
type CaptureContext = {
  record: SessionSummary;
  terminalId: string;
  accepting: boolean;
  joiner?: LinePipeline;
  streamDone: boolean;
  streamFailed: boolean;
  endSeen: boolean;
};

/** How long a terminal gets to bring up shell integration before it is judged. */
export const INTEGRATION_WAIT_MS = 10_000;

/** Captures externally owned terminal commands without ever stopping them. */
export class TerminalCapture {
  /**
   * Told whether a terminal brought up shell integration: without it, its commands cannot be captured. Told again,
   * with `late`, when a terminal judged without it brings it up after all.
   */
  checked?: (integrated: boolean, shell: string | undefined, late?: boolean) => void;
  /** Told the command line of a command that started while capture was off, so capture can be offered. */
  uncaptured?: (commandLine: string) => void;
  /** Told the command line of each command whose output capture started reading. */
  captured?: (commandLine: string) => void;
  /** Whether a command's output reaches the Logs another way, so that reading the terminal would show it twice. */
  elsewhere?: (commandLine: string, cwd: string | undefined) => boolean;
  /** Told when a terminal's output stream failed while it was being captured. */
  streamFailed?: () => void;
  /** Told when a terminal did not bring up shell integration, so the user can learn why nothing is captured. */
  noIntegration?: (shell: string | undefined, terminal: TerminalLike) => void;
  /** Why a terminal without shell integration cannot be read, once that is found. */
  cause?: (terminal: object) => { cause: IntegrationCause; version?: string; profileRuns?: boolean } | undefined;
  /** Whether a terminal of this shell can be opened in a form Logline reads, offered beside the reason it cannot. */
  fixable?: (shell: ShellFamily) => boolean;
  /** Capture was turned on or off, by a toggle or the setting. */
  enabledChanged?: (enabled: boolean) => void;
  /**
   * For usage counts: commands captured, run while capture was off, and with no stream to read; and terminals
   * that never brought up shell integration, whose commands capture cannot see at all, and of those, how many brought
   * it up late.
   */
  readonly counts = { captured: 0, uncaptured: 0, unreadable: 0, unintegrated: 0, late: 0 };
  /** Open terminals judged without shell integration, until one runs a command through it or closes. */
  private readonly unintegrated = new Set<object>();
  private readonly judged = new WeakSet<object>();
  private readonly checks = new Set<ReturnType<typeof setTimeout>>();
  private enabled = false;
  /** Whether this window's capture was set apart from the setting, which then reads the other way. */
  private apart = false;
  private disposed = false;
  private readonly ignored = new Set<object>();
  private readonly terminalIds = new WeakMap<object, string>();
  private readonly executions = new WeakMap<object, CaptureContext>();
  private readonly active = new Set<CaptureContext>();
  private readonly terminals = new Map<string, { terminal: object; label: string }>();
  private readonly ignoredSourceIds = new Set<string>();
  private readonly disposables: vscode.Disposable[] = [];
  private nextTerminal = 1;

  constructor(
    private readonly config: Settings,
    private readonly ingestion: Ingestion,
    private readonly registry: SessionRegistry,
    private readonly state: RuntimeState,
  ) {
    this.enabled = config.get('captureTerminals', false);
    this.state.status = this.enabled ? 'Ready for the next supported terminal command' : 'Terminal capture is off';
    const windowApi = vscode.window as unknown as Record<string, unknown>;
    for (const terminal of vscode.window.terminals ?? []) this.rememberTerminal(terminal as TerminalLike);
    const open = windowApi.onDidOpenTerminal as
      ((listener: (terminal: unknown) => void) => vscode.Disposable) | undefined;
    if (open) this.disposables.push(open((terminal) => this.rememberTerminal(terminal as TerminalLike)));
    const start = windowApi.onDidStartTerminalShellExecution as
      ((listener: (event: unknown) => void) => vscode.Disposable) | undefined;
    if (start)
      this.disposables.push(
        start((event) =>
          this.onStart(event as { terminal: TerminalLike; execution: ExecutionLike; shellIntegration?: unknown }),
        ),
      );
    const end = windowApi.onDidEndTerminalShellExecution as
      ((listener: (event: unknown) => void) => vscode.Disposable) | undefined;
    if (end)
      this.disposables.push(
        end((event) => this.onEnd(event as { terminal: TerminalLike; execution: ExecutionLike; exitCode?: number })),
      );
    // A slow profile can bring shell integration up after the terminal was judged: it can be read after all.
    const integrated = windowApi.onDidChangeTerminalShellIntegration as
      ((listener: (event: { terminal: TerminalLike }) => void) => vscode.Disposable) | undefined;
    if (integrated) this.disposables.push(integrated((event) => this.integratedLate(event?.terminal)));
    const close = windowApi.onDidCloseTerminal as
      ((listener: (terminal: TerminalLike) => void) => vscode.Disposable) | undefined;
    if (close)
      this.disposables.push(
        close((terminal) => {
          const id = this.terminalIds.get(terminal as object);
          if (id) {
            for (const context of this.active) {
              if (context.terminalId === id) this.markTerminalClosed(context, terminal.exitStatus?.code);
            }
            this.terminals.delete(id);
            this.ignoredSourceIds.delete(id);
          }
          this.ignored.delete(terminal as object);
          this.unintegrated.delete(terminal as object);
          this.pruneStale();
          this.state.notify();
        }),
      );
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  /** The first open terminal judged without shell integration, which the empty Logs panel speaks of. */
  firstUnreadable(): object | undefined {
    return [...this.unintegrated].find((terminal) => !this.ignored.has(terminal));
  }

  /** Something the status reads changed outside capture, such as the cause of an unreadable terminal being found. */
  changed(): void {
    this.state.notify();
  }

  /** Run a command again in the open terminal a captured run came from; false when it is closed. */
  runAgain(serverId: string, command: string): boolean {
    // The command comes from a test-failure event, whose fields any captured JSON line can set. Only a command
    // this terminal itself ran is sent, so a line a program or a web page prints cannot choose what runs.
    const typed = command.trim();
    const ran = [...this.registry.records.values()].some(
      (record) => record.serverId === serverId && record.sourceKind === 'terminal' && record.command?.trim() === typed,
    );
    if (!ran || !typed || /[\u0000-\u001f\u007f]/.test(typed)) return false;
    const terminal = this.terminals.get(serverId)?.terminal as
      { show?: (preserveFocus?: boolean) => void; sendText?: (text: string, addNewLine?: boolean) => void } | undefined;
    if (!terminal?.sendText) return false;
    terminal.show?.(true);
    terminal.sendText(typed, true);
    return true;
  }
  status(): TerminalCaptureStatus {
    const failed = [...this.registry.records.values()].filter(
      (record) =>
        record.sourceKind === 'terminal' &&
        (record.captureStatus === 'failed' || record.captureStatus === 'unavailable'),
    ).length;
    const active = [...this.active].filter((context) => context.accepting).length;
    if (!this.enabled) return { state: 'off', detail: 'Terminal capture is off', active, failed };
    // Terminals whose shell integration never started: the empty Logs panel says so, whatever else is going on.
    const blind = [...this.unintegrated].filter((terminal) => !this.ignored.has(terminal)) as TerminalLike[];
    const shell = blind.length ? (shellKind(terminalShell(blind[0], vscode.env?.shell)) as ShellFamily) : undefined;
    const found = blind.length ? this.cause?.(blind[0]) : undefined;
    const unreadable = shell
      ? {
          unreadable: blind.length,
          shell,
          ...(this.fixable?.(shell) ? { fixable: true } : {}),
          ...(found ? { cause: found.cause } : {}),
          ...(found?.version ? { version: found.version } : {}),
          ...(found?.profileRuns === false ? { profileRuns: false } : {}),
        }
      : {};
    if (failed)
      return {
        state: 'attention',
        detail: `${failed} terminal capture${failed === 1 ? '' : 's'} failed`,
        active,
        failed,
        ...unreadable,
      };
    if (active)
      return {
        state: 'capturing',
        detail: `Capturing ${active} terminal command${active === 1 ? '' : 's'}`,
        active,
        failed,
        ...unreadable,
      };
    if (blind.length)
      return {
        state: 'attention',
        detail: `${blind.length === 1 ? '1 terminal has' : `${blind.length} terminals have`} no shell integration, so ${blind.length === 1 ? 'its' : 'their'} commands cannot be captured. Use Run Command, or a shell with shell integration.`,
        active,
        failed,
        ...unreadable,
      };
    return { state: 'waiting', detail: 'Ready for the next supported terminal command', active, failed };
  }
  /** The setting was read again. A window set apart from it keeps its choice until the setting comes to agree. */
  followSetting(value: boolean): void {
    if (this.apart && value !== this.enabled) return;
    this.setEnabled(value);
  }
  /** Turn capture on or off; `apart` when the setting does not hold this choice, so that it outlasts a reading of it. */
  setEnabled(value: boolean, apart = false): void {
    this.apart = apart;
    // Lines already received belong to the capture; release any held trace first.
    if (!value) for (const context of this.active) context.joiner?.flush();
    this.enabled = value;
    if (!value) {
      for (const context of this.active) this.interrupt(context, 'Capture disabled while the command was running.');
    }
    if (value) for (const terminal of vscode.window.terminals ?? []) this.checkIntegration(terminal as TerminalLike);
    this.state.status = value ? 'Ready for the next supported terminal command' : 'Terminal capture is off';
    this.enabledChanged?.(value);
    this.state.notify();
  }
  ignoreTerminal(terminal: object): void {
    this.ignored.add(terminal);
  }
  resetTerminalIgnore(terminal: object): void {
    this.ignored.delete(terminal);
    const id = this.terminalIds.get(terminal);
    if (id) this.ignoredSourceIds.delete(id);
  }
  availableTerminals(): { id: string; label: string; ignored: boolean }[] {
    return [...this.terminals.entries()].map(([id, value]) => ({
      id,
      label: value.label,
      ignored: this.ignoredSourceIds.has(id) || this.ignored.has(value.terminal),
    }));
  }
  /** Remove completed terminal metadata once its final retained event is gone. */
  pruneStale(): boolean {
    let removed = false;
    for (const [id, record] of this.registry.records) {
      if (
        record.sourceKind !== 'terminal' ||
        record.status === 'running' ||
        record.status === 'stopping' ||
        record.captureStatus === 'streaming' ||
        record.captureStatus === 'failed' ||
        record.captureStatus === 'unavailable'
      )
        continue;
      if (this.ingestion.store.sessionEventCount(record.serverId, record.id) > 0) continue;
      this.registry.records.delete(id);
      removed = true;
    }
    return removed;
  }
  toggleSource(id: string): void {
    const terminal = this.terminals.get(id)?.terminal;
    const currentlyIgnored = this.ignoredSourceIds.has(id) || Boolean(terminal && this.ignored.has(terminal));
    if (currentlyIgnored) {
      this.ignoredSourceIds.delete(id);
      if (terminal) this.ignored.delete(terminal);
    } else this.ignoredSourceIds.add(id);
    for (const context of this.active)
      if (context.terminalId === id && !currentlyIgnored) this.interrupt(context, 'Terminal excluded from capture.');
    this.state.notify();
  }

  dispose(): void {
    for (const context of this.active) context.joiner?.flush();
    this.disposed = true;
    for (const context of this.active) this.interrupt(context, 'Logline was disposed before the stream ended.');
    for (const disposable of this.disposables) disposable.dispose();
    this.disposables.length = 0;
    for (const check of this.checks) clearTimeout(check);
    this.checks.clear();
  }

  private checkIntegration(terminal: TerminalLike): void {
    const object = terminal as object;
    if (!this.enabled || this.disposed || this.judged.has(object)) return;
    this.judged.add(object);
    // An extension's own terminal runs no shell, so it could never have the integration.
    if (terminal.creationOptions?.pty) return;
    const check = setTimeout(() => {
      this.checks.delete(check);
      if (!this.enabled || this.disposed || terminal.exitStatus || this.ignored.has(object)) return;
      const shell = terminalShell(terminal, vscode.env?.shell);
      this.checked?.(!!terminal.shellIntegration, shell);
      if (terminal.shellIntegration) return;
      this.counts.unintegrated++;
      this.unintegrated.add(object);
      this.state.notify();
      this.noIntegration?.(shell, terminal);
    }, INTEGRATION_WAIT_MS);
    check.unref?.();
    this.checks.add(check);
  }

  /** A terminal judged without shell integration brought it up after all. */
  private integratedLate(terminal: TerminalLike | undefined): void {
    if (!terminal || !this.unintegrated.delete(terminal as object)) return;
    this.counts.late++;
    this.checked?.(true, terminalShell(terminal, vscode.env?.shell), true);
    this.state.notify();
  }

  private onStart(event: { terminal: TerminalLike; execution: ExecutionLike; shellIntegration?: unknown }): void {
    if (this.disposed || !event?.terminal || !event.execution) return;
    const terminal = event.terminal as object;
    // A command reported through shell integration shows the terminal has it after all.
    this.integratedLate(event.terminal);
    if (this.elsewhere?.(event.execution.commandLine?.value ?? '', event.execution.cwd?.fsPath)) return;
    if (!this.enabled) {
      // Nothing to offer for a terminal someone excluded, or one an extension writes itself, as a Logline task does.
      const known = this.terminalIds.get(terminal);
      const excluded = this.ignored.has(terminal) || (known !== undefined && this.ignoredSourceIds.has(known));
      const commandLine = event.execution.commandLine?.value;
      if (!excluded && !event.terminal.creationOptions?.pty) {
        this.counts.uncaptured++;
        if (commandLine) this.uncaptured?.(commandLine);
      }
      return;
    }
    if (this.ignored.has(terminal)) return;
    const id = this.rememberTerminal(event.terminal);
    const command = event.execution.commandLine?.value ?? '';
    const cwd = event.execution.cwd?.fsPath;
    const label = `${event.terminal.name || 'Terminal'} · ${id}`;
    this.terminals.set(id, { terminal, label });
    if (this.ignoredSourceIds.has(id)) return;
    const record: SessionSummary = {
      id: randomBytes(8).toString('hex'),
      serverId: id,
      server: label,
      status: 'running',
      startedAt: Date.now(),
      events: 0,
      sourceKind: 'terminal',
      owned: false,
      canStop: false,
      captureComplete: false,
      captureStatus: 'streaming',
      command,
      cwd,
      taskState: 'running',
    };
    this.registry.records.set(record.id, record);
    const context: CaptureContext = {
      record,
      terminalId: id,
      accepting: true,
      streamDone: false,
      streamFailed: false,
      endSeen: false,
    };
    this.executions.set(event.execution as object, context);
    this.active.add(context);
    this.state.status = `Capturing ${label}`;
    this.state.notify();
    // Calling read synchronously here is required by VS Code: awaiting before
    // obtaining the stream can lose the first bytes written by the command.
    let stream: AsyncIterable<string> | undefined;
    try {
      stream = event.execution.read();
    } catch {
      stream = undefined;
    }
    if (!stream) {
      context.streamFailed = true;
      context.streamDone = true;
      record.captureStatus = 'unavailable';
      this.counts.unreadable++;
      record.captureReason = 'Shell integration did not expose a readable stream.';
      record.error = record.captureReason;
      this.active.delete(context);
      this.state.notify();
      return;
    }
    this.counts.captured++;
    this.captured?.(command);
    const limit = this.config.get('maxLineLength', 65536);
    const ingest = (text: string, truncated: boolean, container?: ContainerTag) => {
      if (!context.accepting || this.disposed || !this.enabled) return;
      const accepted = this.ingestion.accept(text, 'terminal', {
        serverId: id,
        server: label,
        sessionId: record.id,
        truncated,
        persist: this.config.get('persistLogs', false),
        container,
      });
      if (accepted) {
        record.events++;
        this.state.notify();
      }
    };
    const joiner = (context.joiner = new LinePipeline(ingest, linePipelineOptions(this.config, limit)));
    const normalizer = new TerminalNormalizer(({ text, truncated }) => joiner.write(text, truncated), limit);
    void this.consume(stream, normalizer, record, joiner);
  }

  private async consume(
    stream: AsyncIterable<string>,
    normalizer: TerminalNormalizer,
    record: SessionSummary,
    joiner?: LinePipeline,
  ): Promise<void> {
    const context = [...this.active].find((item) => item.record === record);
    if (!context) return;
    try {
      for await (const chunk of stream) {
        if (this.disposed) break;
        // Keep draining an externally owned terminal stream after capture is
        // disabled so the command can finish without backpressure. The line
        // callback itself rejects every chunk once accepting is false.
        if (context.accepting && this.enabled) normalizer.write(String(chunk));
      }
      context.streamDone = true;
    } catch (error) {
      context.streamFailed = true;
      if (context.accepting) this.streamFailed?.();
      record.captureStatus = context.accepting ? 'failed' : 'interrupted';
      record.captureReason = context.accepting
        ? `Terminal output stream failed: ${error instanceof Error ? error.message : String(error)}`
        : record.captureReason;
      record.error = record.captureReason;
    } finally {
      normalizer.end();
      joiner?.end();
      context.streamDone = true;
      if (context.streamFailed && context.accepting) record.captureStatus = 'failed';
      else if (!context.accepting || this.disposed) record.captureStatus = 'interrupted';
      else {
        record.captureStatus = 'complete';
        record.captureComplete = true;
      }
      if (record.captureStatus !== 'complete') record.captureComplete = false;
      if (!context.endSeen && (record.status === 'running' || record.status === 'stopping')) {
        record.status = 'exited';
        record.endedAt = Date.now();
        record.exitReason = 'terminal output stream ended';
        record.taskState = record.status;
      }
      this.active.delete(context);
      if (context.endSeen) this.registry.pruneSessionRegistry();
      this.pruneStale();
      if (
        !this.registry.sessionSummaries().some((item) => item.sourceKind === 'terminal' && item.status === 'running')
      ) {
        this.state.status =
          record.status === 'failed'
            ? `Terminal command failed: ${record.exitCode ?? 'unknown'}`
            : 'Terminal command exited';
      }
      this.state.notify();
    }
  }

  private onEnd(event: { terminal: TerminalLike; execution: ExecutionLike; exitCode?: number }): void {
    const context = this.executions.get(event.execution as object);
    if (!context) return;
    const record = context.record;
    context.endSeen = true;
    record.status = event.exitCode === undefined ? 'exited' : event.exitCode === 0 ? 'exited' : 'failed';
    record.exitCode = event.exitCode;
    record.endedAt = Date.now();
    record.exitReason = event.exitCode === undefined ? 'exit code unknown' : `exit code ${event.exitCode}`;
    record.taskState = record.status;
    if (record.captureStatus !== 'unavailable' && context.streamFailed && context.accepting)
      record.captureStatus = 'failed';
    else if (!context.streamDone) record.captureStatus = context.accepting ? 'streaming' : 'interrupted';
    if (context.streamDone) this.registry.pruneSessionRegistry();
    if (context.streamDone) this.pruneStale();
    if (!this.registry.sessionSummaries().some((item) => item.sourceKind === 'terminal' && item.status === 'running')) {
      this.state.status =
        event.exitCode === 0 ? 'Terminal command exited' : `Terminal command failed: ${event.exitCode ?? 'unknown'}`;
    }
    this.state.notify();
  }

  private markTerminalClosed(context: CaptureContext, exitCode: number | undefined): void {
    if (context.endSeen || (context.record.status !== 'running' && context.record.status !== 'stopping')) return;
    context.endSeen = true;
    const record = context.record;
    record.status = exitCode === undefined ? 'exited' : exitCode === 0 ? 'exited' : 'failed';
    record.exitCode = exitCode;
    record.endedAt = Date.now();
    record.exitReason = exitCode === undefined ? 'terminal closed' : `exit code ${exitCode}`;
    record.taskState = record.status;
  }

  private interrupt(context: CaptureContext, reason: string): void {
    if (!context.accepting) return;
    context.joiner?.flush();
    context.accepting = false;
    context.record.captureStatus = 'interrupted';
    context.record.captureComplete = false;
    context.record.captureReason = reason;
  }

  private rememberTerminal(terminal: TerminalLike): string {
    const object = terminal as object;
    const existing = this.terminalIds.get(object);
    const id = existing ?? `terminal-${randomBytes(5).toString('hex')}-${this.nextTerminal++}`;
    this.terminalIds.set(object, id);
    this.terminals.set(id, { terminal: object, label: `${terminal.name || 'Terminal'} · ${id}` });
    this.checkIntegration(terminal);
    return id;
  }
}
