import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeMemento, fakeVscode } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

const fake = fakeVscode();
const ui = {
  get asked() {
    return fake.messages.info.length;
  },
  opened: fake.opened,
};
const { RatingPrompt, RATING_AFTER_MS, RATING_SNOOZE_MS, reviewsUrl } = withVscode(
  fake.vscode,
  () => require('./rating-prompt') as typeof import('./rating-prompt'),
);

function reset(answer: string | undefined) {
  fake.messages.clear();
  fake.messages.answer = answer;
  fake.opened.length = 0;
}

function setup(used = true) {
  const memento = new FakeMemento();
  let now = 1_000_000;
  const prompt = new RatingPrompt(
    memento,
    () => used,
    () => now,
  );
  return { prompt, advance: (ms: number) => (now += ms), stored: memento.stored };
}

test('the rating question waits for days of use over a few sessions, then asks once more at most', async () => {
  reset(undefined);
  const { prompt, advance } = setup();
  prompt.start();
  prompt.dispose();
  assert.equal(await prompt.check(), false, 'not on the first day');
  advance(RATING_AFTER_MS);
  assert.equal(await prompt.check(), false, 'not before the third session');
  prompt.start();
  prompt.start();
  prompt.dispose();
  assert.equal(await prompt.check(), true);
  assert.equal(await prompt.check(), false, 'Not now waits two weeks');
  advance(RATING_SNOOZE_MS);
  assert.equal(await prompt.check(), true);
  advance(RATING_SNOOZE_MS);
  assert.equal(await prompt.check(), false, 'and never asks a third time');
  assert.equal(ui.asked, 2);
});

test('rating opens the store the editor installs from; either answer but Not now ends the questions', async () => {
  reset('Rate Logline');
  const { prompt, advance } = setup();
  for (let i = 0; i < 3; i++) prompt.start();
  prompt.dispose();
  await prompt.check();
  advance(RATING_AFTER_MS);
  assert.equal(await prompt.check(), true);
  assert.match(ui.opened[0], /marketplace\.visualstudio\.com.*surjeetbanga\.logline/);
  advance(RATING_SNOOZE_MS);
  assert.equal(await prompt.check(), false, 'someone who rated is not asked again');
  assert.match(reviewsUrl('Cursor'), /open-vsx\.org\/extension\/surjeetbanga\/logline/);
  // A session that captured nothing is never asked, however long it has been installed.
  const idle = setup(false);
  for (let i = 0; i < 3; i++) idle.prompt.start();
  idle.prompt.dispose();
  idle.advance(RATING_AFTER_MS * 10);
  assert.equal(await idle.prompt.check(), false);
});

test('the answer to the rating question is reported, whichever it was', async () => {
  for (const [answer, reported] of [
    ['Rate Logline', 'accepted'],
    ['Not now', 'later'],
    ["Don't ask again", 'never'],
    [undefined, 'dismissed'],
  ] as const) {
    reset(answer);
    const answers: string[] = [];
    const prompt = new RatingPrompt(
      new FakeMemento({ 'logline.rating': { firstUsed: 0, sessions: 5 } }),
      () => true,
      () => 10 * RATING_AFTER_MS,
      (value) => answers.push(value),
    );
    assert.equal(await prompt.check(), true);
    assert.deepEqual(answers, [reported]);
  }
});
