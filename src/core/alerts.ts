// Alerts on thresholds: the share of requests that fail, their p95, and silence, measured over a window that slides.
//
// Time is when Logline saw a log, not the time written in it. An alert is about now, and a log's own time may be
// another machine's, or in a zone the line does not name. The log's own time still keeps the past out: one dated
// before the window, such as the backlog of a file or a container Logline starts to follow, is not counted in a rate
// or a p95. Imported files, logs fetched from a connection, and agents' sessions are never counted. A silence asks
// only whether lines still arrive, so any line of a run ends one, however it is dated.
//
// Each log is read once. What is kept is bounded: a window's counts are in at most 61 parts, with its newest
// MAX_SAMPLES durations.
import { fromAgentSession } from './agents/agent-session';
import { alertSource, type AlertKind, type AlertRule } from './alert-rules';
import { percentile } from './analysis-series';
import { plural } from './counts';
import { durationOf, isErrorEvent, statusOf } from './log-analysis';
import { OTEL_SOURCE } from './otel/otlp';
import { matchesQuery, parseQuery } from './query/query';
import { queryTokens } from './query/query-tokens';
import { accessLine } from './recent-requests';
import { fromSharedSession } from './shared-session';
import type { ChangeScopeLike } from './store/types';
import type { LogEvent } from './types';

/** The fewest requests a rate or a p95 is worked out from: of 20, one failure alone is not more than 5%. */
export const MIN_EVENTS = 20;
/** A firing alert ends at this part of its threshold, or below this part of MIN_EVENTS, so it does not flicker. */
const RECOVERY = 0.8;
const RECOVERY_EVENTS = MIN_EVENTS / 2;
/** The most durations a p95 is worked out from: the newest in the window. */
export const MAX_SAMPLES = 5000;
/** The parts a window is counted in: it slides by one part at a time. */
const PARTS = 60;
/** The most time one look adds, so a machine that slept does not wake to a silence, whose apps slept too. */
const MAX_STEP_MS = 10_000;
/** How far behind a log's own time may be, at least: an exporter sends in batches, and clocks differ a little. */
const LATE_MS = 60_000;
/** The most sources told apart for an alert, and the most whose rules are remembered. */
const MAX_SOURCES = 100;
const MAX_REMEMBERED = 1000;
/** The longest search the Logs panel reads. */
const MAX_QUERY = 256;

/** An alert that fires, as it was last measured. */
export interface FiringAlert {
  name: string;
  kind: AlertKind;
  /** The percentage that failed, the p95 in ms, or how long nothing was logged in ms. */
  value: number;
  threshold: number;
  windowSeconds: number;
  /** What a rate or p95 was worked out from. */
  count: number;
  /** How many of them failed, for a rate. */
  failed: number;
  /** Whether a rate is of requests, or of all logs because none has an HTTP status. */
  of: 'request' | 'log';
  /** When it began to fire, in ms since the epoch. */
  since: number;
  /** The source, when all of it came from one. */
  serverId?: string;
  /** A search for its logs, in the time they give themselves. */
  query: string;
}

export interface AlertHost {
  /** The wall clock, in ms since the epoch. */
  now(): number;
  /** Whether a run still goes, by its id: one that ended, or was asked to stop, is not silent. */
  running(sessionId: string): boolean;
  /** Answers `changed:true` in a rule's search. */
  changeScope?: ChangeScopeLike;
}

/** Part of a window: what arrived in it. */
interface Part {
  start: number;
  logs: number;
  errors: number;
  requests: number;
  failed: number;
  /** The newest durations, at most MAX_SAMPLES, and how many there were. */
  durations: number[];
  timed: number;
  /** The earliest and latest time the logs give themselves. */
  first: number;
  last: number;
}

interface Measure {
  value: number;
  count: number;
  failed: number;
  of: FiringAlert['of'];
}

/** What a log says, read once for all the rules it matches. */
interface Reading {
  status?: number;
  ms?: number;
  error: boolean;
}

export class AlertMonitor {
  private tracks: Track[] = [];
  /** The rules that watch each source, by its id and name, found once rather than for every log. */
  private readonly bySource = new Map<string, Track[]>();
  /** Time as Logline saw it pass, in ms: it stands still while the machine sleeps, and never goes back. */
  private clock = 0;
  private wall?: number;

  constructor(private readonly host: AlertHost) {}

