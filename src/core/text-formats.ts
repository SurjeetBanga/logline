// Plain-text log formats common enough to recognize without configuration: web server access logs,
// the default output of popular loggers and frameworks, and syslog. A recognized line keeps its raw
// text but gains a time, a level, a shorter message, and fields such as `status` and `durationMs`, so
// it can be searched, sorted, and charted like a JSON log.
//
// This runs for every plain-text line that is not logfmt, so each format is anchored at the start of
// the line and picked by the line's first character before any expression runs.

export type TextFields = Record<string, string | number>;

/** What a recognized line says about itself. Anything left out keeps its default. */
export interface TextMatch {
  /** The format's name, for tests and the inspector. */
  format: string;
  level?: string;
  timeMs?: number;
  message?: string;
  fields: TextFields;
}

const MONTHS: Record<string, number> = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11,
};

// Level words as loggers print them, upper case or in brackets. A bare lower-case word after a time,
// such as `2026-12-20 10:00:00 error connecting`, is more likely prose than a level.
const LEVEL_NAMES: Record<string, string> = {
  TRACE: 'trace',
  VERBOSE: 'trace',
  VRB: 'trace',
  FINEST: 'trace',
  FINER: 'trace',
  DEBUG: 'debug',
  DBG: 'debug',
  FINE: 'debug',
  CONFIG: 'debug',
  INFO: 'info',
  INF: 'info',
  NOTICE: 'info',
  WARN: 'warn',
  WARNING: 'warn',
  WRN: 'warn',
  ERROR: 'error',
  ERR: 'error',
  SEVERE: 'error',
  FATAL: 'fatal',
  FTL: 'fatal',
  CRITICAL: 'fatal',
  CRIT: 'fatal',
  ALERT: 'fatal',
  EMERG: 'fatal',
  EMERGENCY: 'fatal',
};
const LEVEL = Object.keys(LEVEL_NAMES).join('|');

/** The level a logger's level word stands for, in any case, or undefined. */
export function levelName(word: string | undefined): string | undefined {
  return word === undefined ? undefined : LEVEL_NAMES[word.toUpperCase()];
}

const METHOD = 'GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|CONNECT|TRACE';

// `2026-12-20 10:01:02,114`, `2026-12-20T10:01:02.114Z`, `2026/12/20 10:01:02`, `2026-12-20 10:01:02.114 +00:00`.
const DATE_TIME = String.raw`\d{4}[-/]\d\d[-/]\d\d[T ]\d\d:\d\d:\d\d(?:[.,]\d{1,9})?(?: ?(?:Z|[+-]\d\d:?\d\d))?`;
const TIMESTAMPED = new RegExp(String.raw`^\[?(${DATE_TIME})\]?\s+(.+)$`);
// `10:01:02.114`, `10:01:02 AM`: a time of day without a date.
const CLOCK = /^\[?(\d\d:\d\d:\d\d(?:[.,]\d{1,9})?)(?: ([AP]M))?\]?\s+(.+)$/;
/** How far from its arrival a line's bare time of day may be. */
const CLOCK_NEAR_MS = 5 * 60_000;
// `[10:01:02 INF] message`, the default console output of .NET's most used logger.
const BRACKET_CLOCK_LEVEL = new RegExp(String.raw`^\[(\d\d:\d\d:\d\d(?:\.\d+)?) (${LEVEL})\] (.*)$`);

