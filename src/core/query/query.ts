import type { LogEvent } from '../types';
import { queryTokens } from './query-tokens';
import { RE2 } from 're2-wasm';
import { planRegex, type RegexPlan } from './regex-plan';
import { isStageToken, stageError } from './stage';

// Names that mean the same thing across logging libraries. A field filter tries
// the name exactly as typed first and only then the rest of its group, so
// `statusCode:200` works whether the log calls the field `status` or
// `statusCode`. Rewriting the name up front instead would break the common case
// where the user types what the column header shows.
const FIELD_GROUPS: string[][] = [
  ['level', 'severity', 'log.level', 'severityText', 'SeverityText'],
  ['message', 'msg', 'body', 'Body'],
  [
    'status',
    'statusCode',
    'status_code',
    'res.statusCode',
    'http.response.status_code',
    'attributes.http.response.status_code',
  ],
  [
    'service',
    'service_name',
    'serviceName',
    'service.name',
    'resource.service.name',
    'resource.attributes.service.name',
  ],
  ['logger', 'logger_name', 'log.logger'],
  ['method', 'req.method', 'http.request.method', 'attributes.http.request.method', 'http.method', 'requestMethod'],
  [
    'path',
    'req.url',
    'url.path',
    'url',
    'url.full',
    'http.route',
    'http.target',
    'http.url',
    'requestUrl',
    'requestUri',
    'uri',
  ],
  ['host', 'hostname', 'host.name'],
  ['environment', 'service.environment', 'deployment.environment.name'],
  ['requestId', 'request_id', 'req.id', 'http.request.id'],
  ['traceId', 'trace_id', 'trace.id', 'TraceId'],
  ['spanId', 'span_id', 'span.id', 'SpanId'],
  ['parentSpanId', 'parent_span_id', 'parentId'],
  ['durationMs', 'duration', 'duration_ms', 'responseTime'],
];

const FIELD_ALIASES = new Map(
  FIELD_GROUPS.flatMap((names) => names.map((name) => [name.toLowerCase(), names] as const)),
);

export interface Token {
  negate: boolean;
  field?: string;
  canonical?: string;
  value: string;
  regex?: SearchRegex | null;
  regexError?: string;
  /** Native expressions that answer `regex` faster: see regex-plan.ts. */
  regexPlan?: RegexPlan;
  /** Case-insensitive matcher for a free-text term, compiled once at parse time. */
  search?: RegExp;
  /** Whether the value is shaped like a range or comparison, so ordinary terms skip the numeric coercion. */
  compare?: boolean;
  /** Precomputed numeric comparison, when the token has one. */
  numericComparison?: { operator: '>' | '>=' | '<' | '<='; target: number };
  /** Precomputed numeric range, when the token has one. */
  numericRange?: [number, number];
  /** Precomputed timestamp range, in epoch milliseconds. */
  timestampRange?: [number, number];
  /** Precomputed duration for `last:` filters. */
  relativeMs?: number;
  /** For `changed:true` or `changed:false`, which answer the event must give. */
  changed?: boolean;
  /** A field value with `*`, such as `service:check*`: it matches the whole value, `*` standing for any text. */
  glob?: RegExp;
}
export type TokenGroup = Token[];
export type ParsedQuery = TokenGroup[];
type FieldValue = string | number | boolean | undefined;

// Fields whose values are not text to match, so `*` in them is not a wildcard.
const SPECIAL_FIELDS = new Set(['exists', 'last', 'timestamp', 'time', 'changed']);
/** Logline's own field names, as `canonicalField` gives them: the only field names usage counts may mention. */
export const BUILT_IN_FIELDS: ReadonlySet<string> = new Set([
  ...FIELD_GROUPS.map((names) => names[0]),
  ...SPECIAL_FIELDS,
]);

function groupFor(field: string): string[] | undefined {
  const lower = String(field).toLowerCase();
  return FIELD_ALIASES.get(lower);
}

export function canonicalField(field: string): string {
  return groupFor(field)?.[0] ?? field;
}

/** The names a field filter reads, in order: the one typed, then the others of its group. */
export function fieldNames(field: string): string[] {
  return [...new Set([field, ...(groupFor(field) ?? [])])];
}

/** The filters of a search. The summary stage it may end in chooses no logs, so it is left out: see stage.ts. */
export function parseQuery(input = ''): ParsedQuery {
  const tokens = queryTokens(input);
  const groups: TokenGroup[] = [[]];
  for (const token of tokens) {
    if (token === 'OR' || token === 'or') groups.push([]);
    else if (!isStageToken(token)) groups.at(-1)!.push(parseToken(token));
  }
  return groups.filter((group) => group.length);
}