  /** Measure these rules from now on. A rule that is unchanged keeps what it has counted. */
  setRules(rules: readonly AlertRule[]): void {
    const known = new Map(this.tracks.map((track) => [track.key, track]));
    this.tracks = rules.map((rule) => known.get(JSON.stringify(rule)) ?? new Track(rule, this.host));
    this.bySource.clear();
  }

  /** Whether there is anything to measure. */
  get active(): boolean {
    return this.tracks.length > 0;
  }

  /** Forget what was counted, as when the logs are cleared. */
  clear(): void {
    for (const track of this.tracks) track.clear();
  }

  /** Read the logs that arrived since the last look, oldest first, then measure every rule. */
  update(arrived: Iterable<LogEvent>): void {
    const wall = this.host.now();
    this.clock += Math.min(MAX_STEP_MS, Math.max(0, wall - (this.wall ?? wall)));
    this.wall = wall;
    // A line that writes UTC without saying so is read as local time, behind by this machine's offset.
    const zone = -new Date(wall).getTimezoneOffset() * 60_000;
    for (const event of arrived) {
      if (event.stream === 'import' || event.stream === 'remote') continue;
      if (fromAgentSession(event) || fromSharedSession(event)) continue;
      let reading: Reading | undefined;
      for (const track of this.watching(event)) {
        if (!track.matches(event)) continue;
        if (track.rule.kind === 'silence') track.heard(event, this.clock, wall);
        else if (track.recent(event, wall, zone)) track.count(event, (reading ??= read(event)), this.clock, wall);
      }
    }
    for (const track of this.tracks) track.measure(this.clock, wall);
  }

  /** The alerts that fire, in the order of their rules. */
  firing(): FiringAlert[] {
    return this.tracks.flatMap((track) => track.firing ?? []);
  }

  private watching(event: LogEvent): readonly Track[] {
    const key = `${event.serverId ?? ''}\0${event.server ?? ''}`;
    let tracks = this.bySource.get(key);
    if (!tracks) {
      if (this.bySource.size >= MAX_REMEMBERED) this.bySource.clear();
      tracks = this.tracks.filter((track) => track.watches(event.serverId, event.server));
      this.bySource.set(key, tracks);
    }
    return tracks;
  }
}

/** A log's status and duration, from its fields or from the access line it is, and whether it failed. */
function read(event: LogEvent): Reading {
  let status = statusOf(event);
  let ms = durationOf(event);
  if ((status === undefined || ms === undefined) && event.message?.includes('/')) {
    const line = accessLine(event.message);
    status ??= line.status;
    ms ??= line.ms;
  }
  // A `status` that is no HTTP status, such as a job's 0 or 1, does not make a log a request.
  if (status !== undefined && (status < 100 || status > 599)) status = undefined;
  return { status, ms, error: isErrorEvent(event, status) };
}

/** One rule, with what it has counted. */
class Track {
  readonly key: string;
  readonly watches: (serverId?: string, server?: string) => boolean;
  readonly matches: (event: LogEvent) => boolean;
  firing?: FiringAlert;
  private readonly windowMs: number;
  private parts: Part[] = [];
  /** The sources counted, by id, and when each was last heard from. */
  private readonly sources = new Map<string, { server?: string; at: number }>();
  /** A silence's runs that logged something and still go, and when the newest of it arrived. */
  private readonly runs = new Set<string>();
  private heardAt = 0;
  private heardTime = 0;

  constructor(
    readonly rule: AlertRule,
    private readonly host: AlertHost,
  ) {
    this.key = JSON.stringify(rule);
    this.windowMs = rule.windowSeconds * 1000;
    this.watches = alertSource(rule);
    const query = parseQuery(rule.search);
    const scope = host.changeScope;
    const changed = scope && ((event: LogEvent) => scope.matches(event));
    this.matches = (event) => matchesQuery(event, query, undefined, changed);
  }

  clear(): void {
    this.firing = undefined;
    this.parts = [];
    this.runs.clear();
    this.sources.clear();
  }

  /** Whether a log is about now, going by its own time; one without a time is. */
  recent({ timestampMs }: LogEvent, wall: number, zone: number): boolean {
    if (timestampMs === undefined) return true;
    const age = wall - timestampMs;
    const late = Math.max(this.windowMs, LATE_MS);
    return age <= late || (zone > 0 && Math.abs(age - zone) <= late);
  }

