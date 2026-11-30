import { create } from '../dom';
import type { ViewerState } from '../state';
import { toCsv, toMarkdown, type Table } from './analysis-copy';

const MENU_ITEMS: [string, string][] = [
  ['md', 'Copy as Markdown'],
  ['csv', 'Copy as CSV'],
];

/**
 * What surrounds each section of the Analyze tab: a header that collapses it, a menu that copies its rows,
 * and the bar of chips under which the sections are one click away. Which are collapsed is kept in the
 * panel's saved state; which menu is open outlasts the redraw as logs arrive.
 */
export function createChrome(
  state: ViewerState,
  save: () => void,
  /** Draws the tab again. */
  redraw: () => void,
  view: () => HTMLElement | undefined,
  /** The text of "Copy summary". */
  summary: () => string,
) {
  let menu: string | undefined;
  /** What to focus once the next draw is on the page. */
  let next: string | undefined;

  function copy(text: string) {
    const note = view()?.querySelector('.analysis-copied');
    const say = (message: string) => note && (note.textContent = message);
    navigator.clipboard.writeText(text).then(
      () => say('Copied'),
      () => say('Could not copy'),
    );
  }

  function button(label: string, className: string, data: [string, string]) {
    const element = create('button');
    element.type = 'button';
    element.className = className;
    element.textContent = label;
    element.dataset[data[0]] = data[1];
    return element;
  }

  /** Gives a section a header that collapses it, and a menu to copy its rows when it has them. */
  function decorate(section: HTMLElement, id: string, label: string, table?: () => Table): HTMLElement {
    const [heading, ...rest] = Array.from(section.children) as HTMLElement[];
    if (!heading) return section;
    const collapsed = state.collapsedSections.has(id);
    section.dataset.section = id;
    const toggle = button('', 'section-toggle', ['toggle', id]);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.setAttribute('aria-label', label);
    toggle.addEventListener('click', () => {
      if (!state.collapsedSections.delete(id)) state.collapsedSections.add(id);
      save();
      redraw();
    });
    const head = create('div');
    head.className = 'section-head';
    head.append(toggle, heading);
    if (table) {
      const wrap = create('div');
      wrap.className = 'section-menu';
      const open = button('⋯', 'menu-button', ['menu', id]);
      open.setAttribute('aria-haspopup', 'menu');
      open.setAttribute('aria-expanded', String(menu === id));
      open.setAttribute('aria-label', `Copy ${label}`);
      open.addEventListener('click', () => {
        menu = menu === id ? undefined : id;
        next = menu && `[data-copy="${id}|md"]`;
        redraw();
      });
      wrap.append(open);
      if (menu === id) {
        const list = create('div');
        list.className = 'menu-list';
        list.setAttribute('role', 'menu');
        for (const [format, label] of MENU_ITEMS) {
          const item = button(label, 'menu-item', ['copy', `${id}|${format}`]);
          item.setAttribute('role', 'menuitem');
          item.addEventListener('click', () => {
            const rows = table();
            copy(format === 'md' ? toMarkdown(rows) : toCsv(rows));
            menu = undefined;
            next = `[data-menu="${id}"]`;
            redraw();
          });
          list.append(item);
        }
        wrap.append(list);
      }
      head.append(wrap);
    }
    const body = create('div');
    body.className = 'section-body';
    body.hidden = collapsed;
    body.append(...rest);
    section.replaceChildren(head, body);
    return section;
  }

  /** The bar of chips, one to each section there is, and the button that copies the summary. */
  function nav(chips: { id: string; label: string }[]): HTMLElement {
    const bar = create('nav');
    bar.className = 'analysis-nav chart-wide';
    bar.setAttribute('aria-label', 'Sections');
    for (const { id, label } of chips) {
      const chip = button(label, 'jump-chip', ['jump', id]);
      chip.addEventListener('click', () => {
        // A collapsed section opens when jumped to, so there is something to see.
        if (state.collapsedSections.delete(id)) {
          save();
          redraw();
        }
        const target = view()?.querySelector(`[data-section="${id}"]`);
        target?.scrollIntoView({ block: 'start' });
      });
      bar.append(chip);
    }
    const copySummary = button('Copy summary', 'jump-chip summary-button', ['summary', '']);
    copySummary.addEventListener('click', () => copy(summary()));
    const note = create('span');
    note.className = 'analysis-copied';
    note.setAttribute('role', 'status');
    bar.append(copySummary, note);
    return bar;
  }

  /** After a draw: focus goes where the last key or click meant it to. */
  function drawn() {
    if (next) view()?.querySelector<HTMLElement>(next)?.focus();
    next = undefined;
  }

  /** The keys of an open menu: arrows between its items, Escape and Tab close it. */
  function key(event: KeyboardEvent) {
    if (!menu) return;
    const items = Array.from(view()?.querySelectorAll<HTMLElement>('.menu-item') ?? []);
    const at = items.indexOf(event.target as HTMLElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      items.at((at + (event.key === 'ArrowDown' ? 1 : -1)) % items.length)?.focus();
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault();
      event.stopPropagation();
      next = `[data-menu="${menu}"]`;
      menu = undefined;
      redraw();
    }
  }

  /** A click elsewhere closes an open menu. */
  function outside(event: Event) {
    if (!menu || (event.target as Element).closest?.('.section-menu')) return;
    menu = undefined;
    redraw();
  }

  return { decorate, nav, drawn, key, outside };
}