interface CompiledRegex {
  regex: SearchRegex | null;
  error?: string;
  plan?: RegexPlan;
}

const wrapperOf = (re2: RE2) => (re2 as unknown as { wrapper: { delete(): void } }).wrapper;
// A pattern no query holds any more is freed when it is collected, if it was not freed before.
const freeRegex = new FinalizationRegistry<{ re2?: RE2 }>((compiled) => {
  if (compiled.re2) wrapperOf(compiled.re2).delete();
});

/**
 * A search's expression, compiled by RE2. RE2 compiles into WebAssembly memory that garbage collection never
 * frees, and the module stops working once its fixed heap is full, which some thousands of patterns compiled
 * between two turns of the event loop used to do. So a pattern is freed as soon as it leaves the cache of recent
 * ones, and compiled again if a query held elsewhere, such as a watched search, still uses it.
 */
export class SearchRegex {
  private readonly compiled: { re2?: RE2 };

  /** Throws for a pattern RE2 does not accept. */
  constructor(
    private readonly source: string,
    private readonly flags: string,
  ) {
    this.compiled = { re2: new RE2(source, flags) };
    freeRegex.register(this, this.compiled);
  }

  test(text: string): boolean {
    const re2 = (this.compiled.re2 ??= new RE2(this.source, this.flags));
    // Global and sticky expressions carry a cursor between calls.
    re2.lastIndex = 0;
    return re2.test(text);
  }

  /** Free the compiled pattern; the next test compiles it again. */
  release(): void {
    const { re2 } = this.compiled;
    this.compiled.re2 = undefined;
    if (re2) wrapperOf(re2).delete();
  }
}

// Each refresh and keystroke parses its search again, and RE2 takes about a millisecond to compile a pattern,
// so the last few patterns are kept compiled.
const compiledRegexes = new Map<string, CompiledRegex>();
const COMPILED_REGEXES = 32;

function compileRegex(source: string, flags: string): CompiledRegex {
  const key = `${flags}/${source}`;
  let compiled = compiledRegexes.get(key);
  if (compiled) compiledRegexes.delete(key);
  else {
    try {
      compiled = { regex: new SearchRegex(source, flags), plan: planRegex(source, flags) };
    } catch {
      compiled = { regex: null, error: 'Unsupported or invalid regular expression syntax.' };
    }
  }
  compiledRegexes.set(key, compiled);
  if (compiledRegexes.size > COMPILED_REGEXES) {
    const oldest = compiledRegexes.keys().next().value!;
    compiledRegexes.get(oldest)!.regex?.release();
    compiledRegexes.delete(oldest);
  }
  return compiled;
}

// Levels from the quietest to the most severe, for `level:>=error`; other names a log uses for the same levels.
const LEVEL_ORDER = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];
const LEVEL_NAMES: Record<string, string> = { warning: 'warn', err: 'error', critical: 'fatal', crit: 'fatal' };

/**
 * A level compared with another, such as `level:>=error`, as the expression matching the levels at or past it:
 * `/^(?:error|fatal)$/i`. Any other value, or a level Logline does not know, is left as it is.
 */
function levelsCompared(canonical: string | undefined, value: string): string {
  const comparison = canonical === 'level' ? value.match(/^(>=|<=|>|<)\s*([a-z]+)$/i) : null;
  if (!comparison) return value;
  const name = comparison[2].toLowerCase();
  const at = LEVEL_ORDER.indexOf(LEVEL_NAMES[name] ?? name);
  if (at < 0) return value;
  const operator = comparison[1];
  const levels = LEVEL_ORDER.filter((_, index) =>
    operator === '>=' ? index >= at : operator === '>' ? index > at : operator === '<=' ? index <= at : index < at,
  );
  // Each level with the other names logs give it, so `warning` and `critical` events match too.
  const names = levels.flatMap((level) => [
    level,
    ...Object.keys(LEVEL_NAMES).filter((alias) => LEVEL_NAMES[alias] === level),
  ]);
  return names.length ? `/^(?:${names.join('|')})$/i` : '/$^/';
}

