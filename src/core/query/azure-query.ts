// Turns a Logline search into KQL, for the tables azure-source.ts reads as one.
// Words are looked for in the text of the whole row, and a field in the value
// beside its name there, wherever a table keeps it: a column, a custom
// property, or the JSON a container printed. The query matches at least every
// row the search does, since the fetched logs are filtered again with the
// whole search: a term is made looser where KQL and Logline read a row
// differently, and a negated one is sent only where they read it the same.
import { AZURE_TABLES } from '../connections/azure';
import type { LogEvent } from '../types';
import { azureSource, kqlString } from './azure-source';
import { pushDown, re2Literal, termGroups, typedValue } from './pushdown';
import { EVENT_PROPERTIES, fieldNames, matchesQuery, type Token } from './query';

export interface AzureQuery {
  /** The query, as steps that follow the connection's tables: `| where …`; empty when it matches every log. */
  filter: string;
  pushed: string[];
  local: string[];
}

const LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];
/** Columns a fetched log is shown without: what every row of a workspace shares, and what other fields say. */
export const HIDDEN_COLUMNS: ReadonlySet<string> = new Set([
  'TimeGenerated',
  'TenantId',
  'SourceSystem',
  'IKey',
  'ResourceGUID',
  '_BilledSize',
  '_IsBillable',
  'Message',
  'Properties',
  'Measurements',
  'LogMessage',
  'Details',
  'logTable',
  'logRow',
  'logText',
]);
/**
 * Names a property of a log cannot have beside the event's own fields; one that has is kept under `attributes.`.
 * `tags` is among them because Logline reads tags in it.
 */
export const RESERVED_NAMES: ReadonlySet<string> = new Set([
  'timestamp',
  'level',
  'message',
  'service',
  'severity',
  'msg',
  'event',
  'name',
  'time',
  'ts',
  'datetime',
  'timeMillis',
  'contextMap',
  'tags',
  'stack',
]);
// What a fetched log says that its row does not: names Logline adds, which almost every log has.
const ADDED = ['timestamp', 'stack', 'attributes.', 'type'];

