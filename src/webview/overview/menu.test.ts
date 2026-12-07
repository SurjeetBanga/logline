import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placeMenu } from './menu';

// placeMenu reads only sizes and positions, so plain objects stand in for the page.
interface Rect {
  top: number;
  bottom: number;
  left: number;
}

function page(anchor: Rect, menu: { width: number; height: number }, view = { width: 300, height: 400 }) {
  const style: Record<string, string> = {};
  const popup = {
    dataset: {},
    children: [],
    offsetWidth: menu.width,
    offsetHeight: menu.height,
    style,
    getAttribute: (name: string) => (name === 'role' ? 'menu' : null),
  };
  const opener = {
    dataset: { key: 'filter' },
    children: [],
    getAttribute: () => null,
    getBoundingClientRect: () => anchor,
  };
  const root = {
    dataset: {},
    children: [opener, popup],
    getAttribute: () => null,
    ownerDocument: { defaultView: { innerWidth: view.width, innerHeight: view.height } },
  } as unknown as HTMLElement;
  return { root, style };
}

test('the menu opens below its button when it fits there', () => {
  const { root, style } = page({ top: 100, bottom: 124, left: 20 }, { width: 200, height: 150 });
  placeMenu(root, { menu: 'sources', opener: 'filter' });
  assert.deepEqual(style, { top: '126px', left: '20px' });
});

test('a menu with no room below opens above its button', () => {
  const { root, style } = page({ top: 300, bottom: 324, left: 20 }, { width: 200, height: 150 });
  placeMenu(root, { menu: 'sessions', opener: 'filter' });
  assert.deepEqual(style, { top: '148px', left: '20px' });
});

test('a menu with room on neither side stays inside the view, and never past its right edge', () => {
  const { root, style } = page({ top: 150, bottom: 174, left: 200 }, { width: 200, height: 300 });
  placeMenu(root, { menu: 'sources', opener: 'filter' });
  assert.deepEqual(style, { top: '92px', left: '92px' });
});

test('nothing is placed while no menu is open, or without its button', () => {
  const { root, style } = page({ top: 100, bottom: 124, left: 20 }, { width: 200, height: 150 });
  placeMenu(root, { menu: false, opener: 'filter' });
  placeMenu(root, { menu: 'sources', opener: 'missing' });
  assert.deepEqual(style, {});
});
