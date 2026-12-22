import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summaryMarkdown, toCsv, toMarkdown, toTsv } from './analysis-copy';

test('a Markdown table escapes pipes and backslashes and flattens line breaks', () => {
  assert.equal(
    toMarkdown({ head: ['Count', 'Message'], rows: [[3, 'a | b\nc\\d']] }),
    '| Count | Message |\n| --- | --- |\n| 3 | a \\| b c\\\\d |',
  );
});

test('CSV quotes commas, quotes and line breaks, and defuses formulas', () => {
  const csv = toCsv({
    head: ['n', 'text'],
    rows: [
      [1, 'a,b'],
      [2, 'say "hi"'],
      [3, 'x\ny'],
      [-4, '=SUM(A1)'],
      [5, 'plain'],
    ],
  });
  assert.equal(csv, 'n,text\n1,"a,b"\n2,"say ""hi"""\n3,"x\ny"\n-4,\'=SUM(A1)\n5,plain');
});

test('the summary lists the tiles and a table of error groups', () => {
  const text = summaryMarkdown(
    [
      ['Logs', '41', '1 min'],
      ['Errors', '2'],
    ],
    [[2, 'Failed', '/a.ts:1']],
  );
  assert.match(
    text,
    /^- \*\*Logs:\*\* 41 \(1 min\)\n- \*\*Errors:\*\* 2\n\n\*\*Top error groups\*\*\n\n\| Count \| Error \| Where \|/,
  );
  assert.equal(summaryMarkdown([['Logs', '1']], []), '- **Logs:** 1');
});

test('tab-separated text keeps one cell a cell, and defuses formulas', () => {
  const tsv = toTsv({
    head: ['n', 'text'],
    rows: [
      [1, 'a\tb\r\n c'],
      [-2, '=SUM(A1)'],
      [3, '\t@cmd'],
      [4, '"open, say "hi"'],
      [5, 'plain "quote"'],
      ['', '-5'],
    ],
  });
  const lines = [
    'n\ttext',
    '1\ta b c',
    `-2\t'=SUM(A1)`,
    `3\t'@cmd`,
    '4\t"""open, say ""hi"""',
    '5\tplain "quote"',
    `\t'-5`,
  ];
  assert.equal(tsv, lines.join('\n'));
});