/** One term of a search, as `parseQuery` reads it. */
export function parseToken(token: string): Token {
  let negate = token.startsWith('-');
  if (negate) token = token.slice(1);
  // Only a bare identifier before the colon names a field, so pasted values that
  // contain a colon (URLs, timestamps, "host:port") stay free-text searches.
  const match = token.match(/^@?([A-Za-z_][A-Za-z0-9_.]*):(.+)$/);
  let field: string | undefined;
  let value = token;
  if (match && !match[2].startsWith('//')) {
    field = match[1];
    value = match[2];
  }
  const canonical = field === undefined ? undefined : canonicalField(field);
  const quoted = value.startsWith('"') && value.endsWith('"');
  if (quoted) {
    try {
      value = JSON.parse(value);
    } catch {
      value = value.slice(1, -1);
    }
  }
  // Compiled once here, at parse time, rather than once per event in matchesQuery.
  let regex: SearchRegex | null | undefined;
  // Only treat slash-delimited input as a regex when the suffix is made of
  // JavaScript regex flags. A literal route such as path:/api/users otherwise
  // looks like a regex with an invalid "users" flag suffix. Valid JavaScript
  // flags that RE2 lacks (d, v) are still reported as unsupported.
  value = quoted ? value : levelsCompared(canonical, value);
  const regexMatch = quoted ? null : value.match(/^\/(.+)\/([dgimsuvy]*)$/);
  let regexError: string | undefined;
  let regexPlan: RegexPlan | undefined;
  if (regexMatch) {
    const unsupported = [...new Set(regexMatch[2].split('').filter((flag) => !'gimsuy'.includes(flag)))];
    if (unsupported.length)
      regexError = `Unsupported regular expression flag${unsupported.length === 1 ? '' : 's'}: ${unsupported.join(', ')}`;
    if (regexError) regex = null;
    else {
      const compiled = compileRegex(regexMatch[1], regexMatch[2].includes('u') ? regexMatch[2] : `${regexMatch[2]}u`);
      regex = compiled.regex;
      regexError = compiled.error;
      regexPlan = compiled.plan;
    }
  }
  // Regex syntax and input are case-sensitive unless the expression uses /i.
  // Lowercasing a pattern also changes escapes such as \D into \d.
  if (canonical !== 'exists' && regex === undefined) value = value.toLowerCase();
  // Testing an /i regex against each field beats lower-casing a joined copy of
  // level + message + raw for every event. A term containing a space could span
  // the joining spaces, so those keep the original joined comparison.
  let search: RegExp | undefined;
  if (field === undefined && regex === undefined && value && !value.includes(' ')) {
    try {
      // An unquoted `*` stands for any text, as in `connect*`, as it does in Datadog.
      const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      search = new RegExp(quoted ? escaped : escaped.replaceAll('\\*', '.*'), 'i');
    } catch {
      search = undefined;
    }
  }
  const comparison = !quoted && value.match(/^(>=|<=|>|<)\s*(-?\d+(?:\.\d+)?)$/);
  const numericComparison = comparison
    ? {
        operator: comparison[1] as '>' | '>=' | '<' | '<=',
        target: Number(comparison[2]),
      }
    : undefined;
  const range = !quoted && value.match(/^\[(-?\d+(?:\.\d+)?)\s+to\s+(-?\d+(?:\.\d+)?)\]$/);
  const numericRange = range ? ([Number(range[1]), Number(range[2])] as [number, number]) : undefined;
  const compare =
    !quoted && (numericComparison !== undefined || numericRange !== undefined || /^\[.*\s+to\s+.*\]$/.test(value));
  const timestampRange =
    (canonical === 'timestamp' || canonical === 'time') && !quoted
      ? value.match(/^\[([^\s]+)\s+to\s+([^\]]+)\]$/i)
      : null;
  const parsedTimestampRange = timestampRange
    ? ([timeBound(timestampRange[1], -Infinity), timeBound(timestampRange[2], Infinity)] as [number, number])
    : undefined;
  const last = canonical === 'last' ? value.match(/^(\d+)(s|m|h|d)$/) : null;
  const relativeMs = last
    ? Number(last[1]) * ({ s: 1000, m: 60000, h: 3600000, d: 86400000 } as Record<string, number>)[last[2]]
    : undefined;
  const changed = canonical === 'changed' && /^(?:true|false)$/.test(value) ? value === 'true' : undefined;
  const glob =
    field !== undefined &&
    !quoted &&
    regex === undefined &&
    !compare &&
    value.includes('*') &&
    !SPECIAL_FIELDS.has(canonical!)
      ? new RegExp(
          `^${value
            .split('*')
            .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            .join('.*')}$`,
          's',
        )
      : undefined;
  return {
    negate,
    field,
    canonical,
    value,
    regex,
    regexError,
    regexPlan,
    search,
    compare,
    numericComparison,
    numericRange,
    timestampRange: parsedTimestampRange,
    relativeMs,
    changed,
    ...(glob ? { glob } : {}),
  };
}

