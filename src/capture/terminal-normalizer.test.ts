import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import test from 'node:test';
import { cuts, fuzz, splitAt } from '../test/fuzz';
import { TerminalNormalizer, terminalLevel } from './terminal-normalizer';

test('terminal normalizer handles split ANSI sequences and redraws', () => {
  const lines: string[] = [];
  const normalizer = new TerminalNormalizer((line) => lines.push(line.text));
  normalizer.write('\x1b[3');
  normalizer.write('1m[ERROR] failed\x1b[0m\nprogress 1');
  normalizer.write('\rprogress 2\n');
  normalizer.end();
  assert.deepEqual(lines, ['[ERROR] failed', 'progress 2']);
});

test('terminal normalizer ignores an empty chunk after a carriage return', () => {
  const lines: string[] = [];
  const normalizer = new TerminalNormalizer((line) => lines.push(line.text));
  normalizer.write('a\r');
  normalizer.write('');
  normalizer.end();
  assert.deepEqual(lines, ['a']);
});

test('terminal normalizer ends an unterminated escape sequence at a line boundary, however the stream is split', () => {
  for (const chunks of [
    ['\x1b[\r\nabc\n'],
    ['\x1b[\r', '\nabc\n'],
    ['\x1b]0;title\nabc\x07\n'],
    ['\x1b]0;title\n', 'abc\x07\n'],
  ]) {
    const lines: string[] = [];
    const normalizer = new TerminalNormalizer((line) => lines.push(line.text));
    for (const chunk of chunks) normalizer.write(chunk);
    normalizer.end();
    assert.deepEqual(lines, ['abc'], JSON.stringify(chunks));
  }
});

test('terminal normalizer skips alternate screen content and bounds lines', () => {
  const lines: { text: string; truncated: boolean }[] = [];
  const normalizer = new TerminalNormalizer((line) => lines.push(line), 4);
  normalizer.write('\x1b[?1049hsecret\n\x1b[?1049lhello world\n');
  assert.deepEqual(lines, [{ text: 'hell', truncated: true }]);
});

test('terminal levels require an explicit leading marker', () => {
  assert.equal(terminalLevel('[WARN] slow'), 'warn');
  assert.equal(terminalLevel('request returned an error'), 'unclassified');
});

test('terminal normalizer preserves ordinary CRLF line endings across chunks', () => {
  const lines: string[] = [];
  const normalizer = new TerminalNormalizer((line) => lines.push(line.text));
  normalizer.write('first\r');
  normalizer.write('\nsecond\r\n');
  assert.deepEqual(lines, ['first', 'second']);
});

test('terminal normalizer removes OSC hyperlinks without leaking terminator bytes', () => {
  const lines: string[] = [];
  const normalizer = new TerminalNormalizer((line) => lines.push(line.text));
  normalizer.write('\u001b]8;;https://example.test\u001b\\click me\u001b]8;;\u001b\\\n');
  assert.deepEqual(lines, ['click me']);
});

test('terminal normalizer bounds an unterminated escape sequence', () => {
  const lines: string[] = [];
  const normalizer = new TerminalNormalizer((line) => lines.push(line.text), 32);
  normalizer.write('\u001b]' + 'x'.repeat(100_000));
  normalizer.write('recovered\n');
  assert.deepEqual(lines, []);
});

test('terminal normalizer resynchronises after a malformed escape at a line boundary', () => {
  const lines: string[] = [];
  const normalizer = new TerminalNormalizer((line) => lines.push(line.text));
  normalizer.write('\u001b]bad OSC without terminator\nrecovered\n');
  assert.deepEqual(lines, ['recovered']);
});

test('terminal normalizer ends the line before an oversized malformed escape', () => {
  const lines: string[] = [];
  const normalizer = new TerminalNormalizer((line) => lines.push(line.text));
  normalizer.write(`before\u001b[${'1;'.repeat(4096)}`);
  normalizer.write('still escape\nafter\n');
  assert.deepEqual(lines, ['before', 'after']);
});

test('terminal normalizer keeps complete ANSI sequences in long chunks', () => {
  const lines: { text: string; truncated: boolean }[] = [];
  const normalizer = new TerminalNormalizer((line) => lines.push(line));
  normalizer.write(`\u001b[32m${'x'.repeat(5000)}\u001b[0m\n`);
  normalizer.end();
  assert.equal(lines.length, 1);
  assert.equal(lines[0].text.length, 5000);
  assert.equal(lines[0].truncated, false);
});

// Properties over random terminal streams. FUZZ_RUNS and FUZZ_SEED search further (see src/test/fuzz.ts).
const terminalText = fc
  .array(
    fc.oneof(
      { weight: 6, arbitrary: fc.constantFrom('a', 'b', ' ', '1', '[', ']', '?', ';', 'm', 'h', 'l', '\\', '\t') },
      { weight: 3, arbitrary: fc.constantFrom('\x1b', '\x1b[', '\x1b]', '\x07', '\r', '\n', '\r\n') },
      { weight: 1, arbitrary: fc.constantFrom('\x1b[?1049h', '\x1b[?1049l', '\x1b[31m', '\x1b[0m', '\x00', 'é', '😀') },
      { weight: 1, arbitrary: fc.string() },
    ),
    { maxLength: 40 },
  )
  .map((parts) => parts.join(''));

function normalize(chunks: readonly string[], limit?: number): { text: string; truncated: boolean }[] {
  const lines: { text: string; truncated: boolean }[] = [];
  const normalizer = new TerminalNormalizer((line) => lines.push(line), limit);
  for (const chunk of chunks) normalizer.write(chunk);
  normalizer.end();
  return lines;
}

test('terminal normalizer: random streams never throw, and lines hold no control characters or trailing space', async () => {
  await fc.assert(
    fc.property(terminalText, cuts, fc.integer({ min: 1, max: 30 }), (text, points, limit) => {
      for (const line of normalize(splitAt(text, points), limit)) {
        assert.ok(line.text.length <= limit, 'a line stays within the limit');
        assert.doesNotMatch(line.text, /[\x00-\x08\x0a-\x1f\x7f]/, 'control characters are removed');
        assert.equal(line.text, line.text.trimEnd());
        assert.ok(line.text || line.truncated, 'an empty line is only emitted when truncated');
      }
    }),
    fuzz(300),
  );
});

test('terminal normalizer: where a stream is split into chunks does not change its lines', async () => {
  await fc.assert(
    fc.property(terminalText, cuts, (text, points) => {
      assert.deepEqual(normalize(splitAt(text, points)), normalize([text]));
    }),
    fuzz(500),
  );
});
