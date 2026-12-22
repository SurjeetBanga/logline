import * as vscode from 'vscode';
import type { AgentSessionCapture } from '../capture/agent-sessions';
import type { Ingestion } from '../capture/ingestion';
import type { OtlpReceiver } from '../capture/otlp-receiver';
import type { SessionRegistry } from '../capture/session-registry';
import { sourceMaps } from '../core/errors/source-maps';
import type { LogStore } from '../core/log-store';
import type { SessionSummary } from '../core/types';
import { CONNECTION_TYPES, shellVariant } from '../core/usage-events';
import { shellKind } from './agent/agent-setup';
import type { ConnectionManager } from './connections/connections';
import type { LogLens } from './editor/log-lens';
import type { RuntimeErrors } from './editor/runtime-errors';
import type { LogTransfer } from './log-transfer';
import type { OtelIntegration } from './otel-integration';
import type { TerminalCapture } from './terminal-capture';
import type { Usage } from './usage';

/** The services that count their own failures and timings. */
export interface CountingServices {
  readonly connections: ConnectionManager;
  readonly transfer: LogTransfer;
  readonly otel: OtelIntegration;
  readonly terminalCapture: TerminalCapture;
}

/** Give each service what it counts with, or with no usage take it away. */
export function attachUsage(services: CountingServices, usage: Usage | undefined): void {
  services.connections.usage = usage;
  services.transfer.imported =
    usage && ((ms, events, formats) => usage.record('perf', { op: 'import', ms, events, formats }));
  services.transfer.failed =
    usage && ((area) => usage.record('error', { area, code: area === 'export' ? 'write_failed' : 'read_failed' }));
  if (services.transfer.session) services.transfer.session.saved = usage && (() => usage.record('exported_session'));
  services.otel.failed = usage && (() => usage.record('error', { area: 'otlp', code: 'start_failed' }));
  services.terminalCapture.streamFailed =
    usage && (() => usage.record('error', { area: 'capture', code: 'stream_failed' }));
  services.terminalCapture.checked =
    usage &&
    ((integrated, shell, late) => {
      const path = shell ?? vscode.env.shell;
      const setting = vscode.workspace.getConfiguration?.('terminal.integrated')?.get?.('shellIntegration.enabled');
      usage.terminalChecked(shellKind(path), integrated, {
        variant: shellVariant(path),
        ...(late ? { late: true } : {}),
        // Turned off in settings is a cause the Status panel can name; left alone it is on.
        ...(integrated ? {} : { settingOff: setting === false }),
      });
    });
}

/** What a session summary reads from the rest of Logline when it is sent. */
export interface UsageSummarySource {
  eventsCaptured(): number;
  sources(): number;
  memoryMb(): number;
  trimmed(): boolean;
  connections(): Record<string, number>;
  /** Runtime errors and test failures marked in the editor now. */
  runtimeErrors?(): number;
  /** Agent sessions read, and which agents they came from. */
  agentSessions?(): { sessions: number; agents: string[] };
  /** Terminal commands captured, run while capture was off, or with no stream to read; terminals without integration. */
  terminal?(): { captured: number; uncaptured: number; unreadable: number; unintegrated: number; late: number };
  /** Log statements showing their latest value at the end of their line now. */
  inlineValues?(): number;
  /** Whether terminal capture is on only because nobody set it. */
  captureDefault?(): boolean;
  /** Events dropped to stay within limits, and events cut short. */
  discarded?(): number;
  truncated?(): number;
  /** How the newest retained events parsed, as percentages; nothing when there are none. */
  quality?(): { json: number; unclassified: number; multiline: number } | undefined;
  /** How many plain-text lines each format read. */
  lineFormats?(): Record<string, number>;
  /** Compiled files whose source map placed a stack frame. */
  sourceMapsUsed?(): number;
  /** The protocols the OpenTelemetry receiver took telemetry over. */
  otlpProtocols?(): string[];
}

/** What a usage summary reads from the window; the lens and runtime errors are attached at activation. */
export interface SummaryHost {
  readonly terminalCapture: TerminalCapture;
  readonly agentSessions: AgentSessionCapture;
  readonly store: LogStore;
  readonly ingestion: Ingestion;
  readonly otlp: OtlpReceiver;
  readonly registry: SessionRegistry;
  readonly connections: ConnectionManager;
  readonly lens?: LogLens;
  readonly runtimeErrors?: RuntimeErrors;
  /** Whether terminal capture is on only because nobody set it. */
  captureByDefault(): boolean;
}

/** What a usage summary reads when it is sent: sizes and counts only. */
export function usageSummary(host: SummaryHost): UsageSummarySource {
  return {
    captureDefault: () => host.terminalCapture.isEnabled && host.captureByDefault(),
    terminal: () => ({ ...host.terminalCapture.counts }),
    inlineValues: () => host.lens?.inlineValuesShown ?? 0,
    runtimeErrors: () => host.runtimeErrors?.marked ?? 0,
    agentSessions: () => host.agentSessions.summary(),
    eventsCaptured: () => host.store.captured,
    sources: () =>
      new Set(
        [...host.registry.records.values()]
          .filter((record) => record.sourceKind !== 'import')
          .map((record) => record.serverId),
      ).size,
    memoryMb: () => host.store.bytes / (1024 * 1024),
    trimmed: () => host.store.discarded > 0,
    discarded: () => host.store.discarded,
    truncated: () => host.store.stats().truncated,
    quality: () => {
      const { events } = host.store.page({ full: true });
      if (!events.length) return undefined;
      const percent = (test: (event: (typeof events)[number]) => boolean) =>
        (events.filter(test).length * 100) / events.length;
      return {
        json: percent((event) => event.isJson === true),
        unclassified: percent((event) => event.level === 'unclassified'),
        multiline: percent((event) => event.raw?.includes('\n') === true),
      };
    },
    lineFormats: () => ({ ...host.ingestion.lineFormats }),
    sourceMapsUsed: () => sourceMaps.used,
    otlpProtocols: () => [...host.otlp.protocols],
    connections: () => {
      const counts: Record<string, number> = {};
      for (const connection of host.connections.list())
        if (CONNECTION_TYPES.includes(connection.type)) counts[connection.type] = (counts[connection.type] ?? 0) + 1;
      return counts;
    },
  };
}

/** What kind of capture a run is, as usage counts name it. */
export function captureKind(record: SessionSummary): string {
  switch (record.sourceKind) {
    case 'process':
    case undefined:
      if (record.serverId.startsWith('system:')) return 'system';
      if (record.serverId.startsWith('docker:')) return 'docker';
      if (record.serverId.startsWith('k8s:')) return 'kubernetes';
      if (record.serverId.startsWith('pipe:')) return 'pipe';
      return record.serverId.startsWith('compose:') ? 'compose' : 'command';
    case 'otel':
      return 'otlp';
    case 'remote':
      return 'connection';
    default:
      return record.sourceKind;
  }
}