/** One end of a `timestamp:[… TO …]` range; `*` leaves that end open. */
function timeBound(text: string, open: number): number {
  return text.trim() === '*' ? open : Date.parse(text);
}

/** Return a user-facing parse error for a query before it reaches the store. */
export function queryError(input = ''): string | undefined {
  for (const group of parseQuery(input)) for (const token of group) if (token.regexError) return token.regexError;
  return stageError(input);
}

/** Whether a query has a `changed:` term, whose answer depends on the working tree rather than the event alone. */
export function usesChangedScope(query: ParsedQuery): boolean {
  return query.some((group) => group.some((token) => token.changed !== undefined));
}

/**
 * Whether an event matches a query. `changed` answers `changed:true` (the
 * event came from code changed since the last commit); without it, no event
 * came from changed code.
 */
export function matchesQuery(
  event: LogEvent,
  input: string | ParsedQuery,
  queryNow?: number,
  changed?: (event: LogEvent) => boolean,
): boolean {
  const groups = Array.isArray(input) ? input : parseQuery(input);
  if (!groups.length) return true;
  return groups.some((group) =>
    group.every((token) => {
      if (token.changed !== undefined) {
        const matched = (changed?.(event) ?? false) === token.changed;
        return token.negate ? !matched : matched;
      }
      if (token.canonical === 'last') {
        const matched =
          token.relativeMs !== undefined && (event.timestampMs ?? 0) >= (queryNow ?? Date.now()) - token.relativeMs;
        return token.negate ? !matched : matched;
      }
      if (token.canonical === 'exists') {
        const present = getField(event, token.value) !== undefined;
        return token.negate ? !present : present;
      }
      if (token.canonical === 'timestamp' || token.canonical === 'time') {
        let matched: boolean;
        if (token.timestampRange)
          matched =
            (event.timestampMs ?? 0) >= token.timestampRange[0] && (event.timestampMs ?? 0) <= token.timestampRange[1];
        else matched = (event.timestamp ?? '').toLowerCase().includes(token.value);
        return token.negate ? !matched : matched;
      }
      // Free text never reaches the numeric or status branches below, so it skips
      // straight to the substring test instead of coercing a long joined string.
      if (token.search) {
        const found =
          (event.level !== undefined && token.search.test(event.level)) ||
          (event.message !== undefined && token.search.test(event.message)) ||
          (event.raw !== undefined && token.search.test(event.raw));
        return token.negate ? !found : found;
      }
      const actualValue: FieldValue = token.field
        ? getField(event, token.field)
        : `${event.level} ${event.message} ${event.raw}`;
      const actual = token.regex === undefined ? String(actualValue ?? '').toLowerCase() : String(actualValue ?? '');
      let matched: boolean | undefined;
      const numeric = token.compare && actual !== '' ? Number(actual) : NaN;
      const isNumeric = Number.isFinite(numeric);
      if (token.regex !== undefined) {
        const plan = token.regexPlan;
        if (!token.regex) matched = false;
        else if (plan?.native) matched = plan.native.test(actual);
        // Text without what every match contains cannot match, and costs no call into RE2.
        else if (plan?.prefilter && !plan.prefilter.test(actual)) matched = false;
        else matched = token.regex.test(actual);
      } else if (token.field && isNumeric && token.numericComparison) {
        const { operator, target } = token.numericComparison;
        matched =
          operator === '>'
            ? numeric > target
            : operator === '>='
              ? numeric >= target
              : operator === '<'
                ? numeric < target
                : numeric <= target;
      } else if (token.field && isNumeric && token.numericRange) {
        matched = numeric >= token.numericRange[0] && numeric <= token.numericRange[1];
      } else if (token.field && isNumeric && token.compare) {
        // Preserve the old behavior for malformed numeric ranges: a numeric
        // field must not fall back to a substring match for a comparison token.
        matched = false;
      }
      if (matched === undefined && token.glob) matched = actualValue !== undefined && token.glob.test(actual);
      if (matched === undefined) {
        if (token.canonical === 'status' && /^\dxx$/.test(token.value)) matched = actual.startsWith(token.value[0]);
        else if (token.canonical === 'status' && /^\d{3}$/.test(token.value)) matched = actual === token.value;
        else matched = actual.includes(token.value);
      }
      return token.negate ? !matched : matched;
    }),
  );
}