  /** A log that ends a silence, or starts what a silence is measured from. */
  heard(event: LogEvent, clock: number, wall: number): void {
    // Without a run, nothing would say when it ended, and a stopped process is not a silent one.
    if (event.sessionId === undefined) return;
    // Nor does anything say it for an OpenTelemetry service: its run goes on until the receiver stops.
    if (event.serverId?.startsWith(OTEL_SOURCE)) return;
    this.runs.add(event.sessionId);
    this.heardAt = clock;
    this.heardTime = event.timestampMs ?? wall;
    this.from(event, clock);
  }

  count(event: LogEvent, { status, ms, error }: Reading, clock: number, wall: number): void {
    const width = this.windowMs / PARTS;
    const start = Math.floor(clock / width) * width;
    const time = event.timestampMs ?? wall;
    let part = this.parts.at(-1);
    if (part?.start !== start) {
      part = { start, logs: 0, errors: 0, requests: 0, failed: 0, durations: [], timed: 0, first: time, last: time };
      this.parts.push(part);
    }
    part.logs++;
    if (error) part.errors++;
    if (status !== undefined) {
      part.requests++;
      if (error) part.failed++;
    }
    if (this.rule.kind === 'p95' && ms !== undefined && ms >= 0) {
      if (part.durations.length < MAX_SAMPLES) part.durations.push(ms);
      else part.durations[part.timed % MAX_SAMPLES] = ms;
      part.timed++;
    }
    part.first = Math.min(part.first, time);
    part.last = Math.max(part.last, time);
    this.from(event, clock);
  }

  private from({ serverId, server }: LogEvent, clock: number): void {
    if (serverId === undefined) return;
    const known = this.sources.get(serverId);
    if (known) known.at = clock;
    else if (this.sources.size < MAX_SOURCES) this.sources.set(serverId, { server, at: clock });
  }

  measure(clock: number, wall: number): void {
    if (this.rule.kind === 'silence') this.measureSilence(clock, wall);
    else this.measureWindow(clock, wall);
  }

  private measureSilence(clock: number, wall: number): void {
    for (const run of this.runs) if (!this.host.running(run)) this.runs.delete(run);
    if (!this.runs.size) {
      this.clear();
      return;
    }
    const value = clock - this.heardAt;
    if (value < this.windowMs) this.firing = undefined;
    else
      this.fire({ value, count: 0, failed: 0, of: 'log' }, wall, {
        from: this.heardTime - this.windowMs,
        // Open at the end, so the log that breaks the silence shows too.
        to: undefined,
      });
  }

  private measureWindow(clock: number, wall: number): void {
    const from = clock - this.windowMs;
    const width = this.windowMs / PARTS;
    let gone = 0;
    while (gone < this.parts.length && this.parts[gone].start + width <= from) gone++;
    if (gone) this.parts.splice(0, gone);
    for (const [id, { at }] of this.sources) if (at <= from) this.sources.delete(id);
    const measured = this.rule.kind === 'p95' ? this.p95() : this.rate();
    const { threshold } = this.rule;
    const enough = measured.count >= (this.firing ? RECOVERY_EVENTS : MIN_EVENTS);
    const over = measured.value > (this.firing ? threshold * RECOVERY : threshold);
    if (!enough || !over) this.firing = undefined;
    else
      this.fire(measured, wall, {
        from: Math.min(...this.parts.map((part) => part.first)),
        to: Math.max(...this.parts.map((part) => part.last)),
      });
  }

  /** The share that failed of the requests, or of all the logs when none has an HTTP status. */
  private rate(): Measure {
    let logs = 0;
    let errors = 0;
    let requests = 0;
    let failed = 0;
    for (const part of this.parts) {
      logs += part.logs;
      errors += part.errors;
      requests += part.requests;
      failed += part.failed;
    }
    return requests
      ? { value: (failed * 100) / requests, count: requests, failed, of: 'request' }
      : { value: logs ? (errors * 100) / logs : 0, count: logs, failed: errors, of: 'log' };
  }

  private p95(): Measure {
    let excess = this.parts.reduce((sum, part) => sum + part.durations.length, 0) - MAX_SAMPLES;
    for (let index = 0; excess > 0; index++) excess -= this.parts[index].durations.splice(0, excess).length;
    const sorted = Float64Array.from(this.parts.flatMap((part) => part.durations)).sort();
    return { value: percentile(sorted, 0.95) ?? 0, count: sorted.length, failed: 0, of: 'request' };
  }

