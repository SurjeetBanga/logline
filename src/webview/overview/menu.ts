import { collect, findKey, type Child, type Ctx, type Shape } from './dom';

// What the toolbars of the overview share: their icons, a button and a search input, and the popover menu behind
// a filter button. Only one menu is open at a time; `ui.menu` says which.

export type MenuName = 'sources' | 'sessions';

const stroke = (d: string, width = '1.3'): Shape => [
  'path',
  { d, fill: 'none', stroke: 'currentColor', 'stroke-width': width },
];

export const icons = {
  monitor: [
    [
      'rect',
      {
        x: '2',
        y: '3',
        width: '12',
        height: '8',
        rx: '1',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '1.2',
      },
    ],
    stroke('M5 13h6', '1.2'),
  ] as Shape[],
  cloud: [stroke('M4.5 12h7a2.5 2.5 0 0 0 .3-5A3.5 3.5 0 0 0 5 6.2 2.9 2.9 0 0 0 4.5 12z', '1.2')],
  funnel: [['path', { d: 'M2 3h12l-4.5 5.5V13l-3-1.5v-3z', fill: 'currentColor' }]] as Shape[],
  down: [stroke('M4 6l4 4 4-4', '1.8')],
  live: [stroke('M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z', '1.2')],
  search: [
    ['circle', { cx: '7', cy: '7', r: '4.2', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.3' }],
    stroke('M10.2 10.2 14 14'),
  ] as Shape[],
  lines: [stroke('M2 4h12M2 8h12M5 12h9')],
  plus: [stroke('M8 3v10M3 8h10', '1.4')],
  check: [stroke('M3 8.5 6.5 12 13 4.5', '1.6')],
  play: [['path', { d: 'M5 3v10l8-5z', fill: 'currentColor' }]] as Shape[],
  debug: [
    ['circle', { cx: '8', cy: '8', r: '5.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.3' }],
    ['path', { d: 'M6.5 5.5v5l4-2.5z', fill: 'currentColor' }],
  ] as Shape[],
  restart: [stroke('M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3', '1.4')],
  external: [stroke('M9 3h4v4M13 3 7 9M11 9.5V13H3V5h3.5', '1.3')],
  warning: [stroke('M8 2 14.5 13.5h-13zM8 6.5V10M8 11.8v.4', '1.3')],
  stop: [['rect', { x: '4', y: '4', width: '8', height: '8', rx: '1', fill: 'currentColor' }]] as Shape[],
  trace: [stroke('M2 4h6M5 8h7M8 12h6', '1.5')],
  cross: [stroke('M4 4l8 8M12 4l-8 8', '1.8')],
  sparkle: [
    ['path', { d: 'M8 1.5 9.4 6.6 14.5 8 9.4 9.4 8 14.5 6.6 9.4 1.5 8 6.6 6.6z', fill: 'currentColor' }],
  ] as Shape[],
};

export interface ToolOptions {
  key: string;
  /** Classes after `tool`. */
  className?: string;
  title: string;
  /** The accessible name, when the content has no text. */
  label?: string;
  pressed?: boolean;
  /** Opens a menu; says whether it is open. */
  expanded?: boolean;
}

/** A toolbar button. */
export function tool(ctx: Ctx, options: ToolOptions, ...content: Child[]): HTMLElement {
  const { el, keyed } = ctx.dom;
  const button = keyed(el('button', options.className ? `tool ${options.className}` : 'tool', ...content), options.key);
  button.title = options.title;
  if (options.label !== undefined) button.setAttribute('aria-label', options.label);
  if (options.pressed !== undefined) button.setAttribute('aria-pressed', String(options.pressed));
  if (options.expanded !== undefined) {
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', String(options.expanded));
  }
  return button;
}

/** The button that opens a menu: the filter button with its funnel and chevron. */
export const filterButton = (ctx: Ctx, key: string, label: string, expanded: boolean) =>
  tool(
    ctx,
    { key, title: label, label, expanded },
    ctx.dom.svg('icon', ...icons.funnel),
    ctx.dom.svg('icon small', ...icons.down),
  );

export interface SearchOptions {
  /** The key of the toggle button; the input is `<key>-input`. */
  key: string;
  label: string;
  /** Which transient flag of `ui` says whether the input is open. */
  flag: 'searchOpen' | 'sessionsSearchOpen';
  value: string;
  /** Called with the text as it changes; it must not draw the whole view. */
  onInput(value: string): void;
  /** Escape: clear what the input narrows by. */
  onClear(): void;
}

/** A search toggle button, and its input while it is open. */
export function search(ctx: Ctx, options: SearchOptions): { button: HTMLElement; input?: HTMLInputElement } {
  const { el, keyed, svg } = ctx.dom;
  const { key, label, flag } = options;
  const open = ctx.ui[flag];
  const button = tool(ctx, { key, title: label, label, pressed: open }, svg('icon', ...icons.search));
  button.addEventListener('click', () => {
    ctx.ui[flag] = !ctx.ui[flag];
    // Closing the search drops its query, as Escape does, so nothing stays narrowed by a hidden input.
    if (!ctx.ui[flag]) {
      options.onClear();
      ctx.persist();
    }
    ctx.draw();
    if (ctx.ui[flag]) findKey(ctx.root, `${key}-input`)?.focus();
  });
  if (!open) return { button };
  const input = keyed(el('input', 'search-input'), `${key}-input`) as HTMLInputElement;
  input.type = 'search';
  input.value = options.value;
  input.placeholder = label;
  input.setAttribute('aria-label', label);
  input.addEventListener('input', () => options.onInput(input.value));
  input.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault?.();
    options.onClear();
    ctx.ui[flag] = false;
    ctx.persist();
    ctx.draw();
    findKey(ctx.root, key)?.focus();
  });
  return { button, input };
}

