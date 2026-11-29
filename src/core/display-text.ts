/**
 * Converts a value of unknown shape, such as a field from a connector response, an OTLP attribute or a parsed
 * input, to text without ever producing "[object Object]". Strings stay as they are, numbers, booleans and
 * bigints go through `String`, null and undefined give `fallback`, and anything else becomes JSON.
 */
export function displayText(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  try {
    return JSON.stringify(value) ?? fallback;
  } catch {
    return fallback;
  }
}
