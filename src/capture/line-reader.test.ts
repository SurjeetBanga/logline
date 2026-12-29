import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import test from 'node:test';
import { cuts, fuzz } from '../test/fuzz';
import { LineReader } from './line-reader';

function read(chunks: readonly Buffer[], limit?: number): { line: string; truncated: boolean }[] {
  const lines: { line: string; truncated: boolean }[] = [];
  const reader = new LineReader((line, truncated) => lines.push({ line, truncated }), limit);
  for (const chunk of chunks) reader.write(chunk);
  reader.end();
  return lines;
}

/** Cut bytes at the given fractions of their length; a cut may fall inside a multi-byte character. */
function splitBytes(bytes: Buffer, points: readonly number[]): Buffer[] {
  const at = [...new Set(points.map((point) => Math.floor(point * (bytes.length + 1))))].sort((a, b) => a - b);
  const parts: Buffer[] = [];
  let from = 0;
  for (const point of at) {
    parts.push(bytes.subarray(from, point));
    from = point;
  }
  parts.push(bytes.subarray(from));
  return parts;
}

test('a line reader drops the carriage return and empty lines, and keeps the rest', () => {
  assert.deepEqual(
    read([Buffer.from('a\r\n\nb\nc')]).map((entry) => entry.line),
    ['a', 'b', 'c'],
  );
});

const text = fc
  .array(fc.oneof(fc.string({ maxLength: 12 }), fc.constantFrom('\n', '\r\n', '\r', 'é', '€', '😀')), { maxLength: 20 })
  .map((parts) => Buffer.from(parts.join(''), 'utf8'));

test('line reader: lines are the text between newlines, wherever the bytes are split', async () => {
  await fc.assert(
    fc.property(text, cuts, (bytes, points) => {
      const expected = bytes
        .toString('utf8')
        .split('\n')
        .map((line) => line.replace(/\r$/, ''))
        .filter(Boolean);
      assert.deepEqual(
        read(splitBytes(bytes, points)).map((entry) => entry.line),
        expected,
      );
    }),
    fuzz(500),
  );
});

test('line reader: arbitrary bytes, even invalid UTF-8, read the same split or whole', async () => {
  await fc.assert(
    fc.property(fc.uint8Array({ maxLength: 60 }), cuts, (data, points) => {
      const bytes = Buffer.from(data);
      assert.deepEqual(read(splitBytes(bytes, points)), read([bytes]));
    }),
    fuzz(500),
  );
});

test('line reader: a line is cut at the limit and says so', async () => {
  await fc.assert(
    fc.property(text, cuts, fc.integer({ min: 1, max: 20 }), (bytes, points, limit) => {
      const lines = read(splitBytes(bytes, points), limit);
      for (const { line, truncated } of lines) {
        assert.ok(line.length <= limit);
        assert.ok(line || truncated);
      }
      // The same limit gives the same lines however the bytes arrive.
      assert.deepEqual(lines, read([bytes], limit));
      // Nothing is dropped from a line that fits.
      if (
        bytes
          .toString('utf8')
          .split('\n')
          .every((line) => line.length <= limit)
      )
        assert.ok(lines.every((entry) => !entry.truncated));
    }),
    fuzz(500),
  );
});
