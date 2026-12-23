import type { SplunkConnection } from '../../core/connections/connections';
import { displayText } from '../../core/display-text';
import { parseLogfmt } from '../../core/logfmt';
import { nativeSplunkQuery, splunkQuery, splunkScope } from '../../core/query/splunk-query';
import { terminalLevel } from '../../core/terminal-level';
import { matchTextFormat } from '../../core/text-formats';
import { object, requestJson, retryAfter, type Fetch, type Json, type JsonAnswer } from './http';
import { LogFields } from './record';
import { errorText, type Connector, type FetchRequest, type FetchResult, type RemoteRecord } from './types';

const OWN: ReadonlySet<string> = new Set(['timestamp', 'message', 'service']);
/** What a fetched log needs of the event Splunk keeps: its text, and where it came from. */
const EVENT_FIELDS = '_time, _raw, host, source, sourcetype, index, _cd';
/** The newest logs whose services are listed: counting every log of a window would read them all. */
const SERVICE_SAMPLE = 10000;
/** How long the number of all matches is waited for, once the logs are here. */
const COUNT_MS = 10000;
/** A user may run only a few searches at a time, so one that has to wait tries again after this. */
const BUSY_MS = 30000;

/** The object a JSON line holds, else the fields of a `key=value` line. */
function fieldsOf(raw: string): Json | undefined {
  if (!raw.startsWith('{')) return parseLogfmt(raw);
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : undefined;
  } catch {
    return undefined;
  }
}

const milliseconds = (row: Json): number => {
  const seconds = Number(row.logline_time);
  return Number.isFinite(seconds) && row.logline_time !== '' && row.logline_time !== undefined
    ? Math.round(seconds * 1000)
    : Date.parse(displayText(row._time));
};

/**
 * One event as a JSON log line: a JSON or `key=value` event is the log itself, any other its text with what its
 * format says, and Splunk's own fields stand beside it. This runs for every fetched log.
 */
export function splunkLine(row: Json): RemoteRecord {
  const raw = displayText(row._raw);
  const timeMs = milliseconds(row);
  const fields = new LogFields(OWN);
  const parsed = fieldsOf(raw);
  if (Number.isFinite(timeMs)) fields.put('timestamp', new Date(timeMs).toISOString());
  if (parsed) {
    for (const name in parsed) if (Object.hasOwn(parsed, name)) fields.put(name, parsed[name]);
    const said = parsed.message ?? parsed.msg ?? parsed.event ?? parsed.name ?? parsed.body;
    // A line of pairs with no message among them is shown as it was written.
    if (said === undefined && !raw.startsWith('{')) fields.message(raw);
  } else {
    const end = raw.indexOf('\n');
    const headline = (end < 0 ? raw : raw.slice(0, end)).trim();
    const format = matchTextFormat(headline, new Date(Number.isFinite(timeMs) ? timeMs : Date.now()));
    fields.message(raw);
    const level = format?.level ?? terminalLevel(headline);
    if (level !== 'unclassified') fields.put('level', level);
    for (const name in format?.fields) fields.attribute(name, format.fields[name]);
  }
  const own = fields.fields;
  // Its time in Splunk is the one a search and a tail go by.
  if (Number.isFinite(timeMs)) fields.put('timestamp', new Date(timeMs).toISOString());
  if ([own.service, own['service.name'], own.service_name, own.serviceName].every((name) => name === undefined))
    fields.put('service', row.sourcetype);
  for (const name of ['host', 'source', 'sourcetype', 'index'])
    if (own[name] === undefined) fields.put(name, row[name]);
  // Where Splunk keeps the event tells two of the same text and time apart, as a tail needs.
  fields.put('splunk.cd', row._cd);
  return fields.record(timeMs);
}

interface Message {
  type: string;
  text: string;
}

function messages(value: unknown): Message[] {
  return (Array.isArray(value) ? value : []).map((item) => ({
    type: displayText(object(item).type).toUpperCase(),
    text: displayText(object(item).text).trim(),
  }));
}

const isBusy = (text: string) => /concurren|quota|maximum number of/i.test(text);
const busy = (detail: string) =>
  retryAfter(`Splunk is running as many searches as it allows${detail ? `: ${detail}` : ''}.`, BUSY_MS);

