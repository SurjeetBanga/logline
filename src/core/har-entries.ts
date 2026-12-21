import { requestRecord, traceIdOf, type BrowserRecord } from './browser-events';
import { headerPairs, requestDetails } from './request-details';

// A HAR file's entries (one request each, as a browser's network panel saves them) as the records browser
// capture makes of the requests it sees, so an imported HAR reads, searches, and analyzes like a captured browser.

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
// HAR uses -1 for a size or time it does not know.
const known = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

/** A media type without its parameters, as the browser reports it: `application/json; charset=utf-8` is `application/json`. */
const mediaType = (value: string | undefined) => value?.split(';', 1)[0].trim() || undefined;

/** The record for one HAR entry, with its headers and bodies; undefined when it names no request. */
export function harEntryRecord(entry: unknown, now = Date.now()): BrowserRecord | undefined {
  if (!isObject(entry) || !isObject(entry.request)) return undefined;
  const { request } = entry;
  const url = text(request.url);
  if (!url) return undefined;
  const response = isObject(entry.response) ? entry.response : {};
  const content = isObject(response.content) ? response.content : {};
  const postData = isObject(request.postData) ? request.postData : {};
  // A request that got no answer has status 0, and Chromium says why in `_error`.
  const answered = known(response.status) || undefined;
  const error = text(response._error);
  // A request the page gave up on did not fail, as browser capture reports it.
  const failure = answered ? undefined : error === 'net::ERR_ABORTED' ? 'canceled' : (error ?? 'no response');
  const started = Date.parse(text(entry.startedDateTime) ?? '');
  const durationMs = known(entry.time) !== undefined ? Math.round(entry.time as number) : undefined;
  const headers = Object.fromEntries(headerPairs(request.headers));
  const transferred = known(response._transferSize);
  const body = known(response.bodySize);
  const responseType = mediaType(text(content.mimeType));
  const record = requestRecord(
    {
      method: text(request.method) ?? 'GET',
      url,
      type: text(entry._resourceType),
      status: answered,
      durationMs,
      bytes: transferred ?? (body !== undefined ? body + (known(response.headersSize) ?? 0) : undefined),
      contentType: responseType,
      failure,
      traceId: traceIdOf(headers),
      endedMs: Number.isFinite(started) ? started + (durationMs ?? 0) : undefined,
    },
    now,
  );
  // A body saved as base64 is binary, such as an image.
  const responseBody = content.encoding === undefined ? content.text : undefined;
  return {
    ...record,
    ...requestDetails({
      requestHeaders: request.headers,
      responseHeaders: response.headers,
      requestBody: postData.text,
      requestType: mediaType(text(postData.mimeType)),
      responseBody,
      responseType,
    }),
  };
}
