// Turns a Logline search into SPL. Words are looked for anywhere in a log's
// text, and a field in the ones Splunk extracts, matching any part of a value
// without case, as Logline does. A search matches at least every log Logline
// would, since fetched logs are filtered again with the whole search.
import { pushDown, termGroups, typedValue, LEVEL_CODES } from './pushdown';
import { canonicalField, fieldNames, type Token } from './query';

export interface SplunkQuery {
  /** The whole search, as Splunk's search bar takes it. */
  query: string;
  pushed: string[];
  local: string[];
}

/** The names Splunk's own source types give a field, beside the ones Logline reads it by. */
const SPLUNK_NAMES: Record<string, string[]> = {
  level: ['log_level'],
  service: ['sourcetype'],
  path: ['uri_path'],
};

/**
 * How a log without a level field says its level: words of its text, or an access log's status. A log that says
 * none is shown as info, so info is left to Logline.
 */
const LEVEL_TEXT: Record<string, string> = {
  fatal: 'fatal OR ftl OR critical OR crit OR alert OR emerg OR panic',
  error: 'error OR err OR severe OR status>=500',
  warn: 'warn OR warning OR wrn OR (status>=400 status<500)',
  debug: 'debug OR dbg',
  trace: 'trace OR trc',
};
/** The other names a level field gives each level. */
const LEVEL_NAMES: Record<string, string[]> = { warn: ['warning'], fatal: ['critical'] };

const any = (terms: string[]) => (terms.length === 1 ? terms[0] : `(${terms.join(' OR ')})`);
const not = (term: string) => `NOT ${term}`;
const NAME = /^[A-Za-z_]\w*(?:\.\w+)*$/;

/** The fields a filter looks at, Logline's names first, or undefined for a name Splunk would not read as one. */
function fields(token: Token): string[] | undefined {
  const name = token.field!.replace(/^@/, '');
  if (!NAME.test(name)) return undefined;
  return [...new Set([...fieldNames(name), ...(SPLUNK_NAMES[canonicalField(name)] ?? [])])];
}

/**
 * Leaves out the logs whose field matches. Logline reads the first of a field's names a log has, so a log that has
 * another value under one of them may be one it shows, and is kept for it to decide.
 */
function without(names: string[], pattern: string): string {
  const found = any(names.map((name) => `${name}="${pattern}"`));
  if (names.length === 1) return not(found);
  return not(`(${found} ${not(any(names.map((name) => `${name}!="${pattern}"`)))})`);
}

/**
 * Free text as the words in it. Splunk finds a log by the words of its text, split at punctuation, so a phrase is
 * sent as its words, each a part of one, and Logline then looks for the phrase.
 */
function words(token: Token, text: string): string | undefined {
  const value = typedValue(text, token);
  const parts = [...new Set(value.match(/[A-Za-z0-9]+/g) ?? [])].map((part) => `*${part}*`);
  if (!parts.length) return undefined;
  if (!token.negate) return parts.join(' ');
  // Leaving out logs with each word would leave out more than those with the phrase.
  return /^[A-Za-z0-9]+$/.test(value) ? not(parts[0]) : undefined;
}

function level(token: Token, names: string[]): string | undefined {
  const text = LEVEL_TEXT[token.value];
  if (!text) return undefined;
  const values = [token.value, ...(LEVEL_NAMES[token.value] ?? []), String(LEVEL_CODES[token.value])];
  const named = names.map((name) => `${name} IN (${values.join(', ')})`);
  if (token.negate) return not(any(named));
  return `(${named.join(' OR ')} OR (${not(any(names.map((name) => `${name}=*`)))} (${text})))`;
}