function problem(answer: JsonAnswer): Error {
  const { status, headers } = answer;
  const detail = (
    answer.json
      ? messages(answer.json.messages)
          .map(({ text }) => text)
          .filter(Boolean)
          .join(' ')
      : /^\s*</.test(answer.text)
        ? ''
        : answer.text.trim()
  ).slice(0, 300);
  if (status === 401) return new Error(`Splunk refused the credentials (401${detail ? `: ${detail}` : ''}).`);
  if (status === 403) return new Error(`This Splunk user may not run searches (403${detail ? `: ${detail}` : ''}).`);
  if (status === 429 || (status === 503 && (!detail || isBusy(detail)))) {
    const error = busy(detail);
    const seconds = Number(headers.get('retry-after'));
    return seconds > 0 ? retryAfter(error.message, seconds * 1000) : error;
  }
  if (status === 400) return new Error(`Splunk could not run the search: ${detail || 'it gave no reason'}`);
  return new Error(`Splunk answered ${status}${detail ? `: ${detail}` : ''}.`);
}

/** The rows of a search as Splunk streams them, one JSON object a line, and why some may be missing. */
function readRows(text: string): { rows: Json[]; partial?: string } {
  const rows: Json[] = [];
  const failures: string[] = [];
  let partial: string | undefined;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let item: Json;
    try {
      item = object(JSON.parse(line));
    } catch {
      throw new Error('Splunk returned a response that is not JSON.');
    }
    for (const { type, text } of messages(item.messages)) {
      if (type === 'FATAL' || type === 'ERROR') failures.push(text);
      else if (type === 'WARN' && /incomplete|partial/i.test(text)) partial ??= text;
    }
    if (item.preview !== true && item.result !== undefined) rows.push(object(item.result));
  }
  const failed = failures.filter(Boolean).join(' ').slice(0, 300);
  if (failures.length && !rows.length)
    throw isBusy(failed) ? busy(failed) : new Error(`Splunk could not run the search: ${failed}`);
  if (failures.length) partial = failed;
  return { rows, ...(partial ? { partial } : {}) };
}

/**
 * Searches Splunk with SPL, over the REST API of its search head. A search is streamed back whole rather than kept
 * on the server as a job, so it takes one of the few a user may run at a time, and only while it runs.
 */
export class SplunkConnector implements Connector {
  /** Forwarders send logs in batches, and Splunk indexes them within seconds. */
  readonly tailLagMs = 30000;
  /** A user may run only a few searches at a time, shared with their dashboards. */
  readonly tailPollMs = 5000;
  private readonly scope: string;
  private exportPath = '/services/search/v2/jobs/export';

  constructor(
    readonly connection: SplunkConnection,
    /** The password or token, kept in secret storage. */
    private readonly secret: string | undefined,
    private readonly timeoutMs: () => number,
    private readonly fetcher: Fetch = (url, init) => fetch(url, init),
  ) {
    this.scope = `search ${splunkScope(connection.indexes)}`;
  }

