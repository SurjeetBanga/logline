import assert from 'node:assert/strict';
import { test } from 'node:test';
import { viewer } from '../test/webview-harness';
import { parseLevelWords } from './parser-form';

const runTimers = (timers: Map<number, () => void>) => {
  for (const [id, callback] of timers) {
    timers.delete(id);
    callback();
  }
};

test('Parse lines like this… suggests a rule, previews it as it is typed, and saves it', () => {
  const { get, receive, messages, timers } = viewer();
  const sample = '2026-12-20 10:01:02 WARN slow query';
  receive({ type: 'parserForm', sample, serverId: 's1', source: 'api' });
  assert.equal(get('parserDialog').open, true);
  assert.equal(get('parserName').value, 'api lines');
  assert.deepEqual(
    get('parserSource').children.map((option) => [option.value, option.textContent]),
    [
      ['api', 'This source (api)'],
      ['', 'All sources'],
    ],
  );
  const pattern = get('parserPattern').value;
  assert.match(pattern, /\(\?<time>/);
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: 'parserPreview',
    rule: { name: 'api lines', pattern, source: 'api' },
    sample,
    serverId: 's1',
  });

  // The preview marks the sample's groups and lists the recent lines.
  receive({
    type: 'parserPreview',
    pattern,
    names: ['time', 'level', 'message'],
    groups: [
      { name: 'time', start: 0, end: 19 },
      { name: 'level', start: 20, end: 24 },
      { name: 'message', start: 25, end: 35 },
    ],
    matched: 1,
    total: 2,
    rows: [
      { text: 'x', matched: true, values: { level: 'warn', message: 'slow query' } },
      { text: 'unrelated line', matched: false, values: {} },
    ],
  });
  const marks = get('parserSample').children.filter((child) => child.dataset?.group !== undefined);
  assert.deepEqual(
    marks.map((mark) => [mark.dataset.group, mark.textContent]),
    [
      ['time', '2026-12-20 10:01:02'],
      ['level', 'WARN'],
      ['message', 'slow query'],
    ],
  );
  assert.equal(get('parserCount').textContent, 'Matches 1 of 2 recent lines');
  const [head, body] = get('parserPreview').children[0].children;
  assert.deepEqual(
    head.children[0].children.map((cell) => cell.textContent),
    ['time', 'level', 'message'],
  );
  assert.equal(body.children.length, 2);
  assert.equal(body.children[1].className, 'parser-unmatched');

  // A reply for an older pattern is ignored; a new one is asked for once typing pauses.
  get('parserPattern').value = '^(?<word>\\w+)';
  get('parserPattern').listeners.get('input')!();
  get('parserLevels').value = 'error: E, ERR; warn: W';
  get('parserLevels').listeners.get('input')!();
  receive({ type: 'parserPreview', pattern, names: [], groups: [], matched: 0, total: 0, rows: [], problem: 'old' });
  assert.equal(get('parserProblem').hidden, true);
  runTimers(timers);
  assert.equal(messages.at(-1)?.type, 'parserPreview');
  assert.deepEqual(messages.at(-1)?.rule.levels, { error: ['E', 'ERR'], warn: ['W'] });

  get('parserForm').listeners.get('submit')!({ preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: 'saveParser',
    rule: {
      name: 'api lines',
      pattern: '^(?<word>\\w+)',
      source: 'api',
      levels: { error: ['E', 'ERR'], warn: ['W'] },
    },
  });
  assert.equal(get('parserStatus').textContent, 'Saving…');
  receive({ type: 'parserSaved', ok: true, text: 'Saved "api lines" in your workspace settings.' });
  assert.equal(get('parserStatus').textContent, 'Saved "api lines" in your workspace settings.');
  assert.equal(get('parserCancel').textContent, 'Close');
});

test('level words are read as the setting takes them', () => {
  assert.deepEqual(parseLevelWords('error: E, ERR; warn: W'), { error: ['E', 'ERR'], warn: ['W'] });
  assert.deepEqual(parseLevelWords(' Fatal : F ;; info:'), { fatal: ['F'] });
  assert.equal(parseLevelWords(''), undefined);
});

test('a source with a very long name gets a rule name the editor accepts', () => {
  const { get, receive } = viewer();
  receive({ type: 'parserForm', sample: 'x', serverId: 's', source: 'node '.repeat(60) });
  assert.ok(get('parserName').value.length <= 120);
});
