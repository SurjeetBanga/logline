import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summaryMarkdown, toCsv, toMarkdown } from './analysis-copy';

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