// What follows the time, tried in order. Each names the groups it fills.
const AFTER_TIME: { pattern: RegExp; groups: (string | undefined)[] }[] = [
  // `INFO 12345 --- [app] [  main] c.e.Application : Started`, with or without the application's name.
  {
    pattern: new RegExp(String.raw`^(${LEVEL})\s+(\d+) --- (?:\[([^\]]*)\] )?\[([^\]]*)\]\s+(\S+)\s*: (.*)$`),
    groups: ['level', 'pid', 'service', 'thread', 'logger', 'message'],
  },
  // `- app.orders - INFO - message` and `- INFO - message`.
  {
    pattern: new RegExp(String.raw`^- (?:(\S+) - )?(${LEVEL}) - (.*)$`, 'i'),
    groups: ['logger', 'level', 'message'],
  },
  // `local.ERROR: message`, with the environment first.
  {
    pattern: new RegExp(String.raw`^([a-z][\w-]*)\.(${LEVEL}): (.*)$`),
    groups: ['environment', 'level', 'message'],
  },
  // `[main] INFO  com.example.App - message`, with the thread first.
  {
    pattern: new RegExp(String.raw`^\[([^\]]+)\]\s+(${LEVEL})\s+(\S+)\s+-\s+(.*)$`),
    groups: ['thread', 'level', 'logger', 'message'],
  },
  // `INFO message`, `[INF] message`, `[info] message`, `INFO [main] com.example.App - message`,
  // `INFO com.example.App: message`.
  {
    pattern: new RegExp(
      String.raw`^(?:\[(${LEVEL}|${LEVEL.toLowerCase()})\]:?|(${LEVEL}):?|(${LEVEL.toLowerCase()}):)\s+(?:\[([^\]]+)\]\s+)?(?:([\w$/-]+(?:(?:\.|::)[\w$/-]+)+)\s*[:-]\s+)?(.*)$`,
    ),
    groups: ['level', 'level', 'level', 'thread', 'logger', 'message'],
  },
  // `[vite] hmr update /src/App.tsx`: a tool's name in brackets.
  { pattern: /^\[([\w@./:-]{1,40})\]\s+(.*)$/, groups: ['logger', 'message'] },
];

