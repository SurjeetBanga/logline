import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import test from 'node:test';
import { parseLogLine } from '../core/log-event';
import type { LogEvent } from '../core/types';
import { fuzz } from '../test/fuzz';
import { serializeExport, type ExportFormat } from './log-export';
import { importRecords, parseCsv } from './log-import';

// What Logline exports it can read back, whatever the text of the logs and however the file is read.
// FUZZ_RUNS and FUZZ_SEED search further (see src/test/fuzz.ts).
const text = fc
  .array(
    fc.oneof(
      fc.string({ maxLength: 8 }),
      fc.constantFrom('"', ',', '\n', '\r\n', '\\', '[', ']', '{', '}', ' ', 'é', '😀', '""', '\t'),
    ),
    { minLength: 1, maxLength: 8 },
  )
  .map((parts) => parts.join(''));

const line = fc.oneof(
  text.filter((value) => value.trim() !== '' && !/^\s*[[{]/.test(value)),
  fc
    .record({
      message: text,
      level: fc.constantFrom('info', 'warn', 'error'),
      service: text,
      extra: fc.dictionary(
        fc.constantFrom('a', 'a,b', 'c"d', 'e\nf', 'user.id'),
        fc.oneof(text, fc.integer(), fc.boolean()),
      ),
    })
    .map(({ extra, ...rest }) => JSON.stringify({ ...extra, ...rest })),
);

function events(lines: readonly string[]): LogEvent[] {
  return lines.map((raw, index) => parseLogLine(raw, 'stdout', index + 1, new Date(1_700_000_000_000 + index)));
}

async function* chunked(text: string, size: number): AsyncGenerator<Uint8Array> {
  const bytes = Buffer.from(text, 'utf8');
  for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size);
}

async function imported(text: string, format: ExportFormat, size: number): Promise<string[]> {
  const records: string[] = [];
  for await (const record of importRecords(chunked(text, size), format)) {
    assert.equal(record.truncated, false);
    records.push(record.raw);
  }
  return records;
}

for (const format of ['jsonl', 'json'] as const) {
  test(`${format} export read back gives the same events, however the file is split`, async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(line, { maxLength: 6 }), fc.integer({ min: 4, max: 64 }), async (lines, size) => {
        const all = events(lines);
        const records = await imported(serializeExport(all, format), format, size);
        assert.deepEqual(
          records.map((record) => JSON.parse(record) as unknown),
          JSON.parse(JSON.stringify(all)),
        );
      }),
      fuzz(30),
    );
  });
}

test('CSV export read back gives each event its original line, however the file is split', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(line, { maxLength: 6 }), fc.integer({ min: 4, max: 64 }), async (lines, size) => {
      const all = events(lines);
      const records = await imported(serializeExport(all, 'csv'), 'csv', size);
      assert.deepEqual(
        records,
        all.map((event) => event.raw),
      );
      // Parsed again, each is the event it came from.
      records.forEach((raw, index) => {
        const again = parseLogLine(raw, 'stdout', index + 1, new Date(all[index].timestampMs ?? 0));
        assert.equal(again.message, all[index].message);
        assert.equal(again.level, all[index].level);
        assert.deepEqual(again.fields, all[index].fields);
      });
    }),
    fuzz(30),
  );
});

test('a CSV cell with quotes, commas, and line breaks is read back as written', async () => {
  await fc.assert(
    fc.property(fc.array(fc.array(text, { minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 4 }), (rows) => {
      const cell = (value: string) => (/[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
      const written = rows.map((row) => row.map(cell).join(',')).join('\n') + '\n';
      assert.deepEqual(parseCsv(written), rows);
    }),
    fuzz(500),
  );
});
