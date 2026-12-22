// The logs a KQL query reads, for an Azure Monitor connection: its tables as one, each row with Logline's own
// columns beside the table's. `level`, `message`, and `service` are always there; `traceId`, `spanId`,
// `parentSpanId`, `status`, `durationMs`, and `url` where the table has them. `logRow` is the whole row and
// `logText` its text, for what may be in any column. Typed queries that start with `|` use the same columns.

/** A KQL string literal: quotes, backslashes, and characters that would end a line are escaped. */
export function kqlString(value: string): string {
  const escaped = value
    .replace(/[\\"]/g, '\\$&')
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '\\r')
    .replaceAll('\t', '\\t')
    .replace(
      /[\x00-\x1f\x7f-\x9f\u2028\u2029]/g,
      (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
    );
  return `"${escaped}"`;
}

const list = (values: readonly string[]) => values.map(kqlString).join(', ');

/** The names each level goes by in Azure's tables and in what applications log. */
export const LEVEL_WORDS: Readonly<Record<string, readonly string[]>> = {
  fatal: ['fatal', 'critical', 'crit', 'alert', 'emerg', 'emergency', 'panic', '60'],
  error: ['error', 'err', '50'],
  warn: ['warn', 'warning', '40'],
  info: ['info', 'information', 'informational', 'notice', '30'],
  debug: ['debug', 'verbose', '20'],
  trace: ['trace', '10'],
};
/** SeverityLevel of an Application Insights trace or exception, from 0. */
export const APP_LEVELS: readonly string[] = ['debug', 'info', 'warn', 'error', 'fatal'];

/** Where tables without a mapping of their own keep each field: the first of these with a value. */
export const COLUMNS = {
  level: ['level', 'LogLevel', 'Level', 'SeverityText', 'SeverityLevel', 'Severity', 'EventLevelName', 'severity'],
  message: [
    'message',
    'Message',
    'Msg',
    'LogMessage',
    'SyslogMessage',
    'RenderedDescription',
    'LogEntry',
    'RawData',
    'ResultDescription',
    'Name',
    'OperationName',
  ],
  service: ['service', 'AppRoleName', 'ServiceName', 'Service', 'ContainerName', 'ContainerAppName', 'ProcessName'],
  traceId: ['traceId', 'TraceId', 'OperationId', 'CorrelationId'],
  spanId: ['spanId', 'SpanId'],
} as const;

/** The columns of a stack of an exception's message, the outermost first. */
export const EXCEPTION_MESSAGES = ['OuterMessage', 'InnermostMessage', 'Message', 'ProblemId'] as const;

// Colors a program printed, which Logline leaves out of a message.
const withoutColors = (value: string) => `replace_regex(${value}, ${kqlString('\\x1b\\[[0-?]*[ -/]*[@-~]')}, "")`;
const firstOf = (names: readonly string[]) =>
  `coalesce(${names.map((name) => `tostring(column_ifexists("${name}", ""))`).join(', ')})`;
/** The level a word or number in `value` stands for; info when it stands for none. */
const levelOf = (value: string) =>
  `case(${Object.entries(LEVEL_WORDS)
    .map(([level, words]) => `${value} in~ (${list(words)}), "${level}"`)
    .join(', ')}, "info")`;
const appLevel = (unset: string) =>
  `case(isnull(SeverityLevel), "${unset}", ${APP_LEVELS.slice(0, -1)
    .map((level, code) => `SeverityLevel == ${code}, "${level}"`)
    .join(', ')}, "fatal")`;

const APP = 'service = tostring(AppRoleName), traceId = OperationId';
const REQUEST = `extend level = iff(Success == false, "error", "info"), message = trim(" ", strcat(Name, " ", ResultCode)), ${APP}, spanId = Id, parentSpanId = ParentId, status = ResultCode, durationMs = DurationMs`;

/** The tables whose columns are known; any other is read by the usual names of its columns. */
const KNOWN: Readonly<Record<string, string>> = {
  AppTraces: `extend level = ${appLevel('info')}, message = Message, ${APP}, spanId = ParentId`,
  AppExceptions: `extend level = ${appLevel('error')}, message = trim("[: ]+", strcat(ExceptionType, ": ", coalesce(${EXCEPTION_MESSAGES.join(', ')}))), ${APP}, spanId = ParentId`,
  AppRequests: `${REQUEST}, url = Url`,
  AppDependencies: REQUEST,
  // A container's JSON line is an object here, and its text a string.
  ContainerLogV2:
    'extend LogMessage = parse_json(tostring(LogMessage)) | extend level = coalesce(iff(LogLevel =~ "UNKNOWN", "", LogLevel), tostring(LogMessage.level), tostring(LogMessage.severity), tostring(LogMessage.Level)), message = coalesce(tostring(LogMessage.message), tostring(LogMessage.msg), tostring(LogMessage.Message), iff(gettype(LogMessage) in ("dictionary", "array"), "", tostring(LogMessage))), service = tostring(ContainerName)' +
    ` | extend level = ${levelOf('level')}`,
};
const OTHER = `extend level = ${firstOf(COLUMNS.level)}, message = ${firstOf(COLUMNS.message)}, service = ${firstOf(COLUMNS.service)}, traceId = ${firstOf(COLUMNS.traceId)}, spanId = ${firstOf(COLUMNS.spanId)}, status = tostring(column_ifexists("ResultCode", "")) | extend level = iff(isempty(level) and tostring(column_ifexists("Success", "")) =~ "false", "error", ${levelOf('level')})`;

/**
 * The connection's tables as one, a table the workspace does not have left out. With `range`, each table is
 * narrowed by its time before anything else reads it.
 */
export function azureSource(tables: readonly string[], range?: { fromMs: number; toMs: number }): string {
  const time = range
    ? ` | where TimeGenerated between (datetime(${new Date(range.fromMs).toISOString()}) .. datetime(${new Date(range.toMs).toISOString()}))`
    : '';
  const legs = tables.map((table) => {
    const mapping = Object.hasOwn(KNOWN, table) ? KNOWN[table] : OTHER;
    return `(${table}${time} | ${mapping} | extend logTable = "${table}", itemId = column_ifexists("_ItemId", "") | extend message = ${withoutColors('message')}, service = coalesce(service, logTable) | extend logRow = pack_all(true) | extend logText = tostring(logRow))`;
  });
  return `union isfuzzy=true\n${legs.join(',\n')}`;
}
