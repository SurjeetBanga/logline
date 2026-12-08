import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OverviewFix } from '../../protocol/overview';
import { setup, view } from '../../test/overview-harness';
import { fixLine } from './fixes';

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

test('fixLine waits for the agent, then counts the changed files, with the plural as needed', () => {
  assert.equal(fixLine(fix()), 'waiting for changes');
  assert.equal(fixLine(fix({ phase: 'changed', files: 1 })), '1 file changed · waiting for npm test to run');
  assert.equal(fixLine(fix({ phase: 'changed', files: 1200 })), '1,200 files changed · waiting for npm test to run');
});

test('fixLine says Logline runs the source again when it can, and when it checks', () => {
  assert.equal(fixLine(fix({ phase: 'changed', files: 3, rerun: true })), '3 files changed · rerunning npm test soon');
  assert.equal(fixLine(fix({ phase: 'checking', files: 2 })), '2 files changed · checking npm test…');
});

test('fixLine tells what a fixed run showed, with or without other errors', () => {
  assert.equal(fixLine(fix({ phase: 'fixed', events: 58, errors: 0 })), 'not seen in 58 events, no other errors');
  assert.equal(fixLine(fix({ phase: 'fixed', events: 1, errors: 1 })), 'not seen in 1 event, 1 other error');
  assert.match(fixLine(fix({ phase: 'fixed', events: 9, errors: 4 })), /4 other errors$/);
});

test('fixLine tells how often a failing error happened again', () => {
  assert.equal(fixLine(fix({ phase: 'failing', occurrences: 1 })), 'happened again in npm test');
  assert.equal(fixLine(fix({ phase: 'failing', occurrences: 3 })), 'happened 3 more times in npm test');
  assert.equal(fixLine(fix({ phase: 'failing', occurrences: 12_000 })), 'happened 12k more times in npm test');
});

const cards = (all: ReturnType<typeof setup>['all']) =>
  all().filter((node) => /^fix (handed|changed|checking|fixed|failing)$/.test(node.className));

test('each fix is a row in the Errors section with its error and where it stands', () => {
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
  for (const line of [
    'Claude Code · waiting for changes',
    'Fixed · not seen in 5 events, no other errors',
    'Not fixed · happened again in npm test',
  ])
    assert.ok(shown.includes(line), line);
  assert.ok(shown.includes('Error: boom') && shown.includes('Other') && shown.includes('Third'));
  const message = all().find((node) => node.className === 'grow fix-message');
  assert.equal(message?.title, 'Error: boom\nsrc/a.ts:4\nShow the error', 'the location is in the tooltip');
  assert.equal(cards(all)[0].attributes['aria-label'], 'Fixing with Claude Code: Error: boom');
  assert.equal(cards(all)[0].attributes.role, 'group');
});

test('a fix that is going shows a spinner and no result actions', () => {
  const { overview, all, key } = setup();
  overview.render(view({ fixes: [fix({ phase: 'checking', files: 2 })] }));
  assert.ok(all().some((node) => node.className === 'fix-icon spinner'));
  assert.equal(key('fix:again:1'), undefined);
  assert.equal(key('fix:changes:1'), undefined);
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

test('a failing row sends the fix back, and its error shows the error', () => {
  const { overview, posted, click, keys } = setup();
  overview.render(view({ fixes: [fix({ id: '3', phase: 'failing', occurrences: 2 })] }));
  assert.ok(!keys().includes('fix:changes:3'));
  click('fix:again:3');
  click('fix:show:3');
  assert.deepEqual(posted, [
    { type: 'fix', id: '3', action: 'again' },
    { type: 'fix', id: '3', action: 'show' },
  ]);
});

test('a fixed row reviews the changes, and its close button dismisses it', () => {
  const { overview, posted, click, keys, texts } = setup();
  overview.render(view({ fixes: [fix({ id: '5', phase: 'fixed', events: 40, errors: 0 })] }));
  assert.ok(!keys().includes('fix:again:5'));
  assert.ok(texts().includes('Review'));
  click('fix:changes:5');
  click('fix:close:5');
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
