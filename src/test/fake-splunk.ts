import { parseLogfmt } from '../core/logfmt';
import { startFakeHttp, type FakeAnswer } from './fake-http';

/** An event in an index. */
export interface FakeEvent {
  timeMs: number;
  raw: string;
  index?: string;
  host?: string;
  source?: string;
  sourcetype?: string;
}

export interface FakeSplunkOptions {
  events?: FakeEvent[];
  /** Basic auth's user and password, or a bearer token alone. */
  user?: string;
  password?: string;
  /** Splunk before 9.0.1, which has the first version of the search API only. */
  old?: boolean;
}

type Fields = Record<string, string>;
type Filter = (fields: Fields) => boolean;

/** The fields Splunk extracts: JSON's by their dotted path, and `key=value` pairs. */
function extract(raw: string): Fields {
  const into: Fields = {};
  const flatten = (value: unknown, path: string) => {
    if (value && typeof value === 'object' && !Array.isArray(value))
      for (const [name, inner] of Object.entries(value)) flatten(inner, path ? `${path}.${name}` : name);
    else if (path) into[path] = typeof value === 'string' ? value : JSON.stringify(value);
  };
  try {
    flatten(JSON.parse(raw), '');
  } catch {
    flatten(parseLogfmt(raw), '');
    // What the access_combined source type names.
    const status = /" (\d{3}) /.exec(raw);
    if (status) into.status = status[1];
  }
  return into;
}

const glob = (pattern: string) =>
  new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'is');

/**
 * The part of the `search` command Logline sends. A word matches the segments of an event's text, as Splunk's
 * index does, and OR is read before AND.
 */