const any = (terms: string[]) => (terms.length === 1 ? terms[0] : `(${terms.join(' or ')})`);
const all = (terms: string[]) => (terms.length === 1 ? terms[0] : `(${terms.join(' and ')})`);
/** Whether text is the same inside a JSON string, whoever writes the JSON. */
const plain = (text: string) => /^[\w .,:;/()[\]{}|*?!=~@#$%^-]*$/.test(text);
const inJson = (text: string) => JSON.stringify(text).slice(1, -1);
const levelIn = (levels: string[]) => (levels.length ? `level in (${levels.map(kqlString).join(', ')})` : 'false');

/** Rows without a message, whose shown message Logline writes from their fields: `status=200 route=/pay`. */
function withoutMessage(text: string): string {
  // Punctuation of that text, the path of a nested field, or the length of a list is not in the row.
  const written =
    !plain(text) || /[\s=[\]{}]|(?:^|\D)\.|\.(?:\D|$)|^\d{1,4}$/.test(text) || 'items null'.includes(text);
  return written ? 'isempty(message)' : `(isempty(message) and logText contains ${kqlString(text)})`;
}

/**
 * Free text in any part of a log. Undefined for text the row may not say though the log does: one of the names
 * Logline adds, or JSON punctuation, whose order and spacing are the store's.
 */
function words(text: string, tables: readonly string[]): string | undefined {
  const punctuation = /^[-+\d.eE truefalsn{}[\],:]*$/.test(text) && /^[{}[\],:]|[{}[\],:]$/.test(text);
  if (text.includes('"') || punctuation) return undefined;
  // A moved property is `attributes.name` in the log and `name` in the row.
  const dot = text.indexOf('.') + 1;
  let rest = dot && 'attributes.'.endsWith(text.slice(0, dot).toLowerCase()) ? text.slice(dot) : text;
  // Logline joins level, message, and JSON line with spaces to look for a phrase.
  rest = rest.replace(/ \{?$/, '');
  if (!rest || ADDED.some((name) => name.includes(rest.toLowerCase()))) return undefined;
  const found = [`logText contains ${kqlString(rest)}`];
  // A message is searched as it reads, too, not only as JSON writes it.
  if (!plain(rest)) found.push(`message contains ${kqlString(rest)}`);
  const space = text.indexOf(' ');
  if (space >= 0) {
    const levels = LEVELS.filter((level) => level.endsWith(text.slice(0, space).toLowerCase()));
    const start = text.slice(space + 1).replace(/ ?\{?$/, '');
    if (levels.length)
      found.push(start ? all([levelIn(levels), `message startswith ${kqlString(start)}`]) : levelIn(levels));
  }
  if (withoutMessage(text) === 'isempty(message)') found.push('isempty(message)');
  // A stack is written from an exception's parsed frames: `    at Shop.Pay (Pay.cs:42)`.
  if (tables.includes('AppExceptions') && /[\s():\\]/.test(rest)) {
    const parts = rest.includes('\\')
      ? []
      : rest.split(/[\s():]+/).filter((part) => part && !'at'.includes(part.toLowerCase()));
    found.push(all(['logTable == "AppExceptions"', ...parts.map((part) => `logText contains ${kqlString(part)}`)]));
  }
  return any(found);
}

function freeText(token: Token, text: string, tables: readonly string[]): string | undefined {
  const value = typedValue(text, token);
  // An unquoted `*` stands for any text.
  const quoted = text.replace(/^-/, '').startsWith('"');
  if (token.negate) {
    // Left out only where the level or the message, which a log is always shown with, has the text.
    if (!value.trim() || !plain(value) || (!quoted && value.includes('*'))) return undefined;
    const levels = LEVELS.filter((level) => level.includes(value.toLowerCase()));
    return `not(${any([...(levels.length ? [levelIn(levels)] : []), `message contains ${kqlString(value)}`])})`;
  }
  const parts = quoted ? [value] : value.split('*');
  const found = parts.filter(Boolean).flatMap((part) => words(part, tables) ?? []);
  return found.length ? all(found) : undefined;
}

// Any part of a JSON string.
const ANY = String.raw`(?:[^"\\]|\\.)*`;
const literal = (text: string) => re2Literal(inJson(text).replaceAll('*', '\u0000')).replaceAll('\u0000', '\\*');

/** Rows whose text has a value matching `pattern` beside any of these names, at any depth. */
function beside(names: string[], pattern: string): string {
  // The last part of a dotted name: `a.b` is a key of its own, or `b` in the object `a`.
  const keys = [...new Set(names.map((name) => literal(name.split('.').at(-1)!)))];
  const key = keys.length === 1 ? keys[0] : `(?:${keys.join('|')})`;
  return `logText matches regex ${kqlString(String.raw`(?is)"(?:[^"]*\.)?${key}":\s*${pattern}`)}`;
}

/** The value a log is certain to have for a field, as text: its column, or its custom property of that name. */
function own(name: string, tables: readonly string[]): string {
  const key = `[${kqlString(name)}]`;
  const places = [
    `logRow${key}`,
    ...(tables.some((table) => table.startsWith('App'))
      ? [`logRow.Properties${key}`, `logRow.Measurements${key}`]
      : []),
    ...(tables.includes('ContainerLogV2') ? [`logRow.LogMessage${key}`] : []),
  ].map((place) => `tostring(${place})`);
  return places.length === 1 ? places[0] : `coalesce(${places.join(', ')})`;
}

/** Text in a value, or for `*` patterns the whole of it. */
function textIn(expression: string, value: string, glob: boolean): string {
  if (!glob) return `${expression} contains ${kqlString(value)}`;
  return `${expression} matches regex ${kqlString(`(?is)^${re2Literal(value)}$`)}`;
}

function comparison(token: Token, number: string): string | undefined {
  if (token.numericComparison) return `${number} ${token.numericComparison.operator} ${token.numericComparison.target}`;
  if (token.numericRange) return `(${number} >= ${token.numericRange[0]} and ${number} <= ${token.numericRange[1]})`;
  return undefined;
}

function fieldTerm(token: Token, text: string, tables: readonly string[]): string | undefined {
  const name = token.field!;
  const { canonical, negate } = token;
  if (!token.value || canonical === 'last' || canonical === 'timestamp' || canonical === 'time') return undefined;
  if (name === 'level' || name === 'severity') {
    // The levels the term matches, which are few, so comparisons and patterns need no translation.
    const matched = LEVELS.filter((level) => matchesQuery({ level } as LogEvent, [[token]]));
    return levelIn(matched);
  }
  if (token.regex !== undefined) return undefined;
  const value = typedValue(text, token);
  const glob = token.glob !== undefined;
  if (name === 'service') {
    if (token.compare) return undefined;
    const found = textIn('service', value, glob);
    return negate ? `not(${found})` : found;
  }
  if (name === 'message' || name === 'msg') {
    if (token.compare) return undefined;
    // Logline keeps the first 512 characters of a message as its text; the rest is in the inspector.
    if (negate)
      return glob || !value.trim() ? undefined : `not(substring(message, 0, 256) contains ${kqlString(value)})`;
    const parts = (glob ? value.split('*') : [value]).filter(Boolean);
    return parts.length
      ? all(parts.map((part) => any([`message contains ${kqlString(part)}`, withoutMessage(part)])))
      : undefined;
  }
  if (canonical === 'exists') {
    const names = fieldNames(value);
    if (negate || names.some(outside)) return undefined;
    return beside(names, '');
  }
  const names = [...fieldNames(name), ...(/^type$/i.test(name) ? ['logTable'] : [])];
  if (names.some(outside)) return undefined;
  const exact = own(name, tables);
  // The log keeps these under another name, or not at all, so the row cannot say what the field is.
  const moved = HIDDEN_COLUMNS.has(name) || RESERVED_NAMES.has(name) || name.startsWith('attributes.');
  if (moved && (negate || token.compare)) return undefined;
  if (negate) {
    const compared = comparison(token, `todouble(${exact})`);
    // A row without the field is kept, as Logline keeps it.
    if (compared) return `not(coalesce(${compared}, false))`;
    if (token.compare) return undefined;
    if (canonical === 'status' && /^\dxx$/.test(token.value)) return `${exact} !startswith "${token.value[0]}"`;
    if (canonical === 'status' && /^\d{3}$/.test(token.value)) return `${exact} != "${token.value}"`;
    // An object is no value of the field, only of the fields in it.
    return `not(${textIn(exact, value, glob)} and ${exact} !startswith "{" and ${exact} !startswith "[")`;
  }
  const compared = comparison(token, `todouble(${exact})`);
  // Compared where the field is a column or property; a number deeper in the row is left for Logline to compare.
  if (compared) return any([compared, all([`isnull(todouble(${exact}))`, beside(names, String.raw`"?\s*[-+]?[\d.]`)])]);
  if (token.compare) return undefined;
  const end = String.raw`(?:["},\]\s]|$)`;
  const inService = canonical === 'service' ? [textIn('service', value, glob)] : [];
  if (canonical === 'status' && /^\dxx$/.test(token.value)) return beside(names, `"?${token.value[0]}`);
  if (canonical === 'status' && /^\d{3}$/.test(token.value))
    return beside(names, String.raw`"?${token.value}(?:\.0*)?${end}`);
  const pattern = glob ? `${value.split('*').map(literal).join(ANY)}${end}` : `${ANY}${literal(value)}`;
  return any([...inService, beside(names, `"?${pattern}`)]);
}

/** Fields only the log Logline shows has, such as its own id, the connection, or the stack it writes. */
const outside = (name: string) => EVENT_PROPERTIES.has(name) || /(?:^|\.)stack$/i.test(name);

/** Translate a search into the steps of a KQL query; empty when it cannot be narrowed. */
export function azureQuery(input: string, tables: readonly string[] = AZURE_TABLES): AzureQuery {
  const { branches, pushed, local, unrestricted } = pushDown(termGroups(input), (token, text) => {
    // Half of a character that takes two cannot be written in a query.
    if (token.changed !== undefined || /\p{Surrogate}/u.test(token.value)) return undefined;
    return token.field === undefined
      ? token.value && token.regex === undefined
        ? freeText(token, text, tables)
        : undefined
      : fieldTerm(token, text, tables);
  });
  if (unrestricted || !branches.length) return { filter: '', pushed, local };
  const filter = branches.length === 1 ? branches[0].join(' and ') : branches.map(all).join(' or ');
  return { filter: `| where ${filter}`, pushed, local };
}

export interface AzureStatement {
  tables: readonly string[];
  /** A translated search, or a query as typed: whole, or steps from `|` that read the connection's tables. */
  query: string;
  native?: boolean;
  fromMs: number;
  toMs: number;
  limit: number;
  order: 'asc' | 'desc';
}

/**
 * The query to send: the search on the connection's tables, or a typed one, with the time range applied to those
 * tables and at most `limit` rows. A typed query that names its own tables gets the range from the request.
 */
export function azureStatement(options: AzureStatement): string {
  const top = `| top ${Math.max(1, Math.trunc(options.limit))} by TimeGenerated ${options.order}`;
  if (!options.native)
    return [azureSource(options.tables, options), options.query, `${top}\n| project TimeGenerated, logRow`]
      .filter(Boolean)
      .join('\n');
  // On a line of their own, so a comment at the end of what was typed does not hide the steps that follow it.
  const typed = options.query.trim().replace(/[;\s]+$/, '');
  const query =
    !typed || typed === '*'
      ? azureSource(options.tables, options)
      : typed.startsWith('|')
        ? `${azureSource(options.tables, options)}\n${typed}`
        : typed;
  // A result without a time, such as a count, is kept: the column is added empty.
  return `${query}\n| extend TimeGenerated = column_ifexists("TimeGenerated", datetime(null))\n${top}`;
}
