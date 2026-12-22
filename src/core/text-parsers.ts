// Parsing rules people write for their own plain-text logs (`logline.parsers`): a regular expression
// whose named groups become the event's time, level, message, and fields, for the sources it names.
//
// A pattern runs on every line of its sources, so it must never stall the extension host. RE2, which
// never backtracks, finds where a line matches. Its groups then come from the native expression of the same
// pattern, about six times faster than from RE2, when that is safe: the native run is sticky at the place RE2
// found, so it never retries earlier start positions, and regex-cost.ts bounds how much it can backtrack from
// there for a line of that length. Any other line, such as one of a pattern like `(a+)+` or a very long one,
// takes its groups from RE2.
import { RE2 } from 're2-wasm';
import { nativeAffordable, regexCost } from './regex-cost';
import { accessTime, clockTime, dateTime, levelName, type TextFields, type TextMatch } from './text-formats';

/** One parser as the setting gives it. */
export interface ParserSetting {
  name: string;
  /** A regular expression with named groups, in JavaScript syntax. */
  pattern: string;
  /** The sources it applies to, by name or id, with `*` for any text; every source when left out. */
  source?: string | string[];
  /** How the `time` group is written, such as `DD/MM/YYYY HH:mm:ss`, or `epoch` or `epochMillis`. */
  timeFormat?: string;
  /** The words of the `level` group for each level, such as `{ "error": ["E", "ERR"] }`. */
  levels?: Record<string, string | string[]>;
}

export interface TextParser {
  readonly name: string;
  /** Whether it applies to the source with this id and name. */
  appliesTo(serverId: string | undefined, server: string | undefined): boolean;
  match(line: string, receivedAt: Date): TextMatch | undefined;
  /** Free the compiled pattern. */
  dispose(): void;
}

export interface ParserProblem {
  name: string;
  problem: string;
}

const LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];
export const TIME_GROUPS: ReadonlySet<string> = new Set(['time', 'timestamp']);
export const LEVEL_GROUPS: ReadonlySet<string> = new Set(['level', 'severity']);
export const MESSAGE_GROUPS: ReadonlySet<string> = new Set(['message', 'msg']);
const NUMBER = /^-?(?:0|[1-9]\d{0,14})(?:\.\d+)?$/;
const GROUP_NAME = /\(\?<([A-Za-z_$][\w$]*)>/g;
/** The most parsers a workspace may have, and the longest line one reads. */
export const MAX_PARSERS = 50;
const MAX_LINE = 8192;

/** Compile the parsers a setting gives, and say what is wrong with any that cannot be used. */
export function compileParsers(settings: readonly ParserSetting[]): {
  parsers: TextParser[];
  problems: ParserProblem[];
} {
  const parsers: TextParser[] = [];
  const problems: ParserProblem[] = [];
  for (const setting of settings.slice(0, MAX_PARSERS)) {
    const result = compileParser(setting);
    if ('problem' in result) problems.push({ name: setting.name, problem: result.problem });
    else parsers.push(result);
  }
  return { parsers, problems };
}

/** The first parser's reading of a line, or undefined when none matches it. */
export function matchParsers(parsers: readonly TextParser[], line: string, receivedAt: Date): TextMatch | undefined {
  if (line.length > MAX_LINE) return undefined;
  for (const parser of parsers) {
    const match = parser.match(line, receivedAt);
    if (match) return match;
  }
  return undefined;
}

function compileParser(setting: ParserSetting): TextParser | { problem: string } {
  const groups = [...setting.pattern.matchAll(GROUP_NAME)].map((match) => match[1]);
  if (!groups.length) return { problem: 'The pattern has no named groups, such as (?<status>\\d+).' };
  let native: RegExp;
  try {
    native = new RegExp(setting.pattern, 'uy');
  } catch (error) {
    return { problem: `The pattern is not a valid regular expression: ${(error as Error).message}` };
  }
  let safe: RE2;
  try {
    safe = new RE2(setting.pattern, 'u');
  } catch {
    return {
      problem: 'The pattern uses lookarounds or backreferences, which Logline does not run on every line.',
    };
  }
  const time = timeReader(setting.timeFormat);
  if (typeof time === 'string') {
    (safe as unknown as { wrapper: { delete(): void } }).wrapper.delete();
    return { problem: time };
  }
  const levels = levelReader(setting.levels);
  const sources = sourceMatcher(setting.source);
  const cost = regexCost(setting.pattern, 'u');
  return {
    name: setting.name,
    appliesTo: (serverId, server) => !sources || sources(serverId) || sources(server),
    match(line, receivedAt) {
      const start = safe.search(line);
      if (start < 0) return undefined;
      const at = utf16Index(line, start);
      let found: Record<string, string | undefined> | undefined;
      if (nativeAffordable(cost, line.length - at)) {
        native.lastIndex = at;
        found = native.exec(line)?.groups;
      }
      // JavaScript reads some patterns differently, such as `.` before a `\r`: what RE2 matched, it reads.
      found ??= safe.exec(line)?.groups;
      if (!found) return undefined;
      const result: TextMatch = { format: setting.name, fields: {} };
      for (const name of groups) {
        const value = found[name];
        if (value === undefined || value === '') continue;
        if (TIME_GROUPS.has(name)) result.timeMs ??= time(value, receivedAt);
        else if (LEVEL_GROUPS.has(name)) result.level ??= levels(value);
        else if (MESSAGE_GROUPS.has(name)) result.message ??= value;
        else addField(result.fields, name, value);
      }
      return result;
    },
    dispose: () => (safe as unknown as { wrapper: { delete(): void } }).wrapper.delete(),
  };
}

/** Where `pattern` matches `line` and its named groups' spans, found as `match` finds them; undefined when it does not. */
export function groupIndices(pattern: string, line: string): Record<string, [number, number] | undefined> | undefined {
  let safe: RE2;
  try {
    safe = new RE2(pattern, 'u');
  } catch {
    return undefined;
  }
  try {
    const start = safe.search(line);
    if (start < 0) return undefined;
    const at = utf16Index(line, start);
    if (nativeAffordable(regexCost(pattern, 'u'), line.length - at)) {
      const native = new RegExp(pattern, 'duy');
      native.lastIndex = at;
      const spans = native.exec(line)?.indices?.groups;
      if (spans) return spans;
    }
    const found = safe.exec(line);
    return found ? spansOf(pattern, line, at, at + found[0]!.length, found.groups ?? {}) : undefined;
  } finally {
    (safe as unknown as { wrapper: { delete(): void } }).wrapper.delete();
  }
}

/**
 * Where RE2's groups sit in its match, which RE2 does not say. Each group opens at or after the one before it in
 * the pattern: inside a group that encloses it, and after the end of any other. So each value is looked for from
 * there. A value that is also in the text before its place can be marked early, which only shifts its mark in the
 * form.
 */
function spansOf(
  pattern: string,
  line: string,
  start: number,
  end: number,
  groups: Record<string, string>,
): Record<string, [number, number] | undefined> {
  const spans: Record<string, [number, number] | undefined> = Object.create(null);
  for (const [name, enclosing] of namedGroups(pattern)) {
    const value = groups[name];
    if (!value || spans[name]) continue;
    let from = start;
    for (const [other, span] of Object.entries(spans))
      if (span) from = Math.max(from, enclosing.has(other) ? span[0] : span[1]);
    const at = line.indexOf(value, from);
    if (at >= 0 && at + value.length <= end) spans[name] = [at, at + value.length];
  }
  return spans;
}

/** The pattern's named groups in order, each with the named groups that enclose it. */
function namedGroups(pattern: string): [string, Set<string>][] {
  const groups: [string, Set<string>][] = [];
  const open: (string | undefined)[] = [];
  let inClass = false;
  for (let at = 0; at < pattern.length; at++) {
    const char = pattern[at];
    if (char === '\\') at++;
    else if (inClass) inClass = char !== ']';
    else if (char === '[') inClass = true;
    else if (char === ')') open.pop();
    else if (char === '(') {
      const name = /^\(\?<([A-Za-z_$][\w$]*)>/.exec(pattern.slice(at))?.[1];
      if (name) groups.push([name, new Set(open.filter((outer): outer is string => outer !== undefined))]);
      open.push(name);
    }
  }
  return groups;
}

/** The UTF-16 offset of the code point at `codePoints`: RE2 counts code points, JavaScript strings code units. */
function utf16Index(line: string, codePoints: number): number {
  let index = 0;
  for (let n = 0; n < codePoints && index < line.length; n++) {
    const pair = line.codePointAt(index)! > 0xffff;
    index += pair ? 2 : 1;
  }
  return index;
}

function addField(fields: TextFields, name: string, value: string): void {
  if (Object.hasOwn(fields, name)) return;
  const typed = NUMBER.test(value) ? Number(value) : value;
  if (name === '__proto__') Object.defineProperty(fields, name, { value: typed, enumerable: true, writable: true });
  else fields[name] = typed;
}

/** Whether a source's name or id is one of these, ignoring case, with `*` for any text. */
export function sourceMatcher(
  source: string | string[] | undefined,
): ((name: string | undefined) => boolean) | undefined {
  const names = (Array.isArray(source) ? source : source === undefined ? [] : [source]).filter((name) => name.trim());
  if (!names.length) return undefined;
  const patterns = names.map(
    (name) =>
      new RegExp(
        `^${name
          .trim()
          .split('*')
          .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
          .join('.*')}$`,
        'i',
      ),
  );
  return (name) => name !== undefined && patterns.some((pattern) => pattern.test(name));
}

/** Levels as people name them in the setting, beside Logline's own names. */
const LEVEL_LETTERS: Record<string, string> = { t: 'trace', d: 'debug', i: 'info', w: 'warn', e: 'error', f: 'fatal' };

/** The level a name in `levels` stands for, such as `warning` for warn, or undefined for one that is none. */
export function levelFor(name: string): string | undefined {
  const lower = name.trim().toLowerCase();
  return LEVELS.includes(lower) ? lower : levelName(lower);
}

/** What is wrong with the names in `levels`; such a name is left out, so a rule still reads its lines without it. */
export function levelProblem(levels: ParserSetting['levels']): string | undefined {
  const unknown = Object.keys(levels ?? {}).find((name) => !levelFor(name));
  return unknown === undefined ? undefined : `"${unknown}" is not a level. Use ${LEVELS.join(', ')}.`;
}

function levelReader(levels: ParserSetting['levels']): (word: string) => string | undefined {
  const words = new Map<string, string>();
  for (const [level, value] of Object.entries(levels ?? {})) {
    const name = levelFor(level);
    if (!name) continue;
    for (const word of Array.isArray(value) ? value : [value]) words.set(String(word).toLowerCase(), name);
  }
  return (word) => {
    const lower = word.trim().toLowerCase();
    // A rule's level group may be one letter, such as `E`.
    return (
      words.get(lower) ?? levelFor(lower) ?? (Object.hasOwn(LEVEL_LETTERS, lower) ? LEVEL_LETTERS[lower] : undefined)
    );
  };
}

type TimeReader = (text: string, receivedAt: Date) => number | undefined;

/** How to read the `time` group, or what is wrong with the format. */
function timeReader(format: string | undefined): TimeReader | string {
  const trimmed = format?.trim();
  if (!trimmed || trimmed === 'auto') return autoTime;
  if (trimmed === 'epoch') return (text) => epoch(text, 1000);
  if (trimmed === 'epochMillis') return (text) => epoch(text, 1);
  return tokenTime(trimmed);
}

/** The last time a `Date` can hold. */
const MAX_DATE_MS = 8.64e15;

function epoch(text: string, scale: number): number | undefined {
  const ms = Math.round(Number(text) * scale);
  // Microseconds read as seconds are past any date.
  return text.trim() && Math.abs(ms) <= MAX_DATE_MS ? ms : undefined;
}

/** A time in any form Logline knows: ISO 8601 and loggers' variants, access-log times, a time of day, or epoch. */
function autoTime(text: string, receivedAt: Date): number | undefined {
  const value = text.trim();
  if (/^\d{9,10}(?:\.\d+)?$/.test(value)) return epoch(value, 1000);
  if (/^\d{12,13}$/.test(value)) return Number(value);
  const clock = /^(\d\d:\d\d:\d\d(?:[.,]\d{1,9})?)(?: ([AP]M))?$/.exec(value);
  if (clock) return clockTime(clock[1], clock[2], receivedAt);
  const known = dateTime(value) ?? accessTime(value);
  if (known !== undefined) return known;
  // `Date.parse` takes any number for a year or a month; one that is not an epoch above is no time, such as an uptime.
  if (/^[-+]?[\d.,]+$/.test(value)) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Tokens of a time format, longest first so `MMM` is not read as `MM` and then `M`.
const TOKENS: [string, string][] = [
  ['YYYY', '(\\d{4})'],
  ['YY', '(\\d\\d)'],
  ['MMM', '([A-Za-z]{3})'],
  ['MM', '(\\d\\d)'],
  ['M', '(\\d\\d?)'],
  ['DD', '(\\d\\d)'],
  ['D', '(\\d\\d?)'],
  ['HH', '(\\d\\d)'],
  ['H', '(\\d\\d?)'],
  ['hh', '(\\d\\d)'],
  ['h', '(\\d\\d?)'],
  ['mm', '(\\d\\d)'],
  ['ss', '(\\d\\d)'],
  ['SSS', '(\\d{1,9})'],
  ['A', '([AaPp][Mm])'],
  ['Z', '(Z|[+-]\\d\\d:?\\d\\d)'],
];

/** A reader for a format of tokens such as `DD/MM/YYYY HH:mm:ss.SSS Z`, or what is wrong with it. */
function tokenTime(format: string): TimeReader | string {
  const order: string[] = [];
  let source = '';
  for (let i = 0; i < format.length;) {
    const token = TOKENS.find(([name]) => format.startsWith(name, i));
    if (token) {
      order.push(token[0]);
      source += token[1];
      i += token[0].length;
    } else {
      source += format[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i++;
    }
  }
  if (!order.some((token) => ['HH', 'H', 'hh', 'h'].includes(token)))
    return `The time format "${format}" has no hours: use HH, H, hh, or h, or epoch or epochMillis.`;
  const pattern = new RegExp(`^${source}$`);
  return (text, receivedAt) => {
    const match = pattern.exec(text.trim());
    if (!match) return undefined;
    const parts: Record<string, string> = {};
    order.forEach((token, index) => (parts[token] = match[index + 1]));
    const year = parts.YYYY ? Number(parts.YYYY) : parts.YY ? 2000 + Number(parts.YY) : undefined;
    const month = parts.MMM
      ? MONTH_NAMES.indexOf(parts.MMM.toLowerCase())
      : parts.MM || parts.M
        ? Number(parts.MM ?? parts.M) - 1
        : undefined;
    const day = parts.DD || parts.D ? Number(parts.DD ?? parts.D) : undefined;
    let hours = Number(parts.HH ?? parts.H ?? parts.hh ?? parts.h);
    if (parts.A) hours = (hours % 12) + (parts.A.toLowerCase() === 'pm' ? 12 : 0);
    const minutes = Number(parts.mm ?? 0);
    const seconds = Number(parts.ss ?? 0);
    const millis = parts.SSS ? Number(parts.SSS.slice(0, 3).padEnd(3, '0')) : 0;
    if (month === -1 || hours > 23 || minutes > 59 || seconds > 59) return undefined;
    const date = new Date(receivedAt);
    if (parts.Z !== undefined) {
      const sign = parts.Z[0] === '-' ? -1 : 1;
      const [zoneHours, zoneMinutes] = [Number(parts.Z.slice(1, 3)), Number(parts.Z.slice(-2))];
      const offset = parts.Z === 'Z' ? 0 : sign * (zoneHours * 60 + zoneMinutes) * 60000;
      // The day it was in that zone when the line arrived, for what the format leaves out.
      const there = new Date(receivedAt.getTime() + offset);
      const at = (years: number, days: number) =>
        Date.UTC(
          year ?? there.getUTCFullYear() - years,
          month ?? there.getUTCMonth(),
          (day ?? there.getUTCDate()) - days,
          hours,
          minutes,
          seconds,
          millis,
        ) - offset;
      const time = at(0, 0);
      const ahead = time - receivedAt.getTime();
      if (year !== undefined) return time;
      if (month === undefined && day === undefined) return ahead > HOUR_MS ? at(0, 1) : time;
      return month !== undefined && ahead > DAY_MS ? at(1, 0) : time;
    }
    if (year !== undefined) date.setFullYear(year, month ?? date.getMonth(), day ?? date.getDate());
    else if (month !== undefined || day !== undefined) date.setMonth(month ?? date.getMonth(), day ?? date.getDate());
    date.setHours(hours, minutes, seconds, millis);
    // A time without a date that would be after the line arrived was written the day before.
    if (
      year === undefined &&
      month === undefined &&
      day === undefined &&
      date.getTime() - receivedAt.getTime() > HOUR_MS
    )
      date.setDate(date.getDate() - 1);
    // One without a year that would be after it, such as Dec 31 read on Jan 1, was written the year before.
    if (year === undefined && month !== undefined && date.getTime() - receivedAt.getTime() > DAY_MS)
      date.setFullYear(date.getFullYear() - 1);
    return Number.isNaN(date.getTime()) ? undefined : date.getTime();
  };
}
