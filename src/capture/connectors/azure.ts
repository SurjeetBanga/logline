import { AZURE_CLOUDS, AZURE_TABLES, type AzureCloud } from '../../core/connections/azure';
import type { AzureConnection } from '../../core/connections/connections';
import { displayText } from '../../core/display-text';
import { azureQuery, azureStatement, HIDDEN_COLUMNS, RESERVED_NAMES } from '../../core/query/azure-query';
import { APP_LEVELS, COLUMNS, EXCEPTION_MESSAGES, LEVEL_WORDS } from '../../core/query/azure-source';
import { object, requestJson, retryAfter, type Fetch, type Json } from './http';
import { LogFields } from './record';
import type { Connector, FetchRequest, FetchResult, RemoteRecord } from './types';

/** Signs in to Azure; the editor does it with the Microsoft account VS Code knows. */
export interface AzureAuth {
  /**
   * A token for the Log Analytics API of a cloud, asked for at every request and never kept. Only an
   * `interactive` one may ask the person to sign in. Rejects with a sentence that says what to do.
   */
  token(request: { cloud: AzureCloud; tenant?: string; interactive: boolean }): Promise<string>;
}

type Row = Record<string, unknown>;

const LEVEL_OF = new Map(
  Object.entries(LEVEL_WORDS).flatMap(([level, words]) => words.map((word) => [word, level] as const)),
);
const text = (value: unknown): string => displayText(value).trim();
const first = (row: Row, names: readonly string[]): string => names.map((name) => text(row[name])).find(Boolean) ?? '';

