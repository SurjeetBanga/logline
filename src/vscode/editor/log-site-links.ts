import * as vscode from 'vscode';
import type { RuntimeState } from '../../capture/runtime-state';
import { eventLocation, type LogSiteIndex, type LogSiteTracker } from '../../core/code/log-sites';
import { extractExceptions } from '../../core/errors/exceptions';
import { testFailureFrames } from '../../core/errors/runtime-errors';
import { errorLine } from '../../core/investigation';
import { irregularSpace, isErrorEvent, normalizeMessage, templateQuery } from '../../core/log-analysis';
import type { SensitiveScanner, SourceSensitive } from '../../core/log-findings';
import type { LogStore } from '../../core/log-store';
import { getField } from '../../core/query/query';
import { fromSharedSession } from '../../core/shared-session';
import type { LogEvent } from '../../core/types';
import type { DetailLinks, DoctorAction, RowEvent } from '../../protocol/messages';
import type { InvestigateFrom, Investigator } from '../agent/investigate';
import type { Usage } from '../usage';
import type { LogBreakpoints } from './log-breakpoints';
import type { LogDoctor } from './log-doctor';
import type { LogLens } from './log-lens';
import { openSourceLocation } from './source-navigation';

/**
 * What the links read from the window when they are asked. The lens, doctor, breakpoints, and investigator are
 * attached at activation, and only in a VS Code host that supports them.
 */
export interface LogSiteHost {
  readonly store: LogStore;
  readonly state: RuntimeState;
  readonly logSites: LogSiteIndex;
  readonly siteTracker: LogSiteTracker;
  readonly sensitiveScanner: SensitiveScanner;
  readonly usage?: Usage;
  readonly lens?: LogLens;
  readonly doctor?: LogDoctor;
  readonly breakpoints?: LogBreakpoints;
  readonly investigator?: Investigator;
}

/**
 * From a captured event to the code: the log statement that wrote it, what the inspector and a table row show
 * about it, sensitive values no statement accounts for, and the doctor, breakpoint, and investigate actions.
 */
export class LogSiteLinks {
  private scannerBasis?: string;

  constructor(private readonly host: LogSiteHost) {}