/** What a menu lists. A radio sets one choice and closes the menu; a checkbox toggles one and keeps it open. */
export type MenuEntry =
  | { type: 'heading'; name: string }
  | { type: 'separator' }
  | { type: 'radio'; key: string; name: string; checked: boolean; run(): void }
  | { type: 'checkbox'; key: string; name: string; checked: boolean; count?: number; run(): void };

const menuItems = (ctx: Ctx, key: string): HTMLElement[] => {
  const menu = findKey(ctx.root, key);
  return menu ? collect(menu, (node) => node.getAttribute?.('role')?.startsWith('menuitem') === true) : [];
};

/** Closes the open menu, and gives focus back to the button that opened it. */
export function closeMenu(ctx: Ctx, refocus: boolean): void {
  if (!ctx.ui.menu) return;
  ctx.ui.menu = false;
  ctx.draw();
  if (refocus) findKey(ctx.root, ctx.ui.opener)?.focus();
}

/**
 * Puts the open menu over the page next to the button that opened it: below it when it fits, else above,
 * else as far down as the view allows. It is fixed to the view, so a menu at the end of the page, or in a
 * short side bar, is never cut off; it is placed again after each redraw and when the page scrolls.
 */
export function placeMenu(root: HTMLElement, ui: { menu: unknown; opener: string }): void {
  if (!ui.menu) return;
  const popup = collect(root, (node) => node.getAttribute?.('role') === 'menu')[0];
  const opener = findKey(root, ui.opener);
  const view = root.ownerDocument?.defaultView;
  if (!popup || !opener?.getBoundingClientRect || !view) return;
  const margin = 8;
  const anchor = opener.getBoundingClientRect();
  const { innerWidth: width, innerHeight: height } = view;
  const menuWidth = popup.offsetWidth;
  const menuHeight = popup.offsetHeight;
  const below = height - anchor.bottom - margin;
  const above = anchor.top - margin;
  const top =
    menuHeight <= below
      ? anchor.bottom + 2
      : menuHeight <= above
        ? anchor.top - 2 - menuHeight
        : Math.max(margin, height - margin - menuHeight);
  popup.style.top = `${Math.round(top)}px`;
  popup.style.left = `${Math.round(Math.max(margin, Math.min(anchor.left, width - margin - menuWidth)))}px`;
}

/** What a button does to its menu: opens it, closing any other, or closes it. */
export function toggleMenu(ctx: Ctx, name: MenuName, menuKey: string, opener: string): () => void {
  return () => {
    if (ctx.ui.menu === name) return closeMenu(ctx, true);
    ctx.ui.menu = name;
    ctx.ui.opener = opener;
    ctx.draw();
    menuItems(ctx, menuKey)[0]?.focus({ preventScroll: true });
  };
}

/** A popover menu with arrow, Home, End, Escape, and Tab handling. */
export function menu(ctx: Ctx, key: string, label: string, entries: MenuEntry[]): HTMLElement {
  const { el, text, keyed, svg } = ctx.dom;
  const popup = keyed(el('div', 'menu'), key);
  popup.setAttribute('role', 'menu');
  popup.setAttribute('aria-label', label);
  const item = (
    entry: Extract<MenuEntry, { key: string }>,
    role: string,
    count: number | undefined,
    run: () => void,
  ) => {
    const button = keyed(
      el(
        'button',
        'menu-item',
        svg(entry.checked ? 'icon' : 'icon blank', ...icons.check),
        text('grow', entry.name),
        count !== undefined && text('muted', String(count)),
      ),
      entry.key,
    );
    button.setAttribute('role', role);
    button.setAttribute('aria-checked', String(entry.checked));
    button.addEventListener('click', run);
    return button;
  };
  for (const entry of entries) {
    if (entry.type === 'heading') popup.append(el('div', 'menu-heading', entry.name));
    else if (entry.type === 'separator') popup.append(el('div', 'menu-separator'));
    else if (entry.type === 'radio')
      popup.append(
        item(entry, 'menuitemradio', undefined, () => {
          entry.run();
          ctx.persist();
          ctx.ui.menu = false;
          ctx.draw();
          findKey(ctx.root, ctx.ui.opener)?.focus();
        }),
      );
    else
      popup.append(
        item(entry, 'menuitemcheckbox', entry.count, () => {
          entry.run();
          ctx.persist();
          ctx.draw();
        }),
      );
  }
  popup.addEventListener('keydown', (event: KeyboardEvent) => {
    const items = menuItems(ctx, key);
    const at = items.indexOf(event.target as HTMLElement);
    const move = (index: number) => {
      event.preventDefault?.();
      items[(index + items.length) % items.length]?.focus();
    };
    if (event.key === 'ArrowDown') move(at + 1);
    else if (event.key === 'ArrowUp') move(at < 0 ? items.length - 1 : at - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(items.length - 1);
    else if (event.key === 'Escape') {
      event.preventDefault?.();
      closeMenu(ctx, true);
    } else if (event.key === 'Tab') closeMenu(ctx, false);
  });
  return popup;
}
