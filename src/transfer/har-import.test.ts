import assert from 'node:assert/strict';
import test from 'node:test';
import { HarEntryFramer, harRecords } from './har-import';

async function* chunks(text: string, size: number) {
  const bytes = Buffer.from(text);
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
}
async function read(text: string, size = 7) {
  const records = [];
  for await (const record of harRecords(chunks(text, size))) records.push(JSON.parse(record.raw));
  return records;
}

const request = (url: string, extra: object = {}) => ({
  startedDateTime: '2026-01-02T03:04:05.000Z',
  time: 10,
  request: { method: 'GET', url, headers: [] },
  response: { status: 200, headers: [], content: { mimeType: 'application/json', text: '{"ok":true}' } },
  ...extra,
});

const har = (entries: unknown[]) => ({
  log: {
    version: '1.2',
    creator: { name: 'test', version: '1', comment: 'entries: [ { "not": "these" } ]' },
    pages: [{ id: 'page_1', title: 'entries', pageTimings: {} }],
    entries,
    comment: 'after',
  },
});

test('the entries of a HAR file become requests, in any chunk size', async () => {
  const text =
    '\uFEFF' + JSON.stringify(har([request('http://localhost/a'), request('http://localhost/b?x="]}"')]), null, 2);
  for (const size of [1, 7, 65536]) {
    const records = await read(text, size);
    assert.deepEqual(
      records.map((record) => [record.kind, record.url, record.responseBody]),
      [
        ['request', 'http://localhost/a', '{"ok":true}'],
        ['request', 'http://localhost/b?x="]}"', '{"ok":true}'],
      ],
      `size ${size}`,
    );
  }
});

test('long strings are cut as they are read, outside escapes, so the entry stays JSON', () => {
  const long = 'é\\"\\u00e9'.repeat(40_000);
  const text = `{"log":{"entries":[{"a":"${long}","b":"after"}]}}`;
  for (const size of [1, 1000, text.length]) {
    const fresh = new HarEntryFramer();
    const entries: string[] = [];
    for (let i = 0; i < text.length; i += size) entries.push(...fresh.write(text.slice(i, i + size)));
    assert.equal(entries.length, 1, `size ${size}`);
    const entry = JSON.parse(entries[0]);
    assert.ok(entry.a.length <= 64 * 1024 + 1 && entry.a.endsWith('…'), `size ${size}`);
    assert.equal(entry.b, 'after');
    assert.ok(fresh.found);
  }
});

test('a huge base64 body does not keep the entry from importing', async () => {
  const records = await read(
    JSON.stringify(
      har([
        request('http://localhost/big.png', {
          response: {
            status: 200,
            content: { mimeType: 'image/png', encoding: 'base64', text: 'A'.repeat(5_000_000) },
          },
        }),
      ]),
    ),
    65536,
  );
  assert.equal(records.length, 1);
  assert.equal(records[0].contentType, 'image/png');
  assert.ok(!('responseBody' in records[0]));
});

test('a file that is not HAR is refused, and an empty HAR has no records', async () => {
  await assert.rejects(read('[{"message":"a log"}]'), /not a HAR file/);
  await assert.rejects(read('{"entries":[{"request":{"url":"http://x"}}]}'), /not a HAR file/);
  assert.deepEqual(await read(JSON.stringify(har([]))), []);
  // An entry that is not JSON, or names no request, is passed over.
  assert.deepEqual(await read('{"log":{"entries":[{"request":{}},{"x":1}]}}'), []);
});