  /** The statement that logged an event: a matching indexed site, else the location the event reports. */
  logSiteFor(event: LogEvent): { label: string; open(): Promise<void> } | undefined {
    const match = this.host.lens?.enabled ? this.host.logSites.match(event) : undefined;
    if (match)
      return { label: `${match.site.file}:${match.site.line}`, open: () => this.host.lens!.openSite(match.site) };
    const location = eventLocation(event);
    if (!location) return undefined;
    const name = location.file.replace(/\\/g, '/');
    return {
      label: `${name.slice(name.lastIndexOf('/') + 1)}:${location.line}`,
      open: () => openSourceLocation(location, 'Choose log statement'),
    };
  }
  detailLinks(event: LogEvent): DetailLinks {
    const traceId = getField(event, 'traceId');
    const site = this.logSiteFor(event)?.label;
    const siteId = this.siteIdOf(event);
    const findings = siteId
      ? this.host.doctor?.findingsFor(siteId).map((finding) => ({
          siteId,
          code: finding.code,
          severity: finding.severity,
          message: finding.message,
          file: finding.site.file,
          line: finding.site.line,
        }))
      : undefined;
    const crash = this.host.store.attachedCrash(event.id);
    const error = event.attachedTo === undefined ? undefined : this.host.store.find(event.attachedTo);
    return {
      ...(site ? { site } : {}),
      ...(typeof traceId === 'string' && traceId ? { traceId } : {}),
      ...(findings?.length ? { findings } : {}),
      ...(crash ? { crash: { id: crash.id, message: crash.message ?? '', exceptions: extractExceptions(crash) } } : {}),
      ...(error ? { attachedTo: { id: error.id, message: error.message ?? '' } } : {}),
      ...(isErrorEvent(event) ? { error: true } : {}),
    };
  }
  /**
   * Scan new output for sensitive values that no statement reports. With log
   * lenses on, only events the lens has attributed are scanned, and those it
   * matched to a statement are left to that statement's finding.
   */
  unclaimedSensitive(): { findings: SourceSensitive[]; version: number; more: boolean } {
    const lens = this.host.lens?.enabled ?? false;
    const basis = `${this.host.state.generation}:${lens}:${lens ? this.host.siteTracker.generation : ''}`;
    if (basis !== this.scannerBasis) {
      this.scannerBasis = basis;
      this.host.sensitiveScanner.reset();
    }
    const tracker = this.host.siteTracker;
    const limit = lens ? tracker.watermark : Infinity;
    const store = this.host.store;
    const scanner = this.host.sensitiveScanner;
    // A bounded pass keeps a rescan of a full store from blocking the extension host.
    let budget = 10000;
    let more = false;
    scanner.scan(
      (function* () {
        for (const event of store.eventsAfter(scanner.watermark)) {
          if (event.id > limit) return;
          if (!budget--) {
            more = true;
            return;
          }
          yield event;
        }
      })(),
      (event) => fromSharedSession(event) || (lens && typeof tracker.siteOf(event.id) === 'string'),
    );
    scanner.evict(store.eventsAfter(0).next().value?.id ?? Infinity);
    return { findings: scanner.findings, version: scanner.version, more };
  }
  /** What a table row shows about its log statement, without matching anything the lens already counted. */
  rowLinks(event: LogEvent): Pick<RowEvent, 'site' | 'finding'> {
    const siteId = this.siteIdOf(event);
    const [worst] = siteId ? (this.host.doctor?.findingsFor(siteId) ?? []) : [];
    return {
      ...(siteId || eventLocation(event) ? { site: true } : {}),
      ...(worst ? { finding: { severity: worst.severity, message: worst.message } } : {}),
    };
  }
  private siteIdOf(event: LogEvent): string | undefined {
    if (!this.host.lens?.enabled) return undefined;
    // The lens does not count a shared session's events, so theirs are matched as they are shown.
    if (fromSharedSession(event)) return this.host.logSites.match(event)?.site.id;
    const counted = this.host.siteTracker.siteOf(event.id);
    // Events newer than the last lens refresh are matched directly.
    if (counted === undefined)
      return event.id > this.host.siteTracker.watermark ? this.host.logSites.match(event)?.site.id : undefined;
    return counted ?? undefined;
  }
  async openLogSite(id: number): Promise<void> {
    const event = this.host.store.find(id);
    if (!event) {
      void vscode.window.showInformationMessage('This event has been discarded from retained history.');
      return;
    }
    const site = this.logSiteFor(event);
    if (site) await site.open();
    else
      void vscode.window.showInformationMessage(
        'Logline could not find the log statement for this event in the workspace.',
      );
  }
  async doctorAction(action: DoctorAction, siteId?: string): Promise<void> {
    if (!this.host.doctor) {
      void vscode.window.showInformationMessage('Log doctor needs a VS Code host with diagnostics support.');
      return;
    }
    this.host.usage?.record('doctor_action', { action });
    this.host.usage?.milestone('first_doctor_action');
    await this.host.doctor.act(action, siteId);
  }
  async breakOnEvent(id: number): Promise<void> {
    if (!this.host.breakpoints) {
      void vscode.window.showInformationMessage('Log breakpoints need a VS Code host with debugging support.');
      return;
    }
    await this.host.breakpoints.breakOnEvent(id);
  }
  async breakOnQuery(query: string, levels: string[]): Promise<void> {
    if (!this.host.breakpoints) {
      void vscode.window.showInformationMessage('Log breakpoints need a VS Code host with debugging support.');
      return;
    }
    await this.host.breakpoints.breakOnMatchingLogs(query, levels);
  }
  /** Investigate the error an event shows, from the Logs panel. */
  async investigateEvent(id: number, query?: string, from: InvestigateFrom = 'inspector'): Promise<void> {
    const event = this.host.store.find(id);
    if (!event || !this.host.investigator) return;
    const message = errorLine(event);
    const site = this.host.lens?.enabled ? this.host.logSites.match(event)?.site : undefined;
    // A test that failed in CI carries where it failed and where it is written.
    const failure = testFailureFrames(event);
    const place =
      failure && event.fields?.file
        ? `${event.fields.file}${event.fields.line ? `:${event.fields.line}` : ''}`
        : undefined;
    await this.host.investigator.investigate(
      {
        message,
        eventId: id,
        // The search Analyze gives a group of this message alone, so its later occurrences are found though their ids
        // differ. A group keyed by its stack may also hold other messages, which Analyze's search adds.
        query:
          query ??
          (failure
            ? `kind:test-failure test:${JSON.stringify(failure.test)}`
            : templateQuery(normalizeMessage(message), irregularSpace(message))),
        location: place ?? (site ? `${site.file}:${site.line}` : undefined),
        serverId: event.serverId,
        ...(failure?.ci ? { ci: failure.ci } : {}),
      },
      undefined,
      from,
    );
  }
}