// 'time' has no matching `.time` property on LogEvent (only `.timestamp`
// does) — this always returns undefined for it, same as the original
// `event[field]` lookup did. The 'timestamp'/'time' canonical fields are
// actually handled earlier in matchesQuery, so this path is effectively only
// reachable via `exists:time`, which was already a no-op before this file
// had types.
function readField(event: LogEvent, field: string): FieldValue {
  if (field === 'id') return event.id;
  if (field === 'timestampMs') return event.timestampMs;
  if (field === 'level') return event.level;
  if (field === 'message') return event.message;
  if (field === 'stream') return event.stream;
  if (field === 'timestamp') return event.timestamp;
  if (field === 'serverId') return event.serverId;
  if (field === 'server') return event.server;
  if (field === 'sessionId') return event.sessionId;
  if (field === 'taskName') return event.taskName;
  if (field === 'taskType') return event.taskType;
  if (field === 'taskState') return event.taskState;
  if (field === 'dependencies') return event.dependencies?.join(', ');
  if (field === 'dependencyState') return event.dependencyState;
  if (field === 'exitReason') return event.exitReason;
  if (field === 'time') return undefined;
  return event.fields && Object.hasOwn(event.fields, field) ? event.fields[field] : undefined;
}

/** Fields every event has of its own, which no logged value of the same name replaces. */
export const EVENT_PROPERTIES: ReadonlySet<string> = new Set([
  'id',
  'timestampMs',
  'level',
  'message',
  'stream',
  'timestamp',
  'serverId',
  'server',
  'sessionId',
  'taskName',
  'taskType',
  'taskState',
  'dependencies',
  'dependencyState',
  'exitReason',
  'time',
]);

/**
 * Reads the first number an event has for any of these fields or their aliases, as `getField` would find
 * them, with the aliases worked out once rather than for every event. For a loop over many events.
 */
export function numberReader(fields: readonly string[]): (event: LogEvent) => number | undefined {
  const names = [...new Set(fields.flatMap((field) => [field, ...(groupFor(field) ?? [])]))];
  const special = names.filter((name) => EVENT_PROPERTIES.has(name));
  const plain = names.filter((name) => !EVENT_PROPERTIES.has(name));
  const number = (value: FieldValue) => {
    if (value === undefined || value === null || value === '') return undefined;
    const result = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(result) ? result : undefined;
  };
  return (event) => {
    const values = event.fields;
    if (values)
      for (const name of plain) {
        if (!Object.hasOwn(values, name)) continue;
        const result = number(values[name]);
        if (result !== undefined) return result;
      }
    for (const name of special) {
      const result = number(readField(event, name));
      if (result !== undefined) return result;
    }
    if (values?.tags === undefined) return undefined;
    for (const field of fields) {
      const result = number(tagValue(event, field));
      if (result !== undefined) return result;
    }
    return undefined;
  };
}

/** Like `numberReader`, for a field whose value is an id: the first non-empty value, as text. */
export function textReader(field: string): (event: LogEvent) => string | undefined {
  const names = [field, ...(groupFor(field) ?? []).filter((name) => name !== field)];
  return (event) => {
    const values = event.fields;
    if (!values) return undefined;
    for (const name of names) {
      if (!Object.hasOwn(values, name)) continue;
      const value = values[name];
      if ((typeof value === 'string' && value) || typeof value === 'number') return String(value);
    }
    const tag = values.tags === undefined ? undefined : tagValue(event, field);
    return tag || undefined;
  };
}

export function getField(event: LogEvent, field: string): FieldValue {
  const direct = readField(event, field);
  if (direct !== undefined) return direct;
  for (const name of groupFor(field) ?? []) {
    const value = readField(event, name);
    if (value !== undefined) return value;
  }
  return tagValue(event, field);
}

/**
 * A tag for a field the event does not have, such as `env` from `env:prod` in a Datadog log's `tags`, so
 * `env:prod` filters as it does in Datadog. A tag given several times has its values joined with commas.
 */
function tagValue(event: LogEvent, field: string): string | undefined {
  const tags = event.fields?.tags;
  const prefix = `${field}:`;
  if (typeof tags !== 'string' || !tags.includes(prefix)) return undefined;
  let value: string | undefined;
  for (const tag of tags.split(','))
    if (tag.startsWith(prefix))
      value = value === undefined ? tag.slice(prefix.length) : `${value},${tag.slice(prefix.length)}`;
  return value;
}
