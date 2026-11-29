import { canonicalField } from '../query/query';

/** Fields every event can be searched and sorted by, whatever its payload. */
export const BUILTIN_FIELDS = [
  'id',
  'level',
  'message',
  'timestamp',
  'timestampMs',
  'stream',
  'server',
  'serverId',
  'sessionId',
  'taskName',
  'taskType',
  'taskState',
  'dependencies',
  'dependencyState',
  'exitReason',
  'traceId',
  'spanId',
  'parentSpanId',
  'requestId',
  'status',
  'statusCode',
  'durationMs',
];

export const fieldCollator = new Intl.Collator(undefined, { numeric: true });

/** Field names offered for sorting and autocomplete: the built-in ones and the first 200 others, in order. */
export function fieldNameList(fields: Iterable<string>): string[] {
  const extra = [...fields].filter((field) => !BUILTIN_FIELDS.includes(field)).sort(fieldCollator.compare);
  return [...BUILTIN_FIELDS, ...extra.slice(0, 200)].sort(fieldCollator.compare);
}

const PREFERRED_COLUMNS = [
  'service',
  'logger',
  'requestId',
  'traceId',
  'method',
  'path',
  'status',
  'statusCode',
  'durationMs',
  'host',
  'environment',
];

const SKIPPED_COLUMNS = [
  '@timestamp',
  'ecs.version',
  'severityNumber',
  'SeverityNumber',
  'timeUnixNano',
  'observedTimeUnixNano',
  'body.stringValue',
  'Body.stringValue',
];

/** Up to six columns worth showing for these known fields: the preferred ones first, one per canonical field. */
export function chooseColumns(known: string[]): string[] {
  const chosen: string[] = [];
  const groups = new Set<string>();
  for (const field of PREFERRED_COLUMNS) {
    const key = known.includes(field) ? field : known.find((key) => canonicalField(key) === canonicalField(field));
    if (key && !groups.has(canonicalField(key))) {
      chosen.push(key);
      groups.add(canonicalField(key));
    }
  }
  for (const key of known) {
    if (chosen.length >= 6) break;
    const canonical = canonicalField(key);
    if (groups.has(canonical) || ['level', 'message'].includes(canonical) || SKIPPED_COLUMNS.includes(key)) continue;
    // Bare aliases of nested fields remain searchable, but need not duplicate
    // their dotted column in the small automatic selection.
    if (!key.includes('.') && known.some((other) => other.endsWith('.' + key))) continue;
    // Nor a dotted field whose bare alias a preferred field already chose.
    if (key.includes('.') && chosen.includes(key.slice(key.lastIndexOf('.') + 1))) continue;
    chosen.push(key);
    groups.add(canonical);
  }
  return chosen.slice(0, 6);
}
