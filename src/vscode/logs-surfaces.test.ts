import assert from 'node:assert/strict';
import test from 'node:test';
import { fakeVscode } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

const fake = fakeVscode();
const { LogsSurfaces, supportsSecondarySideBar } = withVscode(
  fake.vscode,
  () => require('./logs-surfaces') as typeof import('./logs-surfaces'),
);
type Id = 'panel' | 'side' | 'editor';

function setup(location: 'panel' | 'secondarySideBar' | 'editor' = 'panel', sideBar = true) {
  fake.commands.clear();
  const opened: string[] = [];
  const surfaces = new LogsSurfaces({
    location: () => location,
    sideBar,
    openEditor: () => void opened.push('editor'),
  });
  const surface = (id: Id, visible = true) => {
    const revealed: Id[] = [];
    return { id, visible, revealed, reveal: () => void revealed.push(id) };
  };
  return { surfaces, opened, surface };
}

test('the secondary side bar is offered from VS Code 1.104', () => {
  assert.equal(supportsSecondarySideBar('1.103.2'), false);
  assert.equal(supportsSecondarySideBar('1.104.0'), true);
  assert.equal(supportsSecondarySideBar('1.149.1'), true);
  assert.equal(supportsSecondarySideBar('2.0.0'), true);
  assert.equal(supportsSecondarySideBar(''), false);
  assert.equal(supportsSecondarySideBar('1.99.0'), false);
  assert.equal(supportsSecondarySideBar(), false, 'the running version, 1.99 here');
});

test('the preferred Logs view follows the setting, with the panel where the side bar is not available', () => {
  assert.equal(setup('panel').surfaces.preferred(), 'panel');
  assert.equal(setup('editor').surfaces.preferred(), 'editor');
  assert.equal(setup('secondarySideBar').surfaces.preferred(), 'side');
  assert.equal(setup('secondarySideBar', false).surfaces.preferred(), 'panel');
});

test('requests go to the Logs view shown last while it is open, and otherwise to the preferred one', () => {
  const { surfaces, surface } = setup('panel');
  assert.equal(surfaces.target(), 'panel', 'nothing open');
  const panel = surface('panel');
  const editor = surface('editor');
  const subscriptions = [surfaces.add(panel), surfaces.add(editor)];
  assert.equal(surfaces.target(), 'panel', 'open but not shown yet');
  surfaces.shown('editor');
  assert.equal(surfaces.target(), 'editor');
  surfaces.shown('side');
  assert.equal(surfaces.target(), 'editor', 'a view that is not open is not the target');
  surfaces.shown('panel');
  assert.equal(surfaces.target(), 'panel');
  surfaces.shown('editor');
  subscriptions[1].dispose();
  assert.equal(surfaces.target(), 'panel', 'closing the last shown falls back to the preferred');
});

test('a closed view is forgotten, and a view that replaced it is not', () => {
  const { surfaces, surface } = setup('editor');
  const first = surface('panel');
  const second = surface('panel');
  const added = surfaces.add(first);
  surfaces.add(second);
  surfaces.shown('panel');
  added.dispose();
  assert.equal(surfaces.target(), 'panel', 'the second view of that id is still open');
  assert.equal(surfaces.visible, true);
});

test('the Logs are visible when any open view is', () => {
  const { surfaces, surface } = setup();
  assert.equal(surfaces.visible, false);
  const panel = surface('panel', false);
  const editor = surface('editor', false);
  surfaces.add(panel);
  surfaces.add(editor);
  assert.equal(surfaces.visible, false);
  editor.visible = true;
  assert.equal(surfaces.visible, true);
});

test('show reveals an open view, focuses a closed one, or opens the editor tab', async () => {
  const { surfaces, surface, opened } = setup('panel');
  const editor = surface('editor');
  surfaces.add(editor);
  assert.equal(await surfaces.show('editor'), 'editor');
  assert.deepEqual(editor.revealed, ['editor']);
  assert.equal(surfaces.target(), 'editor', 'shown last');

  assert.equal(await surfaces.show('side'), 'side');
  assert.deepEqual(fake.commands.executed, ['logline.logsSide.focus']);
  assert.equal(surfaces.target(), 'panel', 'a view not open yet takes no requests: the preferred one does');

  fake.commands.clear();
  const panel = surface('panel');
  surfaces.add(panel);
  assert.equal(await surfaces.show(), 'panel', 'the target by default');
  assert.deepEqual(panel.revealed, ['panel']);
  assert.deepEqual(fake.commands.executed, []);

  const closed = setup('editor');
  assert.equal(await closed.surfaces.show(), 'editor');
  assert.deepEqual(closed.opened, ['editor']);
  assert.deepEqual(opened, []);

  const bare = setup('panel');
  await bare.surfaces.show();
  assert.deepEqual(fake.commands.executed, ['logline.logs.focus']);
});