  private fire(measured: Measure, wall: number, range: { from: number; to?: number }): void {
    const { name, kind, threshold, windowSeconds } = this.rule;
    const ids = [...this.sources.keys()];
    this.firing = {
      name,
      kind,
      ...measured,
      threshold,
      windowSeconds,
      since: this.firing?.since ?? wall,
      ...(ids.length === 1 ? { serverId: ids[0] } : {}),
      query: this.query(range),
    };
  }

  /** The rule's search with its time range, and its source when no single one can be selected instead. */
  private query({ from, to }: { from: number; to?: number }): string {
    const groups: string[][] = [[]];
    for (const token of queryTokens(this.rule.search ?? '')) {
      if (token.toLowerCase() === 'or') groups.push([]);
      else groups.at(-1)!.push(token);
    }
    const { source } = this.rule;
    if (source && this.sources.size !== 1 && !/[\s"[\]]/.test(source)) {
      const named = [...this.sources.values()].every(({ server }) => this.watches(undefined, server));
      for (const group of groups) group.push(`${named ? 'server' : 'serverId'}:${source}`);
    }
    const range = `timestamp:[${iso(from)} TO ${to === undefined ? '*' : iso(to)}]`;
    // Every alternative of an OR needs the range. A search too long for that opens without it rather than cut short.
    const join = (extra: string[]) =>
      groups
        .filter((group) => group.length || groups.length === 1)
        .map((group) => [...group, ...extra].join(' '))
        .join(' OR ');
    const timed = join([range]);
    return timed.length <= MAX_QUERY ? timed : join([]);
  }
}

/** A time as a search writes it; one a date cannot hold leaves that end open. */
function iso(ms: number): string {
  return Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : '*';
}

/** A length of time in the unit it reads best in: 45s, 2m, 1m 30s, 1h 5m. */
export function spanText(seconds: number): string {
  const whole = Math.round(seconds);
  if (whole < 60) return `${whole}s`;
  const [big, small, units] = whole < 3600 ? [60, 1, 'ms'] : [3600, 60, 'hm'];
  const rest = Math.floor((whole % big) / small);
  return `${Math.floor(whole / big)}${units[0]}${rest ? ` ${rest}${units[1]}` : ''}`;
}

/** The seconds in a length of time as people write it, `2m`, `1m 30s`, `90`, or undefined when it is none. */
export function spanSeconds(text: string): number | undefined {
  const parts = /^(?:(\d{1,6})h)?\s*(?:(\d{1,6})m)?\s*(?:(\d{1,6})s?)?$/i.exec(text.trim());
  if (!parts?.[0]) return undefined;
  return Number(parts[1] ?? 0) * 3600 + Number(parts[2] ?? 0) * 60 + Number(parts[3] ?? 0);
}

const percentText = (value: number) => `${Number(value.toFixed(value < 10 ? 1 : 0))}%`;
const msText = (value: number) => `${Math.round(value).toLocaleString('en-US')} ms`;

/** A firing alert's measure, for its row: `12% failing`, `p95 940 ms`, `silent for 3m`. */
export function alertText({ kind, value, of }: Pick<FiringAlert, 'kind' | 'value' | 'of'>): string {
  if (kind === 'silence') return `silent for ${quietText(value)}`;
  if (kind === 'p95') return `p95 ${msText(value)}`;
  return `${percentText(value)} ${of === 'request' ? 'failing' : 'errors'}`;
}

/** How long a silence lasted: from a minute on in whole minutes, so its row does not change with every second. */
const quietText = (ms: number) => spanText(ms < 60_000 ? ms / 1000 : Math.floor(ms / 60_000) * 60);

/** What a firing alert found, in a sentence, for a tooltip. */
export function alertDetail(alert: FiringAlert): string {
  const within = `in the last ${spanText(alert.windowSeconds)}`;
  if (alert.kind === 'silence')
    return `Nothing logged for ${quietText(alert.value)}, over ${spanText(alert.windowSeconds)}.`;
  if (alert.kind === 'p95')
    return `The p95 of ${plural(alert.count, 'duration')} ${within} is ${msText(alert.value)}, over ${msText(alert.threshold)}.`;
  const failed = alert.of === 'request' ? 'failed' : 'are errors';
  return `${alert.failed.toLocaleString('en-US')} of ${plural(alert.count, alert.of)} ${within} ${failed}: ${percentText(alert.value)}, over ${percentText(alert.threshold)}.`;
}
