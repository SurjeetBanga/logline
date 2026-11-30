import assert from 'node:assert/strict';
import { test } from 'node:test';
import { viewer } from '../test/webview-harness';

test('toolbar popovers escape the horizontal search scroller', () => {
  const { get } = viewer();
  get('levelMenu').className = 'level-menu';
  get('levelMenu').hidden = true;
  get('levelButton').listeners.get('click')!({ stopPropagation() {} });
  assert.equal(get('levelMenu').hidden, false);
  assert.equal(get('levelMenu').style.position, 'fixed');

  get('searchToolsPanel').className = 'saved-searches';
  get('searchToolsPanel').hidden = true;
  get('searchTools').listeners.get('click')!({ stopPropagation() {} });
  assert.equal(get('searchToolsPanel').hidden, false);
  assert.equal(get('searchToolsPanel').style.position, 'fixed');
});

test('opening a popover does not close it first', () => {
  const { get } = viewer();
  get('levelMenu').hidden = true;
  const button = get('levelButton');
  const expanded: string[] = [];
  Object.defineProperty(button, 'ariaExpanded', {
    set: (value: string) => {
      expanded.push(value);
    },
  });
  button.listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(expanded, ['true']);
});