// `127.0.0.1 - frank [10/Oct/2026:13:55:36 -0700] "GET /a.gif HTTP/1.0" 200 2326 "http://ref/" "curl/8.4"`,
// the access log of Apache and Nginx in its common and combined forms, and Python's http.server.
const ACCESS =
  /^(\S+) (\S+) (\S+) \[([^\]]+)\] "([A-Z]+) (\S+?)(?: (HTTP\/[\d.]+))?" (\d{3}) (\d+|-)(?: "([^"]*)" "([^"]*)")?/;
// `[20/Dec/2026 10:01:02] "GET /api HTTP/1.1" 200 1234`, Django's development server.
const BRACKET_ACCESS = /^\[([^\]]+)\] "([A-Z]+) (\S+?)(?: (HTTP\/[\d.]+))?" (\d{3}) (\d+|-)/;
// `10/Oct/2026:13:55:36 -0700` or `20/Dec/2026 10:01:02`.
const ACCESS_TIME = /^(\d\d)\/(\w{3})\/(\d{4})[: ](\d\d):(\d\d):(\d\d)(?: ([+-]\d\d)(\d\d))?$/;
// `Dec 20 10:01:02 host app[123]: message`, the BSD syslog line.
const SYSLOG =
  /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) {1,2}(\d{1,2}) (\d\d:\d\d:\d\d) (\S+) ([^\s[:]+)(?:\[(\d+)\])?: (.*)$/;
// `I, [2026-12-20T10:01:02.114567 #1234]  INFO -- app: message`, Ruby's Logger and so Rails.
const RUBY = /^[DIWEFAU], \[(\S+) #(\d+)\]\s+(\w+) -- ([^:]*): (.*)$/;
// `INFO:     Started server process` and `WARNING:root:message`, uvicorn's and Python's default.
const LEVEL_COLON = new RegExp(String.raw`^(${LEVEL}):(?:\s+|([\w.]+):)(.*)$`);
// `info: Microsoft.Hosting.Lifetime[14]`, the console output of ASP.NET Core, whose message follows on
// indented lines that capture joins to it.
const DOTNET = /^(trce|dbug|info|warn|fail|crit): (\S+?)\[(\d+)\]\s*$/;
const DOTNET_LEVELS: Record<string, string> = {
  trce: 'trace',
  dbug: 'debug',
  info: 'info',
  warn: 'warn',
  fail: 'error',
  crit: 'fatal',
};

// Requests described in a message, whatever wrapped it.
// `GET /api/users 200 12.345 ms - 1234`, `GET /api 200 1234 - 12.345 ms`, and ` GET /api 200 in 34ms`.
const REQUEST_LINE = new RegExp(
  String.raw`^(${METHOD}) (\/\S*) (\d{3})(?: in ([\d.]+) ?ms| ([\d.]+) ms - (\d+|-)| (\d+|-) - ([\d.]+) ms)?(?:\s|$)`,
);
// `127.0.0.1:52341 - "GET /items HTTP/1.1" 200 OK`, an access line from uvicorn.
const CLIENT_REQUEST = new RegExp(String.raw`^(\S+?)(?::\d+)? - "(${METHOD}) (\S+) HTTP\/[\d.]+" (\d{3})\b`);
// `Started GET "/orders" for 127.0.0.1 at 2026-12-20 10:01:02 +0000`, Rails.
const RAILS_STARTED = new RegExp(String.raw`^Started (${METHOD}) "([^"]+)" for (\S+)(?: at (.+))?$`);
// `Completed 200 OK in 12ms (Views: 3.1ms | ActiveRecord: 2.0ms)`.
const RAILS_COMPLETED = /^Completed (\d{3}) .*? in (\d+(?:\.\d+)?)ms\b/;
// `[0b5a7c2e-...] message`: the request id Rails tags each line with.
const REQUEST_TAG = /^\[([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\] (.*)$/;

/** What each format is called in the inspector. */
export const FORMAT_LABELS: Record<string, string> = {
  access: 'Access log',
  timestamped: 'Time and level',
  clock: 'Time and level',
  ruby: 'Ruby Logger',
  level: 'Level prefix',
  syslog: 'syslog',
  request: 'Request line',
  dotnet: 'ASP.NET Core console',
};

// How much of a line is read for its format. Whitespace runs can make an expression take time that grows with the
// square of the length, so a line of tens of thousands of characters must not be given to one whole.
const MAX_READ = 4096;

/** Recognize a plain-text line, or undefined. `full` is the whole event when lines were joined. */
export function matchTextFormat(line: string, receivedAt: Date, full = line): TextMatch | undefined {
  if (line.length <= MAX_READ) return matchLine(line, receivedAt, full);
  const start = line.slice(0, MAX_READ);
  const match = matchLine(start, receivedAt, start);
  // The message runs to the end of the line, so what was not read belongs to it.
  if (match?.message !== undefined)
    match.message = start.endsWith(match.message) ? match.message + line.slice(MAX_READ) : undefined;
  return match;
}

function matchLine(line: string, receivedAt: Date, full: string): TextMatch | undefined {
  const first = line.charCodeAt(0);
  if (line.includes('] "')) {
    const access = matchAccess(line);
    if (access) return access;
  }
  if (first >= 48 && first <= 57) return matchTimestamped(line, receivedAt);
  if (first === 91 /* [ */) return matchBracketClock(line, receivedAt) ?? matchTimestamped(line, receivedAt);
  if (first >= 65 && first <= 90) return matchUpper(line, receivedAt);
  if (first >= 97 && first <= 122) return matchDotnet(line, full);
  return undefined;
}

function matchAccess(line: string): TextMatch | undefined {
  const access = ACCESS.exec(line);
  if (access) {
    const [, clientIp, , user, time, method, path, protocol, status, bytes, referrer, userAgent] = access;
    const fields: TextFields = { clientIp };
    if (user !== '-') fields.user = user;
    Object.assign(fields, request(method, path, status));
    if (protocol) fields.protocol = protocol;
    if (bytes !== '-') fields.bytes = Number(bytes);
    if (referrer && referrer !== '-') fields.referrer = referrer;
    if (userAgent && userAgent !== '-') fields.userAgent = userAgent;
    return {
      format: 'access',
      level: statusLevel(Number(status)),
      timeMs: accessTime(time),
      message: line.slice(line.indexOf('] "') + 2),
      fields,
    };
  }
  const bracket = BRACKET_ACCESS.exec(line);
  if (!bracket) return undefined;
  const [, time, method, path, protocol, status, bytes] = bracket;
  const fields = request(method, path, status);
  if (protocol) fields.protocol = protocol;
  if (bytes !== '-') fields.bytes = Number(bytes);
  return {
    format: 'access',
    level: statusLevel(Number(status)),
    timeMs: accessTime(time),
    message: line.slice(time.length + 3),
    fields,
  };
}

function matchTimestamped(line: string, receivedAt: Date): TextMatch | undefined {
  const stamped = TIMESTAMPED.exec(line);
  if (stamped) return afterTime('timestamped', dateTime(stamped[1]), stamped[2]);
  const clock = CLOCK.exec(line);
  if (!clock) return undefined;
  const timeMs = clockTime(clock[1], clock[2], receivedAt);
  const match = afterTime('clock', timeMs, clock[3]);
  // `00:00:12 Compiling` is as likely the time a build has taken: with nothing else a logger writes, only a time
  // about when the line arrived is one of day.
  const plain = match && match.level === undefined && !Object.keys(match.fields).length;
  return plain && Math.abs(timeMs! - receivedAt.getTime()) > CLOCK_NEAR_MS ? undefined : match;
}

function matchBracketClock(line: string, receivedAt: Date): TextMatch | undefined {
  const match = BRACKET_CLOCK_LEVEL.exec(line);
  if (!match) return undefined;
  return withRequest({
    format: 'clock',
    timeMs: clockTime(match[1], undefined, receivedAt),
    level: levelName(match[2]),
    message: match[3],
    fields: {},
  });
}

/** The level, logger, and message after a time, when the rest of the line has a shape this knows. */
function afterTime(format: string, timeMs: number | undefined, rest: string): TextMatch | undefined {
  if (timeMs === undefined) return undefined;
  for (const { pattern, groups } of AFTER_TIME) {
    const match = pattern.exec(rest);
    if (!match) continue;
    const result: TextMatch = { format, timeMs, fields: {} };
    groups.forEach((name, index) => {
      const group = match[index + 1];
      const value = name === 'message' ? group : group?.trim();
      if (name === undefined || value === undefined || value === '') return;
      if (name === 'level') result.level ??= levelName(value);
      else if (name === 'message') result.message = value;
      else result.fields[name] = name === 'pid' ? Number(value) : value;
    });
    return withRequest(result);
  }
  // A time and then anything, as Go's standard logger writes: the line keeps its level, if it has one.
  return withRequest({ format, timeMs, message: rest, fields: {} });
}

function matchUpper(line: string, receivedAt: Date): TextMatch | undefined {
  const first = line[0];
  if (line[1] === ',' && 'DIWEFAU'.includes(first)) {
    const ruby = RUBY.exec(line);
    if (ruby) {
      const [, time, pid, level, logger, message] = ruby;
      const fields: TextFields = { pid: Number(pid) };
      if (logger.trim()) fields.logger = logger.trim();
      return withRequest({ format: 'ruby', timeMs: dateTime(time), level: levelName(level), message, fields });
    }
  }
  const colon = LEVEL_COLON.exec(line);
  if (colon) {
    const fields: TextFields = {};
    if (colon[2]) fields.logger = colon[2];
    return withRequest({ format: 'level', level: levelName(colon[1]), message: colon[3].trim(), fields });
  }
  const syslog = SYSLOG.exec(line);
  if (syslog) {
    const [, month, day, time, host, service, pid, message] = syslog;
    const fields: TextFields = { host, service };
    if (pid) fields.pid = Number(pid);
    return withRequest({ format: 'syslog', timeMs: syslogTime(month, day, time, receivedAt), message, fields });
  }
  const result = withRequest({ format: 'request', fields: {} }, line);
  return Object.keys(result.fields).length ? result : undefined;
}

function matchDotnet(line: string, full: string): TextMatch | undefined {
  const match = DOTNET.exec(line);
  if (!match) return undefined;
  const [, level, category, eventId] = match;
  // The message is on the lines that follow, indented; a header on its own keeps the category.
  const body = full.length > line.length ? full.slice(full.indexOf('\n') + 1).trim() : '';
  const message = body ? body.split('\n', 1)[0].trim() : category;
  return withRequest({
    format: 'dotnet',
    level: DOTNET_LEVELS[level],
    message,
    fields: { category, eventId: Number(eventId) },
  });
}

/** Add what a request summary in the message says: its method, path, status, and duration. */
function withRequest(result: TextMatch, text = result.message ?? ''): TextMatch {
  const fields = result.fields;
  const tag = text.charCodeAt(0) === 91 ? REQUEST_TAG.exec(text) : undefined;
  if (tag) {
    fields.requestId = tag[1];
    text = tag[2];
    result.message = text;
  }
  const first = text.charCodeAt(0);
  let status: number | undefined;
  if (first >= 65 && first <= 90) {
    const line = REQUEST_LINE.exec(text);
    if (line) {
      const [, method, path, code, inMs, devMs, devBytes, tinyBytes, tinyMs] = line;
      add(fields, request(method, path, code));
      const duration = inMs ?? devMs ?? tinyMs;
      if (duration !== undefined) fields.durationMs ??= Number(duration);
      const bytes = devBytes ?? tinyBytes;
      if (bytes !== undefined && bytes !== '-') fields.bytes ??= Number(bytes);
      status = Number(code);
    } else if (text.startsWith('Started ')) {
      const started = RAILS_STARTED.exec(text);
      if (started) {
        add(fields, { method: started[1], path: started[2], clientIp: started[3] });
        if (started[4] && result.timeMs === undefined) result.timeMs = dateTime(started[4]);
      }
    } else if (text.startsWith('Completed ')) {
      const completed = RAILS_COMPLETED.exec(text);
      if (completed) {
        status = Number(completed[1]);
        add(fields, { status, durationMs: Number(completed[2]) });
      }
    }
  } else if (text.includes(' - "')) {
    const client = CLIENT_REQUEST.exec(text);
    if (client) {
      add(fields, { clientIp: client[1], ...request(client[2], client[3], client[4]) });
      status = Number(client[4]);
    }
  }
  if (status !== undefined && result.level === undefined) result.level = statusLevel(status);
  return result;
}

function add(fields: TextFields, values: TextFields): void {
  for (const key in values) fields[key] ??= values[key];
}

function request(method: string, path: string, status: string): TextFields {
  return { method, path, status: Number(status) };
}

/** A request's level by its status: a server error is an error, a client error a warning. */
function statusLevel(status: number): string {
  return status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
}

/** A date and time as loggers print it, in the machine's zone unless it names one. */
export function dateTime(text: string): number | undefined {
  const match = /^(\d{4})[-/](\d\d)[-/](\d\d)[T ](\d\d:\d\d:\d\d)(?:[.,](\d{1,9}))? ?(Z|[+-]\d\d:?\d\d)?$/.exec(
    text.trim(),
  );
  if (!match) return undefined;
  const [, year, month, day, time, fraction, zone] = match;
  const millis = fraction ? `.${fraction.slice(0, 3).padEnd(3, '0')}` : '';
  const offset = zone && zone !== 'Z' && !zone.includes(':') ? `${zone.slice(0, 3)}:${zone.slice(3)}` : (zone ?? '');
  const ms = Date.parse(`${year}-${month}-${day}T${time}${millis}${offset}`);
  return Number.isNaN(ms) ? undefined : ms;
}

/** A time of day on the day the line arrived; a time well after arrival was the day before. */
export function clockTime(text: string, half: string | undefined, receivedAt: Date): number | undefined {
  const [clock, fraction = ''] = text.split(/[.,]/);
  let [hours, minutes, seconds] = clock.split(':').map(Number);
  if (half) {
    if (hours < 1 || hours > 12) return undefined;
    hours = (hours % 12) + (half === 'PM' ? 12 : 0);
  }
  if (hours > 23 || minutes > 59 || seconds > 59) return undefined;
  const date = new Date(receivedAt);
  date.setHours(hours, minutes, seconds, Number(fraction.slice(0, 3).padEnd(3, '0')));
  if (date.getTime() - receivedAt.getTime() > 3600000) date.setDate(date.getDate() - 1);
  return date.getTime();
}

export function accessTime(text: string): number | undefined {
  const match = ACCESS_TIME.exec(text);
  if (!match) return undefined;
  const [, day, monthName, year, hours, minutes, seconds, zoneHours, zoneMinutes] = match;
  const month = MONTHS[monthName];
  if (month === undefined) return undefined;
  if (zoneHours === undefined) {
    const ms = new Date(+year, month, +day, +hours, +minutes, +seconds).getTime();
    return Number.isNaN(ms) ? undefined : ms;
  }
  const iso = `${year}-${String(month + 1).padStart(2, '0')}-${day}T${hours}:${minutes}:${seconds}${zoneHours}:${zoneMinutes}`;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? undefined : ms;
}

/** A syslog time, which has no year: this year's, or last year's when that would be in the future. */
function syslogTime(month: string, day: string, time: string, receivedAt: Date): number | undefined {
  const [hours, minutes, seconds] = time.split(':').map(Number);
  const date = new Date(receivedAt.getFullYear(), MONTHS[month], Number(day), hours, minutes, seconds);
  if (date.getTime() - receivedAt.getTime() > 86400000) date.setFullYear(date.getFullYear() - 1);
  return date.getTime();
}
