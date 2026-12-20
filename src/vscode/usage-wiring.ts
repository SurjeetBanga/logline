import * as vscode from 'vscode';
import type { AgentSessionCapture } from '../capture/agent-sessions';
import type { SessionRegistry } from '../capture/session-registry';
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
import type { Usage, UsageSummarySource } from './usage';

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
  services.transfer.imported = usage && ((ms, events) => usage.record('perf', { op: 'import', ms, events }));
  services.transfer.failed =
    usage && ((area) => usage.record('error', { area, code: area === 'export' ? 'write_failed' : 'read_failed' }));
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

/** What a usage summary reads from the window; the lens and runtime errors are attached at activation. */
export interface SummaryHost {
  readonly terminalCapture: TerminalCapture;
  readonly agentSessions: AgentSessionCapture;
  readonly store: LogStore;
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
    eventsCaptured: () => host.store.total,
    sources: () => new Set([...host.registry.records.values()].map((record) => record.serverId)).size,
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
      return record.serverId.startsWith('compose:') ? 'compose' : 'command';
    case 'otel':
      return 'otlp';
    case 'remote':
      return 'connection';
    default:
      return record.sourceKind;
  }
}
