import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OverviewFix } from '../../protocol/overview';
import { setup, view } from '../../test/overview-harness';
import { fixResult, fixSteps } from './fixes';

const fix = (extra: Partial<OverviewFix> = {}): OverviewFix => ({
  id: '1',
  message: 'Error: boom',
  location: 'src/a.ts:4',
  agent: 'Claude Code',
  phase: 'handed',
  files: 0,
  source: 'npm test',
  ...extra,
});

test('fixSteps for a fix just handed over waits for the agent to change the code', () => {
  assert.deepEqual(fixSteps(fix()), [
    ['done', 'Sent the error and its logs to Claude Code'],
    ['now', 'Waiting for Claude Code to change the code'],
    ['todo', 'Wait for npm test to run again'],
    ['todo', 'Check the error is gone and nothing new broke'],
  ]);
});

test('fixSteps says Logline runs the source again when it can', () => {
  assert.deepEqual(fixSteps(fix({ rerun: true }))[2], ['todo', 'Run npm test again once the changes settle']);
});

test('fixSteps counts the changed files, with the plural as needed', () => {
  assert.deepEqual(fixSteps(fix({ phase: 'changed', files: 1 })).slice(0, 3), [
    ['done', 'Sent the error and its logs to Claude Code'],
    ['done', '1 file changed'],
    ['todo', 'Wait for npm test to run again'],
  ]);
  assert.deepEqual(fixSteps(fix({ phase: 'changed', files: 3, rerun: true }))[1], ['done', '3 files changed']);
  assert.deepEqual(fixSteps(fix({ phase: 'changed', files: 1200 }))[1], ['done', '1,200 files changed']);
});

test('fixSteps shows the run being checked as the step under way', () => {
  const steps = fixSteps(fix({ phase: 'checking', files: 2, rerun: true }));
  assert.deepEqual(
    steps.map(([state]) => state),
    ['done', 'done', 'now', 'todo'],
  );
  assert.equal(steps[2][1], 'Checking npm test…');
});

test('fixResult tells what a fixed run showed, with or without other errors', () => {
  assert.equal(
    fixResult(fix({ phase: 'fixed', events: 58, errors: 0 })),
    'It did not happen in 58 events from npm test since the change. No other errors.',
  );
  assert.equal(
    fixResult(fix({ phase: 'fixed', events: 1, errors: 1 })),
    'It did not happen in 1 event from npm test since the change. 1 other error logged.',
  );
  assert.match(fixResult(fix({ phase: 'fixed', events: 9, errors: 4 })), /4 other errors logged\.$/);
});

test('fixResult tells how often a failing error happened again', () => {
  assert.equal(fixResult(fix({ phase: 'failing', occurrences: 1 })), 'It happened again in npm test.');
  assert.equal(fixResult(fix({ phase: 'failing', occurrences: 3 })), 'It happened 3 more times in npm test.');
  assert.equal(fixResult(fix({ phase: 'failing', occurrences: 12_000 })), 'It happened 12k more times in npm test.');
});

const cards = (all: ReturnType<typeof setup>['all']) =>
  all().filter((node) => /^fix (handed|changed|checking|fixed|failing)$/.test(node.className));

test('each fix is a card in the Errors section with its title, message, and location', () => {
  const { overview, all, texts } = setup();
  overview.render(
    view({
      fixes: [
        fix({ id: '1' }),
        fix({ id: '2', phase: 'fixed', events: 5, errors: 0, message: 'Other' }),
        fix({ id: '3', phase: 'failing', occurrences: 1, message: 'Third', location: undefined }),
      ],
    }),
  );
  assert.deepEqual(
    cards(all).map((card) => card.className),
    ['fix handed', 'fix fixed', 'fix failing'],
  );
  const shown = texts();
  for (const title of ['Fixing with Claude Code', 'Fixed and verified', 'Not fixed yet'])
    assert.ok(shown.includes(title));
  assert.ok(shown.includes('src/a.ts:4') && shown.includes('Other') && shown.includes('Third'));
  assert.equal(cards(all)[0].attributes['aria-label'], 'Fixing with Claude Code: Error: boom');
  assert.equal(cards(all)[0].attributes.role, 'group');
});

test('a fix that is not settled shows its steps, with the one under way marked as current', () => {
  const { overview, all, key } = setup();
  overview.render(view({ fixes: [fix({ phase: 'changed', files: 2 })] }));
  const items = all().filter((node) => node.className.startsWith('step '));
  assert.deepEqual(
    items.map((item) => item.className),
    ['step done', 'step done', 'step todo', 'step todo'],
    'with nothing under way, none is current',
  );
  overview.render(view({ fixes: [fix({ phase: 'checking', files: 2 })] }));
  const now = all().filter((node) => node.className.startsWith('step '));
  assert.deepEqual(
    now.map((item) => item.attributes['aria-current']),
    [undefined, undefined, 'step', undefined],
  );
  assert.equal(key('fix:again:1'), undefined, 'no result buttons while it is going');
});

test('the close button stops watching a fix that is going, and dismisses a settled one', () => {
  const { overview, posted, click, key } = setup();
  overview.render(view({ fixes: [fix({ id: '7' })] }));
  assert.equal(key('fix:close:7').title, 'Stop watching this fix');
  click('fix:close:7');
  overview.render(view({ fixes: [fix({ id: '7', phase: 'fixed', events: 1, errors: 0 })] }));
  assert.equal(key('fix:close:7').attributes['aria-label'], 'Dismiss');
  click('fix:close:7');
  assert.deepEqual(posted, [
    { type: 'fix', id: '7', action: 'dismiss' },
    { type: 'fix', id: '7', action: 'dismiss' },
  ]);
});

test('a failing card sends the fix back or shows the error', () => {
  const { overview, posted, click, keys } = setup();
  overview.render(view({ fixes: [fix({ id: '3', phase: 'failing', occurrences: 2 })] }));
  assert.ok(!keys().includes('fix:changes:3') && !keys().includes('fix:dismiss:3'));
  click('fix:again:3');
  click('fix:show:3');
  assert.deepEqual(posted, [
    { type: 'fix', id: '3', action: 'again' },
    { type: 'fix', id: '3', action: 'show' },
  ]);
});

test('a fixed card reviews the changes or is done', () => {
  const { overview, posted, click, keys, texts } = setup();
  overview.render(view({ fixes: [fix({ id: '5', phase: 'fixed', events: 40, errors: 0 })] }));
  assert.ok(!keys().includes('fix:again:5') && !keys().includes('fix:show:5'));
  assert.ok(texts().includes('Review changes') && texts().includes('Done'));
  click('fix:changes:5');
  click('fix:dismiss:5');
  assert.deepEqual(posted, [
    { type: 'fix', id: '5', action: 'changes' },
    { type: 'fix', id: '5', action: 'dismiss' },
  ]);
});

test('fix cards show even when there are no errors in the logs', () => {
  const { overview, all, texts } = setup();
  overview.render(view({ errors: 0, errorGroups: [], errorGroupCount: 0, fixes: [fix()] }));
  assert.equal(cards(all).length, 1);
  assert.ok(texts().includes('No errors'));
});

test('without fixes there are no cards', () => {
  const { overview, all } = setup();
  overview.render(view());
  assert.equal(cards(all).length, 0);
});