/** A dynamic value, which the API may write as JSON text. */
function dynamic(value: unknown): unknown {
  if (typeof value !== 'string' || !/^\s*[{[]/.test(value)) return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

/**
 * Logline's own columns for a row of a typed query, which has only what its query returned; the rows of a
 * search have them already, from azure-source.ts.
 */
function mapped(row: Row): Row {
  const payload = object(row.LogMessage);
  const code = row.SeverityLevel;
  const word = [
    ...COLUMNS.level.map((name) => row[name]),
    ...['level', 'severity', 'Level'].map((name) => payload[name]),
  ]
    .map((value) => LEVEL_OF.get(text(value).toLowerCase()))
    .find(Boolean);
  const type = text(row.ExceptionType);
  const request = text(row.Name) && text(row.ResultCode) ? `${text(row.Name)} ${text(row.ResultCode)}` : '';
  const known: Row = {
    level:
      typeof code === 'number' && row.level === undefined
        ? (APP_LEVELS[Math.max(0, code)] ?? 'fatal')
        : (word ?? (type || row.Success === false ? 'error' : 'info')),
    message:
      text(row.message) ||
      (type ? [type, first(row, EXCEPTION_MESSAGES)].filter(Boolean).join(': ') : '') ||
      text(payload.message ?? payload.msg ?? payload.Message) ||
      request ||
      (Object.keys(payload).length ? '' : first(row, COLUMNS.message)),
    service: first(row, COLUMNS.service),
    traceId: first(row, COLUMNS.traceId),
    spanId: first(row, COLUMNS.spanId),
    status: row.ResultCode,
    durationMs: row.DurationMs,
    url: row.Url,
  };
  for (const name in known) if (known[name] === '') delete known[name];
  return { ...known, ...row, ...(known.level ? { level: known.level } : {}) };
}

/** The outermost exception's frames as a stack Logline can read, when Application Insights parsed them. */
function stackOf(details: unknown, headline: string): string | undefined {
  const outer = Array.isArray(details) ? object(details[0]) : {};
  if (typeof outer.rawStack === 'string' && outer.rawStack) return outer.rawStack;
  if (!Array.isArray(outer.parsedStack)) return undefined;
  const frames = outer.parsedStack.slice(0, 300).flatMap((item: unknown) => {
    const frame = object(item);
    const [method, file, line] = [text(frame.method), text(frame.fileName), text(frame.line)];
    if (!method && !file) return [];
    const place = file ? `${file}${line && line !== '0' ? `:${line}` : ''}` : '';
    return [`    at ${method && place ? `${method} (${place})` : method || place}`];
  });
  return frames.length ? [headline, ...frames].join('\n') : undefined;
}

/**
 * One row as a JSON log line: Logline's own fields, the table's columns, and the custom properties, measurements,
 * and JSON message beside them. This runs for every fetched log.
 */
export function azureLine(input: Row): RemoteRecord {
  const row: Row = input.logRow && typeof input.logRow === 'object' ? (input.logRow as Row) : mapped(input);
  const fields = new LogFields(RESERVED_NAMES);
  const time = row.TimeGenerated ?? input.TimeGenerated;
  fields.put('timestamp', time);
  fields.put('level', row.level);
  fields.message(row.message);
  fields.put('service', row.service);
  const table = row.Type ?? row.logTable;
  if (table !== '') fields.put('Type', table);
  // A name an earlier field has, or that Logline reads in its own way, is kept apart under `attributes.`.
  const attribute = (name: string, value: unknown) => {
    if (value === '' || value === null || value === undefined) return;
    if (name !== 'stack' && !Object.hasOwn(fields.fields, name)) fields.attribute(name, value);
    else fields.put(Object.hasOwn(fields.fields, name) ? `attributes.${name}` : name, value);
  };
  // In the order of their names: the store may return them in another at each read, and a tail knows a log it
  // has shown by its line.
  for (const name of Object.keys(row).sort()) {
    if (HIDDEN_COLUMNS.has(name) || ['level', 'message', 'service', 'Type'].includes(name)) continue;
    const value = row[name];
    attribute(name, name === 'status' && /^\d{3}$/.test(text(value)) ? Number(value) : value);
  }
  for (const bag of ['Properties', 'Measurements', 'LogMessage'] as const) {
    const value = row[bag];
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      // Text is the message already.
      if (bag !== 'LogMessage' || Array.isArray(value)) attribute(bag, value);
      continue;
    }
    const entries = value as Row;
    for (const name of Object.keys(entries).sort())
      if (bag !== 'LogMessage' || !['level', 'message', 'msg', 'Message'].includes(name))
        attribute(name, entries[name]);
  }
  const stack = stackOf(row.Details, text(row.message));
  if (stack) attribute('stack', stack);
  // Inner exceptions have stacks of their own, so they are kept whole.
  if (!stack || (Array.isArray(row.Details) && row.Details.length > 1)) fields.put('Details', row.Details);
  return fields.record(time);
}

/** The rows of the first table of an answer, by column name. */
function rowsOf(json: Json): Row[] {
  const tables = Array.isArray(json.tables) ? json.tables : [];
  const table = object(tables[0]);
  const columns = (Array.isArray(table.columns) ? table.columns : []).map((column) => ({
    name: text(object(column).name),
    read: object(column).type === 'dynamic' ? dynamic : (value: unknown) => value,
  }));
  const rows: unknown[] = Array.isArray(table.rows) ? table.rows : [];
  return rows.map((values) => {
    const row: Row = {};
    if (Array.isArray(values)) columns.forEach(({ name, read }, index) => (row[name] = read(values[index])));
    return row;
  });
}

/** The codes of an error and those inside it, and what the innermost says, with where in the query it is. */
function errorDetail(error: Json): { codes: string[]; reason: string } {
  const codes: string[] = [];
  let reason = '';
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current && typeof current === 'object'; depth++) {
    const level = object(current);
    if (typeof level.code === 'string') codes.push(level.code);
    if (typeof level.message === 'string' && level.message) {
      const line = Number(level.line);
      reason = `${level.message}${line > 0 ? ` (line ${line})` : ''}`;
    }
    const details: unknown[] = Array.isArray(level.details) ? level.details : [];
    current = level.innererror ?? level.innerError ?? details[0];
  }
  return { codes, reason: reason.slice(0, 500) };
}

/** Why Azure did not answer, and what to do about it. */
function problem(
  answer: { status: number; headers: Headers; json: Json | undefined; text: string },
  connection: AzureConnection,
  native: boolean,
): Error {
  const { codes, reason: inner } = errorDetail(object(answer.json?.error));
  const reason = inner || answer.text.slice(0, 300) || `HTTP ${answer.status}`;
  const has = (code: string) => codes.includes(code);
  const directory = connection.tenant
    ? 'check the connection’s Directory ID'
    : 'if the workspace is in another directory, set the connection’s Directory ID';
  if (answer.status === 429) {
    const header = answer.headers.get('retry-after') ?? '';
    const seconds = /^\d+$/.test(header) ? Number(header) : (Date.parse(header) - Date.now()) / 1000;
    // An account may run 200 queries in 30 seconds, and five at a time.
    return retryAfter(
      `Azure Monitor is limiting how often this account searches; try again shortly. ${reason}`,
      (seconds > 0 ? Math.min(seconds, 600) : 30) * 1000,
    );
  }
  if (answer.status === 401)
    return new Error(
      `Azure Monitor did not accept the sign-in: ${reason}. Sign out of Microsoft from the Accounts menu of VS Code, then search again; ${directory}.`,
    );
  if (answer.status === 404 || has('WorkspaceNotFoundError'))
    return new Error(
      `Azure Monitor has no workspace ${connection.workspace} in ${AZURE_CLOUDS[connection.cloud ?? 'public'].label}. Check the Workspace ID on the workspace’s Overview page, and the connection’s cloud; ${directory}.`,
    );
  if (answer.status === 403)
    return new Error(
      `This Microsoft account may not read workspace ${connection.workspace} (${reason}). Reading it needs the Log Analytics Reader role, which can take some minutes to work once given; ${directory}.`,
    );
  if (/\b(?:basic|auxiliary)\b.{0,40}\b(?:logs?|tables?|plan|tier)\b/i.test(reason))
    return new Error(
      `Azure Monitor cannot search a table on the Basic or Auxiliary plan this way: ${reason}. Leave that table out of the connection’s Tables, or move it to the Analytics plan.`,
    );
  if (answer.status === 400 && /failed to resolve (?:table|entity)|could not be resolved|union.*resolve/i.test(reason))
    return new Error(
      native
        ? `A table or column in the query is not in the workspace: ${reason}`
        : `The workspace has none of the tables this connection searches: ${reason}. Edit the connection, and set Tables to ones it has.`,
    );
  if (answer.status === 400) return new Error(`Azure Monitor could not run the query: ${reason}`);
  if (answer.status === 504 || answer.status === 408)
    return new Error(`Azure Monitor did not finish the query in time. Search a shorter range, or fewer tables.`);
  return new Error(`Azure Monitor answered ${answer.status}: ${reason}`);
}

/**
 * Searches the tables of a Log Analytics workspace, Application Insights' among them, with the Log Analytics
 * query API. A search becomes KQL; terms it cannot express are applied to the fetched logs. The API has no
 * pages: a search is one query for its newest rows.
 */
export class AzureConnector implements Connector {
  /** Logs are usually readable within a minute or two, and some only after several. */
  readonly tailLagMs = 300000;
  /** An account may run 200 queries in 30 seconds, shared with the portal and others. */
  readonly tailPollMs = 5000;
  private readonly base: string;
  private readonly cloud: AzureCloud;
  private readonly searched: readonly string[];
  private readonly auth: AzureAuth;
  private readonly fetcher: Fetch;
  private readonly now: () => number;

  constructor(
    readonly connection: AzureConnection,
    private readonly timeoutMs: () => number,
    /** `base` stands in for the cloud's API in tests; no setting reaches it. */
    options: { auth: AzureAuth; base?: string; fetcher?: Fetch; now?: () => number },
  ) {
    this.cloud = connection.cloud ?? 'public';
    this.base = options.base ?? AZURE_CLOUDS[this.cloud].api;
    this.searched = connection.tables ?? AZURE_TABLES;
    this.auth = options.auth;
    // The token goes to the API's own host only, so an answer that points elsewhere is not followed.
    this.fetcher = options.fetcher ?? ((url, init) => fetch(url, { ...init, redirect: 'error' }));
    this.now = options.now ?? Date.now;
  }

  private async run(options: {
    query: string;
    timespan: string;
    native: boolean;
    interactive: boolean;
    signal?: AbortSignal;
  }): Promise<{ rows: Row[]; partial?: string }> {
    if (options.signal?.aborted) throw new Error('The query was cancelled.');
    const token = await this.auth.token({
      cloud: this.cloud,
      ...(this.connection.tenant ? { tenant: this.connection.tenant } : {}),
      interactive: options.interactive,
    });
    const timeoutMs = this.timeoutMs();
    const answer = await requestJson({
      service: 'Azure Monitor',
      url: `${this.base}/v1/workspaces/${this.connection.workspace}/query`,
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        // The service stops when Logline stops waiting, instead of running on for its own three minutes.
        prefer: `wait=${Math.min(600, Math.max(1, Math.ceil(timeoutMs / 1000)))}`,
      },
      body: { query: options.query, timespan: options.timespan },
      timeoutMs,
      ...(options.signal ? { signal: options.signal } : {}),
      fetcher: this.fetcher,
    });
    if (!answer.ok) throw problem(answer, this.connection, options.native);
    // A workspace no log ever reached answers with nothing at all.
    if (!answer.json) throw new Error('Azure Monitor returned a response that is not JSON.');
    const rows = rowsOf(answer.json);
    if (!answer.json.error) return { rows };
    const { reason } = errorDetail(object(answer.json.error));
    return {
      rows,
      partial: `Azure Monitor returned only a part of what matched: ${reason || 'it did not say why'}. Search a shorter range, or narrow the search.`,
    };
  }

  async test(): Promise<string> {
    // Counting gives one row for a table that is there, even an empty one, and none for one that is not.
    const counts = this.searched.map(
      (table) => `(${table} | where TimeGenerated > ago(1h) | summarize logs = count() | extend logTable = "${table}")`,
    );
    const { rows } = await this.run({
      query: `union isfuzzy=true\n${counts.join(',\n')}`,
      timespan: 'PT1H',
      native: false,
      interactive: true,
    });
    const there = new Set(rows.map((row) => row.logTable));
    const missing = this.searched.filter((table) => !there.has(table));
    const total = rows.reduce((sum, row) => sum + (Number(row.logs) || 0), 0);
    return [
      `Azure Monitor · workspace readable, ${total.toLocaleString('en-US')} logs in the last hour`,
      ...(rows.length && missing.length ? [`not in this workspace: ${missing.join(', ')}`] : []),
    ].join(' · ');
  }

  async preview(query: string): Promise<{ statement: string; local: string[] }> {
    const { filter, local } = azureQuery(query, this.searched);
    return { statement: filter, local };
  }

  async fetchLogs(request: FetchRequest, signal?: AbortSignal): Promise<FetchResult> {
    const started = this.now();
    const native = request.native !== undefined;
    const translated = native
      ? { filter: request.native!.trim(), pushed: [], local: [] }
      : azureQuery(request.query, this.searched);
    const toMs = request.toMs ?? started;
    const fromMs = request.fromMs ?? toMs - 900000;
    const { rows, partial } = await this.run({
      query: azureStatement({
        tables: this.searched,
        query: translated.filter,
        native,
        fromMs,
        toMs,
        limit: request.limit,
        order: request.order,
      }),
      timespan: `${new Date(fromMs).toISOString()}/${new Date(toMs).toISOString()}`,
      native,
      // A tail reading on must not open a sign-in window by itself; its first read, and any search, may.
      interactive: request.order === 'desc',
      ...(signal ? { signal } : {}),
    });
    return {
      records: rows.slice(0, request.limit).map(azureLine),
      pushed: translated.pushed,
      local: translated.local,
      statement: translated.filter,
      elapsedMs: this.now() - started,
      ...(partial ? { partial } : {}),
    };
  }

  dispose(): Promise<void> {
    return Promise.resolve();
  }
}
