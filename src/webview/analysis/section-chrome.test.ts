import assert from 'node:assert/strict';
import { test } from 'node:test';
import { viewer } from '../../test/webview-harness';

const groups = [
  {
    key: 'a',
    message: 'Disk full | on /data',
    count: 9,
    first: 1000,
    last: 5000,
    sampleIds: [],
    trend: [],
    query: 'a',
  },
  { key: 'b', message: 'Card declined', count: 5, first: 3000, last: 4000, sampleIds: [], trend: [], query: 'b' },
  { key: 'c', message: 'Timeout calling db', count: 1, first: 2000, last: 9000, sampleIds: [], trend: [], query: 'c' },
];
const analysis = {
  rate: [{ bucket: 0, count: 5, anomalous: false }],
  errors: [{ bucket: 0, count: 1, anomalous: false }],
  latency: [],
  statusCodes: [{ code: '200', count: 4 }],
  patterns: [],
  errorGroups: groups,
  range: { from: 0, to: 1000 },
  summary: { events: 5, errors: 1, sources: 1, outside: 0 },
};

function open(saved: Record<string, unknown> = {}) {
  const view = viewer(saved);
  view.get('analyze').listeners.get('click')!();
  const request = view.messages.filter((m) => m.type === 'analysis').at(-1)!;
  const answer = (extra: Record<string, unknown> = {}) =>
    view.receive({ type: 'analysis', requestId: request.requestId, analysis: { ...analysis, ...extra } });
  answer();
  return { ...view, answer, content: view.get('analysisContent') };
}

test('the jump bar has a chip for each section there is, with counts', () => {
  const { content } = open();
  const chips = content.querySelectorAll('.jump-chip').map((chip) => chip.textContent);
  assert.deepEqual(chips, ['Volume', 'Errors 3', 'Status', 'Copy summary']);
});

test('collapsing a section hides its body, is saved, and comes back from the saved state', () => {
  const { content, savedStates } = open();
  const toggle = content.querySelectorAll('.section-toggle').find((item) => item.dataset.toggle === 'errors')!;
  assert.equal(toggle.attributes['aria-expanded'], 'true');
  toggle.listeners.get('click')!();
  assert.deepEqual(savedStates.at(-1)!.collapsedSections, ['errors']);
  const after = content.querySelectorAll('.section-toggle').find((item) => item.dataset.toggle === 'errors')!;
  assert.equal(after.attributes['aria-expanded'], 'false');
  assert.equal(content.querySelectorAll('.section-body').filter((body) => body.hidden).length, 1);
  // A reload: a new panel with the saved state starts collapsed.
  const reloaded = open({ collapsedSections: ['errors', 7] });
  assert.equal(reloaded.content.querySelectorAll('.section-body').filter((body) => body.hidden).length, 1);
  // A chip for a collapsed section opens it.
  reloaded.content
    .querySelectorAll('.jump-chip')
    .find((chip) => chip.dataset.jump === 'errors')!
    .listeners.get('click')!();
  assert.equal(reloaded.content.querySelectorAll('.section-body').filter((body) => body.hidden).length, 0);
  assert.equal(reloaded.savedStates.at(-1)!.collapsedSections, undefined);
});

test('the filter narrows error groups, sort reorders them, and both outlast a redraw', () => {
  const { content, answer } = open();
  const texts = () => content.querySelectorAll('.group-text').map((text) => text.textContent);
  assert.deepEqual(texts(), ['Disk full | on /data', 'Card declined', 'Timeout calling db']);
  const sort = (name: string) =>
    content
      .querySelectorAll('.section-sort')
      .flatMap((group) => group.children)
      .find((b) => b.dataset.sort === name)!;
  sort('errors|first').listeners.get('click')!();
  assert.deepEqual(texts(), ['Card declined', 'Timeout calling db', 'Disk full | on /data']);
  sort('errors|last').listeners.get('click')!();
  assert.deepEqual(texts(), ['Timeout calling db', 'Disk full | on /data', 'Card declined']);
  const input = content.querySelectorAll('.section-filter')[0];
  input.value = 'DISK';
  input.listeners.get('input')!();
  assert.deepEqual(texts(), ['Disk full | on /data']);
  answer();
  assert.deepEqual(texts(), ['Disk full | on /data'], 'the refresh keeps the filter');
  assert.equal(content.querySelectorAll('.section-filter')[0].value, 'DISK');
  assert.equal(
    content
      .querySelectorAll('.section-sort')
      .flatMap((g) => g.children)
      .filter((b) => b.attributes['aria-pressed'] === 'true')[0].textContent,
    'Last seen',
  );
  content.querySelectorAll('.section-filter')[0].value = 'nothing';
  content.querySelectorAll('.section-filter')[0].listeners.get('input')!();
  assert.equal(content.querySelectorAll('.analysis-empty')[0].textContent, 'No error groups match.');
});

test('a section menu copies its rows as Markdown or CSV, and Copy summary copies the totals', async () => {
  const { content, clipboard } = open();
  const menu = () => content.querySelectorAll('.menu-button').find((item) => item.dataset.menu === 'errors')!;
  assert.equal(content.querySelectorAll('.menu-item').length, 0);
  menu().listeners.get('click')!();
  assert.equal(menu().attributes['aria-expanded'], 'true');
  const items = content.querySelectorAll('.menu-item');
  assert.deepEqual(
    items.map((item) => item.textContent),
    ['Copy as Markdown', 'Copy as CSV'],
  );
  items[0].listeners.get('click')!();
  assert.equal(content.querySelectorAll('.menu-item').length, 0, 'choosing closes the menu');
  menu().listeners.get('click')!();
  content.querySelectorAll('.menu-item')[1].listeners.get('click')!();
  await Promise.resolve();
  assert.match(
    clipboard[0],
    /^\| Count \| Error \| Location \| First seen \| Last seen \|\n\| --- .*\n\| 9 \| Disk full \\\| on \/data \|/,
  );
  assert.match(
    clipboard[1],
    /^Count,Error,Location,First seen,Last seen\n9,Disk full \| on \/data,,1970-01-01T00:00:01.000Z,/,
  );
  content.querySelectorAll('.summary-button')[0].listeners.get('click')!();
  assert.match(clipboard[2], /^- \*\*Logs:\*\* 5/);
  assert.match(clipboard[2], /\*\*Top error groups\*\*[\s\S]*Disk full/);
});

test('Escape closes an open menu', () => {
  const { content, get } = open();
  content.querySelectorAll('.menu-button')[0].listeners.get('click')!();
  const prevented: string[] = [];
  get('analysisContent').listeners.get('keydown')!({
    key: 'Escape',
    target: content.querySelectorAll('.menu-item')[0],
    preventDefault: () => prevented.push('x'),
    stopPropagation() {},
  });
  assert.equal(content.querySelectorAll('.menu-item').length, 0);
  assert.equal(prevented.length, 1);
});
