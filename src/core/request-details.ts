import { displayText } from './display-text';
import { isSensitiveKey, redactText } from './redaction';

// A request's headers and bodies as fields of its record, from a browser or a HAR file: bounded, and with
// credentials taken out before they are kept, so neither the panel nor an export ever holds them.

/** How much of a body is kept. */
export const MAX_BODY = 16 * 1024;
const MAX_HEADERS = 64;
const MAX_HEADER_VALUE = 2000;
const REDACTED = '[REDACTED]';

/** The fields a request's details add to its record. */
export interface RequestDetails {
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  requestBody?: string;
  responseBody?: string;
}

const clip = (value: string, length: number) => (value.length > length ? `${value.slice(0, length)}…` : value);

/**
 * Headers as name and value pairs, whether given as an object, as the DevTools Protocol does, or as a list of
 * `{ name, value }`, as a HAR file does.
 */
export function headerPairs(headers: unknown): [string, string][] {
  const pairs: [string, string][] = [];
  if (Array.isArray(headers)) {
    for (const header of headers) {
      if (!header || typeof header !== 'object') continue;
      const { name, value } = header as Record<string, unknown>;
      if (typeof name === 'string' && name) pairs.push([name, displayText(value)]);
    }
  } else if (headers && typeof headers === 'object') {
    for (const [name, value] of Object.entries(headers)) if (name) pairs.push([name, displayText(value)]);
  }
  return pairs;
}

/**
 * Headers as one object by lower-cased name, a repeated header's values joined. The value of a header that
 * carries a credential, such as `Authorization`, `Cookie`, or `X-Api-Key`, is redacted. Undefined when there are none.
 */
export function detailHeaders(headers: unknown): Record<string, string> | undefined {
  const kept: Record<string, string> = {};
  let count = 0;
  for (const [given, value] of headerPairs(headers)) {
    const name = given.toLowerCase();
    // `__proto__` would set the object's prototype rather than add a header.
    if (name === '__proto__') continue;
    // Redacted before it is cut, as a token cut short no longer reads as one; `MAX_BODY` bounds the work.
    const shown = isSensitiveKey(name) ? REDACTED : clip(redactText(value.slice(0, MAX_BODY)), MAX_HEADER_VALUE);
    if (Object.hasOwn(kept, name)) {
      if (kept[name] !== REDACTED) kept[name] = clip(`${kept[name]}, ${shown}`, MAX_HEADER_VALUE);
      continue;
    }
    if (count++ >= MAX_HEADERS) break;
    kept[name] = shown;
  }
  return count ? kept : undefined;
}

const TEXTUAL = /^text\/|[/+](?:json|xml|javascript|ecmascript|graphql|x-www-form-urlencoded)\b/i;

/** Whether a body of this type reads as text; a body of unknown type is taken as text. */
export function isTextual(mimeType: string | undefined): boolean {
  return !mimeType || TEXTUAL.test(mimeType);
}

/**
 * A body as kept: text only, its first `MAX_BODY` characters, with secrets in it redacted as in an export. Undefined
 * for an empty or binary body.
 */
export function detailBody(body: unknown, mimeType?: string): string | undefined {
  if (typeof body !== 'string' || !body || !isTextual(mimeType)) return undefined;
  // Redacted before it is cut, so a secret at the cut is not left half shown; twice the length bounds the work.
  return clip(redactText(body.length > 2 * MAX_BODY ? body.slice(0, 2 * MAX_BODY) : body), MAX_BODY);
}

/** The details that were given, as fields to add to a request's record. */
export function requestDetails(parts: {
  requestHeaders?: unknown;
  responseHeaders?: unknown;
  requestBody?: unknown;
  requestType?: string;
  responseBody?: unknown;
  responseType?: string;
}): RequestDetails {
  const requestHeaders = detailHeaders(parts.requestHeaders);
  const responseHeaders = detailHeaders(parts.responseHeaders);
  const requestBody = detailBody(parts.requestBody, parts.requestType);
  const responseBody = detailBody(parts.responseBody, parts.responseType);
  return {
    ...(requestHeaders ? { requestHeaders } : {}),
    ...(responseHeaders ? { responseHeaders } : {}),
    ...(requestBody ? { requestBody } : {}),
    ...(responseBody ? { responseBody } : {}),
  };
}

/** The origin a request is to, such as `http://localhost:4000`; undefined for an address that is not http(s). */
export function requestOrigin(url: string): string | undefined {
  try {
    const { protocol, origin } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' ? origin : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether a request to `url` keeps its details, by `logline.browser.requestDetails`: an entry is an origin, such as
 * `http://localhost:4000`, or a host and port for any scheme, such as `localhost:4000`.
 */
export function wantsDetails(url: string, origins: readonly string[]): boolean {
  if (!origins.length) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return origins.some((given) => {
    const entry = given.trim().toLowerCase().replace(/\/+$/, '');
    return entry.includes('://') ? requestOrigin(entry) === parsed.origin : entry === parsed.host;
  });
}