function term(token: Token, text: string): string | undefined {
  if (token.changed !== undefined || token.regex !== undefined) return undefined;
  if (['last', 'timestamp', 'time'].includes(token.canonical ?? '')) return undefined;
  if (token.field === undefined) return token.value ? words(token, text) : undefined;
  if (token.canonical === 'exists') {
    // Every log Logline shows has these, whether or not Splunk extracts them.
    if (['level', 'message', 'service'].includes(canonicalField(token.value))) return undefined;
    const names = fields({ ...token, field: token.value });
    if (!names) return undefined;
    // A log with only the name Splunk gives a field does not have it for Logline.
    if (token.negate) return not(any(fieldNames(names[0]).map((name) => `${name}=*`)));
    return any(names.map((name) => `${name}=*`));
  }
  const names = fields(token);
  if (!names) return undefined;
  if (token.canonical === 'level') return level(token, names);
  // A log's message is often its text, which is no field in Splunk, so its words are looked for there.
  if (token.canonical === 'message' && !token.negate) return token.compare ? undefined : words(token, text);
  let found: string[];
  if (token.numericComparison) {
    const { operator, target } = token.numericComparison;
    if (!['>', '>=', '<', '<='].includes(operator)) return undefined;
    found = names.map((name) => `${name}${operator}${target}`);
  } else if (token.numericRange) {
    const [low, high] = token.numericRange;
    found = names.map((name) => `(${name}>=${low} ${name}<=${high})`);
  } else if (token.compare) {
    return undefined;
  } else if (token.canonical === 'status' && /^\dxx$/.test(token.value)) {
    const low = Number(token.value[0]) * 100;
    found = names.map((name) => `(${name}>=${low} ${name}<=${low + 99})`);
  } else {
    const value = typedValue(text, token);
    // Splunk ignores the case of plain letters only, and reads a value it extracted, not one JSON escaped.
    if (!/^[ -~]+$/.test(value) || /["\\]/.test(value)) return undefined;
    // A log of its own service is shown with that, not its source type, so leaving out both would leave out more.
    if (token.negate && token.canonical === 'service') return undefined;
    // `*` stands for any text, as it does in Logline.
    const pattern = value.includes('*') ? value : `*${value}*`;
    if (token.negate) {
      // Of a message's names, only these come before the others a log may be shown with.
      const own = token.canonical === 'message' ? ['message', 'msg'] : [];
      return without(own.includes(names[0]) ? own : fieldNames(names[0]), pattern);
    }
    return any(names.map((name) => `${name}="${pattern}"`));
  }
  // Numbers negated are left to Logline, which also matches logs without the field.
  return token.negate ? undefined : any(found);
}

/** The indexes every search reads: the connection's, or all its user may search. */
export function splunkScope(indexes: readonly string[] | undefined): string {
  if (!indexes?.length) return 'index=*';
  return indexes.length === 1 ? `index=${indexes[0]}` : `index IN (${indexes.join(', ')})`;
}

/** Translate a search into SPL over the connection's indexes. */
export function splunkQuery(input: string, indexes?: readonly string[]): SplunkQuery {
  const { branches, pushed, local, unrestricted } = pushDown(termGroups(input), term);
  const scope = `search ${splunkScope(indexes)}`;
  // Splunk reads OR before AND, so each side of one is kept together.
  const filter = unrestricted
    ? ''
    : branches.length > 1
      ? `(${branches.map((terms) => (terms.length === 1 ? terms[0] : `(${terms.join(' ')})`)).join(' OR ')})`
      : (branches[0] ?? []).join(' ');
  return { query: filter ? `${scope} ${filter}` : scope, pushed, local };
}

/** Commands that choose and read logs. Others can write, send, or run something, or return a table. */
const READING = new Set(
  (
    'search where regex rex eval fields rename head tail reverse sort dedup spath extract kv xmlkv makemv mvexpand ' +
    'mvcombine nomv fillnull filldown lookup iplocation replace convert tags typer eventtypes multikv transaction'
  ).split(' '),
);
/** What a pipe may not lead to even inside quotes, in case Splunk reads the quotes another way. */
const WRITING =
  /[|[]\s*(delete|collect|mcollect|meventcollect|outputlookup|outputcsv|sendemail|sendalert|script|runshellscript)\b/i;

/** The first command of a typed search that does more than read logs, or undefined. */
function refused(query: string): string | undefined {
  const writing = WRITING.exec(query);
  if (writing) return writing[1];
  let quoted = false;
  for (let at = 0; at < query.length; at++) {
    const char = query[at];
    if (char === '\\') at++;
    else if (char === '"') quoted = !quoted;
    else if (quoted) continue;
    // A macro can hold any command.
    else if (char === '`') return '`';
    else if (char === '|' || char === '[') {
      const command = /^\s*\|?\s*([\w-]*)/.exec(query.slice(at + 1))![1];
      if (!READING.has(command.toLowerCase())) return command || char;
    }
  }
  return undefined;
}

/** What a typed search says before its first pipe, without quoted text and subsearches: where it names its indexes. */
function baseSearch(query: string): string {
  let text = '';
  let depth = 0;
  for (const [token] of query.matchAll(/\\.|"(?:\\.|[^"\\])*"?|[^"\\]/gs)) {
    if (token === '|' && !depth) break;
    if (token === '[') depth++;
    text += depth || token.length > 1 ? ' ' : token;
    if (token === ']') depth = Math.max(0, depth - 1);
  }
  return text;
}

/**
 * A search typed in SPL. One that starts with `|` goes on from the connection's indexes, and one that names no
 * index reads them. Only commands that read logs are sent.
 */
export function nativeSplunkQuery(input: string, indexes?: readonly string[]): string {
  const text = input.trim();
  const scope = splunkScope(indexes);
  const typed = text.replace(/^search\s+/i, '');
  // Splunk reads OR before AND, so the indexes go with all of what was typed.
  const query =
    !text || text === '*'
      ? `search ${scope}`
      : /(?:^|[\s(])index\s*(?:!?=|IN\b)/i.test(baseSearch(typed))
        ? `search ${typed}`
        : `search ${scope} ${typed}`;
  const command = refused(query);
  if (command === '`')
    throw new Error('Logline does not run macros in a Splunk search, since one can hold any command.');
  if (command !== undefined)
    throw new Error(`Logline runs only searches that read logs, and "${command}" is not a command it sends to Splunk.`);
  return query;
}