  private async send(
    method: 'GET' | 'POST',
    path: string,
    params: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<JsonAnswer> {
    const { url, user } = this.connection;
    const query = new URLSearchParams({ ...params, output_mode: 'json' }).toString();
    const headers: Record<string, string> = {};
    if (user) headers.authorization = `Basic ${Buffer.from(`${user}:${this.secret ?? ''}`).toString('base64')}`;
    else if (this.secret) headers.authorization = `Bearer ${this.secret}`;
    if (method === 'POST') headers['content-type'] = 'application/x-www-form-urlencoded';
    try {
      return await requestJson({
        service: `Splunk at ${url}`,
        url: `${url}${path}${method === 'GET' ? `?${query}` : ''}`,
        method,
        headers,
        ...(method === 'POST' ? { body: query } : {}),
        timeoutMs: this.timeoutMs(),
        signal,
        fetcher: this.fetcher,
      });
    } catch (error) {
      const text = errorText(error);
      if (!text.startsWith('Could not reach')) throw error;
      if (/self.signed|unable to (?:verify|get)|certificate/i.test(text))
        throw new Error(
          `${text}. Splunk signs its own certificate until it is given one: add that certificate to the ones this computer trusts.`,
          { cause: error },
        );
      if (new URL(url).hostname.endsWith('.splunkcloud.com'))
        throw new Error(
          `${text}. Splunk Cloud keeps this port closed until an administrator allows your network, and free trials cannot open it.`,
          { cause: error },
        );
      throw error;
    }
  }

  /** Run a search to its end and read every row it returns. */
  private async search(
    query: string,
    range: { fromMs: number; toMs: number },
    signal?: AbortSignal,
  ): Promise<{ rows: Json[]; partial?: string }> {
    const params = {
      search: query,
      earliest_time: (range.fromMs / 1000).toFixed(3),
      // The end is not included.
      latest_time: ((range.toMs + 1) / 1000).toFixed(3),
      preview: 'false',
      // Splunk stops too, should it not notice that nobody is waiting any more.
      max_time: String(Math.ceil(this.timeoutMs() / 1000) + 5),
    };
    let answer = await this.send('POST', this.exportPath, params, signal);
    if (answer.status === 404 && this.exportPath.includes('/v2/')) {
      // Splunk before 9.0.1 has the first version of the API only.
      this.exportPath = '/services/search/jobs/export';
      answer = await this.send('POST', this.exportPath, params, signal);
    }
    if (!answer.ok) throw problem(answer);
    return readRows(answer.text);
  }

  async test(): Promise<string> {
    const answer = await this.send('GET', '/services/server/info', {});
    // Splunk's web pages answer any address with one of their own.
    if (/^\s*</.test(answer.text) && !answer.json)
      throw new Error(
        'That address answers with a web page, not the Splunk API. The API has a port of its own, usually 8089.',
      );
    if (!answer.ok) throw problem(answer);
    const [entry] = Array.isArray(answer.json?.entry) ? (answer.json.entry as unknown[]) : [];
    const version = displayText(object(object(entry).content).version);
    // A user may be allowed to sign in and not to search.
    const now = Date.now();
    await this.search(`${this.scope} | head 1`, { fromMs: now - 300000, toMs: now });
    return `Splunk${version ? ` ${version}` : ''} · ${new URL(this.connection.url).host}`;
  }

  async preview(query: string): Promise<{ statement: string; local: string[] }> {
    const translated = splunkQuery(query, this.connection.indexes);
    return { statement: translated.query, local: translated.local };
  }

  async fetchLogs(request: FetchRequest, signal?: AbortSignal): Promise<FetchResult> {
    const started = Date.now();
    const { indexes } = this.connection;
    const translated =
      request.native !== undefined
        ? { query: nativeSplunkQuery(request.native, indexes), pushed: [], local: [] }
        : splunkQuery(request.query, indexes);
    const toMs = request.toMs ?? started;
    const range = { fromMs: request.fromMs ?? toMs - 900000, toMs };
    // A search returns the newest logs first; `sort` keeps the oldest ones for a tail, which reads forward.
    const newest = request.order === 'desc';
    const { rows, partial } = await this.search(
      `${translated.query} | fields ${EVENT_FIELDS} | ${newest ? `head ${request.limit}` : `sort ${request.limit} _time`} | eval logline_time=_time`,
      range,
      signal,
    );
    if (rows.some((row) => row._raw === undefined))
      throw new Error('That search returns a table, not logs. Search without commands that change the logs.');
    const records = rows.map(splunkLine);
    // Splunk orders logs by the second its index keeps them in, so the ones of one second are put in order here.
    records.sort((a, b) => (newest ? (b.timeMs ?? 0) - (a.timeMs ?? 0) : (a.timeMs ?? 0) - (b.timeMs ?? 0)));
    const total =
      request.countTotal && records.length >= request.limit
        ? await this.count(translated.query, range, signal)
        : undefined;
    return {
      records,
      ...(total !== undefined ? { total } : {}),
      ...(partial ? { partial } : {}),
      pushed: translated.pushed,
      local: translated.local,
      statement: translated.query,
      elapsedMs: Date.now() - started,
    };
  }

  /** How many logs a search matches in a range, unless counting them takes long. */
  private async count(
    query: string,
    range: { fromMs: number; toMs: number },
    signal?: AbortSignal,
  ): Promise<number | undefined> {
    const limit = AbortSignal.timeout(COUNT_MS);
    try {
      const { rows } = await this.search(
        `${query} | stats count`,
        range,
        signal ? AbortSignal.any([signal, limit]) : limit,
      );
      const count = Number(rows[0]?.count);
      return Number.isFinite(count) ? count : undefined;
    } catch {
      return undefined;
    }
  }

  /** The services of the newest logs in a window, without counts: they are a part of what it holds. */
  async services(fromMs: number, toMs: number, signal?: AbortSignal): Promise<{ name: string; count?: number }[]> {
    const { rows } = await this.search(
      `${this.scope} | head ${SERVICE_SAMPLE} | eval logline_service=coalesce(service, 'service.name', service_name, sourcetype) | stats count by logline_service | sort 100 -count`,
      { fromMs, toMs },
      signal,
    );
    return rows.map((row) => ({ name: displayText(row.logline_service) })).filter(({ name }) => name);
  }

  dispose(): Promise<void> {
    return Promise.resolve();
  }
}
