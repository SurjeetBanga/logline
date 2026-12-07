import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Element, viewer } from '../../test/webview-harness';
import { createPaging } from './show-more';

/** A paged list of `items` numbers drawn into a fresh section, with what its footer offers. */
function draw(paging: ReturnType<typeof createPaging>, options: { items: number; total?: number; cap?: number }) {
  const container = new Element();
  const asked: number[] = [];
  paging.pagedList(container as unknown as HTMLElement, {
    id: 'rows',
    items: Array.from({ length: options.items }, (_, index) => index),
    page: 20,
    total: options.total,
    cap: options.cap,
    onMore: options.total === undefined ? undefined : () => asked.push(paging.wanted('rows') ?? 0),
    render: (item) => Object.assign(new Element(), { className: 'row', textContent: String(item) }) as never,
  });
  const list = container.children[0];
  return {
    asked,
    rows: () => list.children[0].children.length,
    footer: () => (list.children[1]?.children ?? []).map((part) => part.textContent),
    click: (label: RegExp) =>
      list.children[1].children.find((part) => label.test(part.textContent))!.listeners.get('click')!(),
  };
}

test('a long list shows a page at a time, and Show less goes back to the first', () => {
  viewer();
  let shown = 0;
  const paging = createPaging(() => shown++);
  const list = draw(paging, { items: 50 });
  assert.equal(list.rows(), 20);
  assert.deepEqual(list.footer(), ['Show 20 more · 30 left']);
  list.click(/^Show 20 more/);
  assert.equal(list.rows(), 40);
  assert.deepEqual(list.footer(), ['Show 10 more · 10 left', 'Show less']);
  list.click(/^Show 10 more/);
  assert.equal(list.rows(), 50);
  assert.deepEqual(list.footer(), ['Show less']);
  assert.equal(paging.wanted('rows'), 50);
  assert.equal(shown, 2, 'each Show more is heard, though its rows were loaded');
  list.click(/^Show less/);
  assert.equal(list.rows(), 20);
  assert.equal(shown, 2, 'Show less is not Show more');
  assert.equal(paging.wanted('rows'), undefined);
  assert.deepEqual(draw(paging, { items: 20 }).footer(), [], 'a list of one page has no footer');
});

test('a list asks for rows it has not loaded, says it is loading, and keeps how far it was expanded', () => {
  viewer();
  const paging = createPaging();
  const first = draw(paging, { items: 20, total: 64, cap: 200 });
  assert.deepEqual(first.footer(), ['Show 20 more · 44 left']);
  first.click(/^Show 20 more/);
  assert.deepEqual(first.asked, [40], 'it asks for the rows the next page needs');
  assert.deepEqual(first.footer(), ['Loading…', 'Show less']);
  // The next draw brings the rows, and keeps the expansion.
  const second = draw(paging, { items: 40, total: 64, cap: 200 });
  assert.equal(second.rows(), 40);
  assert.deepEqual(second.footer(), ['Show 20 more · 24 left', 'Show less']);
  // A draw before the rows came shows what is loaded, without waiting forever.
  second.click(/^Show 20 more/);
  assert.equal(draw(paging, { items: 40, total: 64, cap: 200 }).rows(), 40);
  // Once the list fits a page, how far it was expanded is forgotten.
  draw(paging, { items: 10, total: 10 });
  assert.equal(paging.wanted('rows'), undefined);
});

test('a list past what the host sends says how many it leaves out', () => {
  viewer();
  const paging = createPaging();
  const list = draw(paging, { items: 100, total: 150, cap: 100 });
  for (let page = 0; page < 4; page++) list.click(/^Show 20 more/);
  assert.equal(list.rows(), 100);
  assert.deepEqual(list.footer(), ['50 more not listed; narrow the search to see them', 'Show less']);
  assert.equal(paging.widest('ro'), 100);
  assert.equal(paging.widest('other'), undefined);
});