export function parseSpl(search: string): Filter {
  const tokens =
    search.match(/"(?:\\.|[^"\\])*"|[()]|,|[^\s(),"=<>!]+\s+IN\b|[^\s(),"=<>!]+(?:>=|<=|!=|=|<|>)|[^\s(),"]+/g) ?? [];
  let at = 0;
  const unquote = (text: string) => (text.startsWith('"') ? text.slice(1, -1).replace(/\\(["\\])/g, '$1') : text);
  const all = (): Filter => {
    const terms: Filter[] = [];
    while (at < tokens.length && tokens[at] !== ')') terms.push(either());
    return (fields) => terms.every((term) => term(fields));
  };
  const either = (): Filter => {
    const terms = [one()];
    while (tokens[at] === 'OR') {
      at++;
      terms.push(one());
    }
    return (fields) => terms.some((term) => term(fields));
  };
  const one = (): Filter => {
    const token = tokens[at++];
    if (token === undefined) throw new Error("Error in 'search' command: Unable to parse the search: unexpected end.");
    if (token === 'NOT') {
      const inner = one();
      return (fields) => !inner(fields);
    }
    if (token === '(') {
      const inner = all();
      if (tokens[at++] !== ')')
        throw new Error("Error in 'search' command: Unable to parse the search: unbalanced parentheses.");
      return inner;
    }
    const list = /^(.+?)\s+IN$/.exec(token);
    if (list) {
      const values: RegExp[] = [];
      for (at++; tokens[at] !== ')'; at++) if (tokens[at] !== ',') values.push(glob(unquote(tokens[at])));
      at++;
      return (fields) => values.some((value) => fields[list[1]] !== undefined && value.test(fields[list[1]]));
    }
    const comparison = /^([\w@][^=<>!]*)(>=|<=|!=|=|<|>)(.*)$/.exec(token);
    if (comparison && !token.startsWith('"')) {
      const [, name, operator] = comparison;
      const value = comparison[3] || unquote(tokens[at++]);
      return (fields) => {
        const actual = fields[name];
        if (actual === undefined) return false;
        if (operator === '=') return glob(value).test(actual);
        if (operator === '!=') return !glob(value).test(actual);
        const [a, b] = [Number(actual), Number(value)];
        return { '>': a > b, '>=': a >= b, '<': a < b, '<=': a <= b }[operator] ?? false;
      };
    }
    const text = unquote(token);
    // A phrase is looked for in the text as it is.
    if (token.startsWith('"') && !text.includes('*'))
      return (fields) => fields._raw.toLowerCase().includes(text.toLowerCase());
    const word = glob(text);
    return (fields) => fields._raw.split(/[^\p{L}\p{N}]+/u).some((segment) => word.test(segment));
  };
  const filter = all();
  if (at < tokens.length)
    throw new Error("Error in 'search' command: Unable to parse the search: unbalanced parentheses.");
  return filter;
}

/** A Splunk search head's REST API on this machine, for tests and local trials. */
export async function startFakeSplunk(options: FakeSplunkOptions = {}) {
  const state = {
    events: (options.events ?? []).map((event, i) => ({ ...event, cd: `7:${i * 64}` })),
    /** Answer this many searches as Splunk does when the user already runs as many as allowed. */
    busy: 0,
    /** Messages sent with the next search's rows. */
    messages: [] as { type: string; text: string }[],
  };
  const refuse = (status: number, type: string, text: string): FakeAnswer => ({
    status,
    payload: { messages: [{ type, text }] },
  });
  const run = (params: URLSearchParams): FakeAnswer => {
    if (state.busy-- > 0)
      return refuse(
        503,
        'FATAL',
        'The maximum number of concurrent historical searches on this instance has been reached.',
      );
    state.busy = 0;
    const [search, ...commands] = (params.get('search') ?? '').split('|').map((part) => part.trim());
    if (!search.startsWith('search ')) return refuse(400, 'FATAL', `Unknown search command '${search.split(' ')[0]}'.`);
    let filter: Filter;
    try {
      filter = parseSpl(search.slice(7));
    } catch (error) {
      return refuse(400, 'FATAL', (error as Error).message);
    }
    const [from, to] = [Number(params.get('earliest_time')) * 1000, Number(params.get('latest_time')) * 1000];
    let rows: Record<string, string>[] = state.events
      .filter(({ timeMs }) => timeMs >= from - 0.5 && timeMs < to - 0.5)
      .sort((a, b) => b.timeMs - a.timeMs)
      .map((event) => ({
        ...extract(event.raw),
        _raw: event.raw,
        _time: new Date(event.timeMs).toISOString().replace('Z', '+00:00'),
        _cd: event.cd,
        index: event.index ?? 'main',
        host: event.host ?? 'web-1',
        source: event.source ?? '/var/log/app.log',
        sourcetype: event.sourcetype ?? 'app',
        epoch: String(event.timeMs / 1000),
      }))
      .filter(filter);
    for (const command of commands) {
      const [name, argument] = command.split(/\s+/);
      if (name === 'head') rows = rows.slice(0, Number(argument));
      else if (command.startsWith('sort 100 -count')) rows.sort((a, b) => Number(b.count) - Number(a.count));
      else if (name === 'sort')
        rows = rows.sort((a, b) => Number(a.epoch) - Number(b.epoch)).slice(0, Number(argument));
      else if (name === 'fields') {
        const kept = [...command.slice(7).split(/,\s*/), 'epoch'];
        rows = rows.map((row) => Object.fromEntries(Object.entries(row).filter(([field]) => kept.includes(field))));
      } else if (command === 'eval logline_time=_time')
        rows = rows.map(({ epoch, ...row }) => ({ ...row, logline_time: Number(epoch).toFixed(6) }));
      else if (command.startsWith('eval logline_service=coalesce'))
        rows = rows.map((row) => ({
          ...row,
          logline_service: row.service ?? row['service.name'] ?? row.service_name ?? row.sourcetype,
        }));
      else if (command === 'stats count') rows = [{ count: String(rows.length) }];
      else if (command === 'stats count by logline_service') {
        const counts = new Map<string, number>();
        for (const row of rows) counts.set(row.logline_service, (counts.get(row.logline_service) ?? 0) + 1);
        rows = [...counts].map(([service, count]) => ({ logline_service: service, count: String(count) }));
      } else return refuse(400, 'FATAL', `Unknown search command '${name}'.`);
    }
    const lines: unknown[] = rows.map((result, offset) => ({
      preview: false,
      offset,
      ...(offset === rows.length - 1 ? { lastrow: true } : {}),
      result,
    }));
    if (!rows.length) lines.push({ preview: false, lastrow: true });
    if (state.messages.length) lines.push({ messages: state.messages.splice(0) });
    return { status: 200, payload: lines.map((line) => JSON.stringify(line)).join('\n') };
  };
  const expected = options.user
    ? `Basic ${Buffer.from(`${options.user}:${options.password ?? ''}`).toString('base64')}`
    : options.password
      ? `Bearer ${options.password}`
      : undefined;
  const fake = await startFakeHttp((request) => {
    if (!request.path.startsWith('/services/'))
      return { status: 200, payload: '<!doctype html><title>Splunk</title>', headers: { 'content-type': 'text/html' } };
    if (expected && request.headers.authorization !== expected)
      return refuse(401, 'WARN', 'call not properly authenticated');
    if (request.path === '/services/server/info')
      return {
        status: 200,
        payload: { entry: [{ name: 'server-info', content: { version: '9.4.1', serverName: 'sh-1' } }] },
      };
    const path = options.old ? '/services/search/jobs/export' : '/services/search/v2/jobs/export';
    if (request.path === path && request.method === 'POST') return run(new URLSearchParams(request.text));
    return refuse(404, 'ERROR', 'Not Found');
  });
  return { ...fake, state };
}
