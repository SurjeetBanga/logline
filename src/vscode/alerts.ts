import * as vscode from 'vscode';
import type { SessionRegistry } from '../capture/session-registry';
import { alertName, readAlerts, type AlertRule } from '../core/alert-rules';
import { alertDetail, AlertMonitor, alertText, type FiringAlert } from '../core/alerts';
import type { LogStore } from '../core/log-store';
import type { Settings } from '../core/settings';
import type { ParserProblem } from '../core/text-parsers';
import type { ServerConfig } from '../core/types';
import type { OverviewAlert } from '../protocol/overview';
import { askAlert, type AlertSource } from './alert-form';
import { changeRule, saveRule, type RuleSaved } from './rule-settings';
import { STATUS_POLL_MS } from './status/capture-status';
import { reportProblems } from './text-parsers';

/** What the alerts read of the window, and how they open the logs behind one. */
export interface AlertsHost {
  readonly store: LogStore;
  readonly registry: SessionRegistry;
  readonly config: Settings;
  readonly ingestion: { readonly sequence: number };
  readonly notifications: { notify(): void };
  showSource(sourceId: string, runId?: string, query?: string, name?: string): Promise<void>;
  showQuery(query: string, view?: 'analysis', name?: string): Promise<void>;
}

/**
 * The alerts of `logline.alerts`: measured every two seconds from the logs that arrived since the last look, so the
 * capture path is never touched. One that fires shows on the status bar item and in Needs attention until it
 * recovers; nothing is announced in a notification.
 */
export class Alerts implements vscode.Disposable {
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly monitor: AlertMonitor;
  private rules: AlertRule[] = [];
  /** The id of the newest log read. */
  private watermark = 0;
  /** The names of the alerts that fired at the last look, as JSON. */
  private shown = '[]';
  /** The problems last reported, so a change to another alert does not report them again. */
  private reported = '';

  constructor(
    private readonly host: AlertsHost,
    now: () => number = Date.now,
    private readonly report = (problems: readonly ParserProblem[]) =>
      reportProblems(problems, 'alert', 'logline.alerts'),
  ) {
    this.monitor = new AlertMonitor({
      now,
      running: (id) => host.registry.records.get(id)?.status === 'running',
      changeScope: host.store.changeScope,
    });
    this.apply();
    this.timer = setInterval(() => this.refresh(), STATUS_POLL_MS);
    this.timer.unref?.();
  }

  /** Measure the alerts the setting gives from now on; one that cannot be used is reported. */
  apply(): void {
    const { rules, problems } = readAlerts(this.host.config.get<unknown>('alerts', []));
    // Logs that came while there was no alert are not new to the first one.
    if (!this.monitor.active) this.watermark = this.host.ingestion.sequence;
    this.rules = rules;
    this.monitor.setRules(rules);
    this.changed();
    const problem = JSON.stringify(problems);
    if (problems.length && problem !== this.reported) this.report(problems);
    this.reported = problem;
  }

  /** Read what arrived since the last look, and measure. */
  refresh(): void {
    if (!this.monitor.active) return;
    this.monitor.update(this.arrived());
    this.changed();
  }

  private *arrived() {
    for (const event of this.host.store.eventsAfter(this.watermark)) {
      this.watermark = event.id;
      yield event;
    }
  }

  /** The logs were cleared: what was counted from them goes too. */
  clear(): void {
    this.monitor.clear();
    this.changed();
  }

  /** The alerts that fire, as the side bar and the status bar say them. */
  views(): OverviewAlert[] {
    return this.monitor.firing().map((alert) => ({
      name: alert.name,
      text: alertText(alert),
      detail: alertDetail(alert),
    }));
  }

  /** Show the logs behind a firing alert: its source, its search, and the time it measured. */
  show(name: string): Promise<void> {
    const alert = this.firing(name);
    if (!alert) return Promise.resolve();
    const title = `Alert: ${alert.name}`;
    return alert.serverId
      ? this.host.showSource(alert.serverId, undefined, alert.query, title)
      : this.host.showQuery(alert.query, undefined, title);
  }

  /** Ask for a new alert, and save it to the settings. */
  async add(): Promise<void> {
    const rule = await askAlert(this.sources(), this.names());
    if (rule) this.saved(await saveRule('alerts', rule, named(rule.name)), 'Added', rule.name);
  }

  /** Ask again for what an alert measures, and save it where it is. */
  async edit(name: string): Promise<void> {
    const current = this.rules.find((rule) => rule.name === name);
    if (!current) return;
    const rule = await askAlert(this.sources(), this.names(), current);
    if (rule) this.saved(await changeRule('alerts', rule, named(name)), 'Changed', rule.name);
  }

  async remove(name: string): Promise<void> {
    if (!this.rules.some((rule) => rule.name === name)) return;
    const answer = await vscode.window.showWarningMessage(
      `Remove the alert "${name}"?`,
      { modal: true, detail: 'It is taken out of your settings.' },
      'Remove',
    );
    if (answer === 'Remove') this.saved(await changeRule('alerts', undefined, named(name)), 'Removed', name);
  }

  private saved(saved: RuleSaved, did: string, name: string): void {
    if ('error' in saved) {
      void vscode.window.showErrorMessage(`Logline could not save the alert: ${saved.error}`);
      return;
    }
    const copied = saved.copied ? ', with a copy of the alerts in your user settings' : '';
    vscode.window.setStatusBarMessage?.(
      `$(check) ${did} the alert "${plainText(name)}" in your ${saved.where}${copied}`,
      10_000,
    );
  }

  private firing(name: string): FiringAlert | undefined {
    return this.monitor.firing().find((alert) => alert.name === name);
  }

  private names(): string[] {
    return this.rules.map((rule) => rule.name);
  }

  /** The sources an alert can watch, the running ones first. */
  private sources(): AlertSource[] {
    const { registry, config, store } = this.host;
    return registry
      .serverSummaries(config.get<ServerConfig[]>('servers', []), store)
      .filter(({ kind }) => kind !== 'import' && kind !== 'remote' && kind !== 'agent')
      .map(({ label, status, kind }) => ({ name: label, running: status === 'running', ends: kind !== 'otel' }))
      .sort((a, b) => Number(b.running) - Number(a.running));
  }

  /** Tell the views when another alert fires, or one ends. Their values are read as the views draw. */
  private changed(): void {
    const firing = JSON.stringify(this.monitor.firing().map((alert) => alert.name));
    if (firing === this.shown) return;
    this.shown = firing;
    this.host.notifications.notify();
  }

  dispose(): void {
    clearInterval(this.timer);
  }
}

const named = (name: string) => (given: unknown) => alertName(given) === name;

/** A name for the status bar, where `$(…)` would draw an icon. */
const plainText = (text: string) => text.replaceAll('$(', '$ (');
