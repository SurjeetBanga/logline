import assert from 'node:assert/strict';
import test from 'node:test';
import { harEntryRecord } from './har-entries';
import { parseLogLine } from './log-event';
import { getField } from './query/query';

const NOW = Date.UTC(2026, 0, 2, 3, 4, 5);
const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';

const entry = {
  startedDateTime: '2026-01-02T03:04:05.000Z',
  time: 212.4,
  _resourceType: 'fetch',
  request: {
    method: 'POST',
    url: 'http://localhost:4000/api/orders?page=2',
    headers: [
      { name: 'Content-Type', value: 'application/json' },
      { name: 'traceparent', value: `00-${traceId}-00f067aa0ba902b7-01` },
      { name: 'Cookie', value: 'session=1' },
    ],
    postData: { mimeType: 'application/json', text: '{"item":7,"password":"p"}' },
  },
  response: {
    status: 500,
    headers: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
    content: { size: 23, mimeType: 'application/json; charset=utf-8', text: '{"error":"out of stock"}' },
    headersSize: 100,
    bodySize: 23,
    _transferSize: 345,
  },
};

test('a HAR entry is the record browser capture makes of the same request, with its details', () => {
  const record = harEntryRecord(entry, NOW)!;
  assert.deepEqual(record, {
    timestamp: new Date(NOW + 212).toISOString(),
    level: 'error',
    message: 'POST /api/orders 500 (212 ms)',
    kind: 'request',
    method: 'POST',
    url: 'http://localhost:4000/api/orders?page=2',
    path: '/api/orders',
    host: 'localhost:4000',
    status: 500,
    type: 'fetch',
    durationMs: 212,
    bytes: 345,
    contentType: 'application/json',
    traceId,
    requestHeaders: {
      'content-type': 'application/json',
      traceparent: `00-${traceId}-00f067aa0ba902b7-01`,
      cookie: '[REDACTED]',
    },
    responseHeaders: { 'content-type': 'application/json; charset=utf-8' },
    requestBody: '{"item":7,"password":"[REDACTED]"}',
    responseBody: '{"error":"out of stock"}',
  });
  const event = parseLogLine(JSON.stringify(record), 'import', 1, new Date(NOW));
  assert.equal(event.level, 'error');
  assert.equal(String(getField(event, 'status')), '500');
  assert.equal(String(getField(event, 'requestHeaders.content-type')), 'application/json');
});

test('a request with no answer is a failure, and unknown sizes and times are left out', () => {
  const record = harEntryRecord(
    {
      startedDateTime: 'not a date',
      time: -1,
      request: { method: 'GET', url: 'http://localhost:4000/api' },
      response: { status: 0, bodySize: -1, _error: 'net::ERR_CONNECTION_REFUSED', content: { size: 0 } },
    },
    NOW,
  )!;
  assert.equal(record.timestamp, new Date(NOW).toISOString());
  assert.equal(record.level, 'error');
  assert.equal(record.message, 'GET /api net::ERR_CONNECTION_REFUSED');
  assert.equal(record.failure, 'net::ERR_CONNECTION_REFUSED');
  for (const field of ['status', 'durationMs', 'bytes', 'requestHeaders', 'responseBody'])
    assert.ok(!(field in record), field);
  assert.equal(harEntryRecord({ request: { url: 'x' }, response: {} }, NOW)!.failure, 'no response');
});

test('a request the page gave up on is canceled, not an error', () => {
  const canceled = harEntryRecord({
    request: { method: 'GET', url: 'http://localhost/search?q=a' },
    response: { status: 0, _error: 'net::ERR_ABORTED' },
  })!;
  assert.equal(canceled.failure, 'canceled');
  assert.notEqual(canceled.level, 'error');
});

test('sizes fall back to the body and headers, and a base64 body is not kept', () => {
  const record = harEntryRecord(
    {
      startedDateTime: '2026-01-02T03:04:05.000Z',
      time: 5,
      request: { method: 'GET', url: 'http://localhost:4000/logo.png' },
      response: {
        status: 200,
        headersSize: 50,
        bodySize: 1000,
        content: { mimeType: 'image/png', text: 'iVBORw0KGgo=', encoding: 'base64' },
      },
    },
    NOW,
  )!;
  assert.equal(record.level, 'info');
  assert.equal(record.bytes, 1050);
  assert.equal(record.contentType, 'image/png');
  assert.ok(!('responseBody' in record));
});

test('an entry without a request is not a record', () => {
  assert.equal(harEntryRecord(undefined), undefined);
  assert.equal(harEntryRecord({}), undefined);
  assert.equal(harEntryRecord({ request: {} }), undefined);
});
