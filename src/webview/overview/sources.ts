import type { OverviewSource, OverviewView } from '../../protocol/overview';
import type { SourceKind } from '../../core/types';
import { chevron, collect, findKey, section, shortCount, type Child, type Ctx, type Shape } from './dom';

// The Sources section: a Local and a Connections list, a toolbar to narrow and group it, and the menu behind it.

export const GROUPS = [
  'Terminals',
  'Commands and tasks',
  'Files',
  'Browser',
  'Agent sessions',
  'OpenTelemetry',
  'Debug',
  'Other',
] as const;

const GROUP_OF: Partial<Record<SourceKind, string>> = {
  terminal: 'Terminals',
  process: 'Commands and tasks',
  task: 'Commands and tasks',
  file: 'Files',
  import: 'Files',
  browser: 'Browser',
  agent: 'Agent sessions',
  otel: 'OpenTelemetry',
  debug: 'Debug',
};

/** The group a kind of source is listed under. */
export const groupOf = (kind?: SourceKind): string => (kind && GROUP_OF[kind]) || 'Other';

export interface SourceFilter {
  live: boolean;
  hiddenKinds: string[];
  query: string;
}

/** What the filters leave: running sources only when live, not of a hidden kind, and matching the search. */
export function filterSources(list: OverviewSource[], filter: SourceFilter, byKind: boolean): OverviewSource[] {
  const query = filter.query.trim().toLowerCase();
  return list.filter(
    (source) =>
      (!filter.live || source.running) &&
      (!byKind || !filter.hiddenKinds.includes(groupOf(source.kind))) &&
      (query === '' || source.label.toLowerCase().includes(query)),
  );
}

/** The sources by kind group, in a fixed order, without empty groups; the order within a group is kept. */
export function groupSources(list: OverviewSource[]): { name: string; items: OverviewSource[] }[] {
  const groups = GROUPS.map((name) => ({ name: name as string, items: [] as OverviewSource[] }));
  for (const source of list) groups.find((group) => group.name === groupOf(source.kind))!.items.push(source);
  return groups.filter((group) => group.items.length > 0);
}

const stroke = (d: string, width = '1.3'): Shape => [
  'path',
  { d, fill: 'none', stroke: 'currentColor', 'stroke-width': width },
];
const icons = {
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
};

export function sourcesSection(ctx: Ctx, view: OverviewView) {
  const { dom, state, ui, host } = ctx;
  const { el, text, keyed, svg, dot, linkButton } = dom;
  const local = state.tab === 'local';
  const list = local ? view.local : view.connections;
  const byKind = local;

  const close = (refocus: boolean) => {
    if (!ui.menu) return;
    ui.menu = false;
    ctx.draw();
    if (refocus) findKey(ctx.root, ui.opener)?.focus();
  };

  const tabs = el('div', 'switch');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Kind of source');
  for (const [tab, name, items, icon] of [
    ['local', 'Local', view.local, icons.monitor],
    ['connections', 'Connections', view.connections, icons.cloud],
  ] as const) {
    const button = keyed(
      el('button', 'switch-tab', svg('icon', ...icon), text('switch-name', name), text('count', String(items.length))),
      `tab:${tab}`,
    );
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(state.tab === tab));
    button.addEventListener('click', () => {
      state.tab = tab;
      ui.menu = false;
      ctx.persist();
      ctx.draw();
    });
    tabs.append(button);
  }

  const add = local
    ? linkButton('add-logs', 'Add logs…', ctx.command('addLogs'), 'link-button add')
    : linkButton('add-connection', 'Add connection', ctx.command('addConnection'), 'link-button add');
  add.prepend(svg('icon', ...icons.plus));

  const toggleMenu = (opener: string) => () => {
    if (ui.menu) return close(true);
    ui.menu = true;
    ui.opener = opener;
    ctx.draw();
    // In a short side bar the menu can open past the bottom of the view: bring all of it into sight.
    findKey(ctx.root, 'menu')?.scrollIntoView?.({ block: 'nearest' });
    menuItems()[0]?.focus({ preventScroll: true });
  };
  const menuItems = (): HTMLElement[] => {
    const menu = findKey(ctx.root, 'menu');
    return menu ? collect(menu, (node) => node.getAttribute?.('role')?.startsWith('menuitem') === true) : [];
  };
  const running = list.filter((source) => source.running).length;

  const filterButton = keyed(
    el('button', 'tool', svg('icon', ...icons.funnel), svg('icon small', ...icons.down)),
    'filter',
  );
  filterButton.title = 'Filter sources';
  filterButton.setAttribute('aria-label', 'Filter sources');
  filterButton.setAttribute('aria-haspopup', 'menu');
  filterButton.setAttribute('aria-expanded', String(ui.menu));
  filterButton.addEventListener('click', toggleMenu('filter'));

  const liveButton = keyed(el('button', 'tool live', svg('icon', ...icons.live), `Live · ${running}`), 'live');
  liveButton.setAttribute('aria-pressed', String(state.live));
  liveButton.title = 'Show only running sources';
  liveButton.addEventListener('click', () => {
    state.live = !state.live;
    ctx.persist();
    ctx.draw();
  });

  const searchButton = keyed(el('button', 'tool', svg('icon', ...icons.search)), 'search');
  searchButton.title = 'Search sources';
  searchButton.setAttribute('aria-label', 'Search sources');
  searchButton.setAttribute('aria-pressed', String(ui.searchOpen));
  searchButton.addEventListener('click', () => {
    ui.searchOpen = !ui.searchOpen;
    ctx.draw();
    if (ui.searchOpen) findKey(ctx.root, 'search-input')?.focus();
  });

  const groupButton = keyed(
    el('button', 'tool group-by', svg('icon', ...icons.lines), state.group === 'kind' ? 'Kind' : 'None'),
    'groupby',
  );
  groupButton.title = 'Group by';
  groupButton.setAttribute('aria-label', `Group by: ${state.group === 'kind' ? 'Kind' : 'None'}`);
  groupButton.setAttribute('aria-haspopup', 'menu');
  groupButton.setAttribute('aria-expanded', String(ui.menu));
  groupButton.addEventListener('click', toggleMenu('groupby'));

  const toolbar = el('div', 'toolbar', filterButton, liveButton, searchButton, groupButton);

  let input: HTMLInputElement | undefined;
  if (ui.searchOpen) {
    input = el('input', 'search-input') as HTMLInputElement;
    input.type = 'search';
    input.value = state.query;
    input.placeholder = 'Search sources';
    input.setAttribute('aria-label', 'Search sources');
    keyed(input, 'search-input');
    input.addEventListener('input', () => {
      state.query = input!.value;
      ctx.persist();
      const next = rows();
      current.replaceWith(next);
      current = next;
    });
    input.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault?.();
      state.query = '';
      ui.searchOpen = false;
      ctx.persist();
      ctx.draw();
      findKey(ctx.root, 'search')?.focus();
    });
  }

  const clearFilters = () => {
    state.live = false;
    state.hiddenKinds = [];
    state.query = '';
    ui.searchOpen = false;
    ctx.persist();
    ctx.draw();
  };

  const sourceRow = (source: OverviewSource) => {
    const open = keyed(
      el('button', 'row-main', source.running ? dot('live') : dot('idle'), text('grow label', source.label)),
      `source:${source.id}`,
    );
    open.title = source.running ? `${source.label} (running)` : source.label;
    open.append(text('count muted', shortCount(source.events)));
    open.addEventListener('click', () => host.post({ type: 'showSource', id: source.id }));
    const row = el('div', 'row source', open);
    if (source.canStop) {
      const stop = keyed(el('button', 'stop'), `stop:${source.id}`);
      stop.title = `Stop ${source.label}`;
      stop.setAttribute('aria-label', `Stop ${source.label}`);
      stop.append(svg('', ['rect', { x: '4', y: '4', width: '8', height: '8', fill: 'currentColor' }]));
      stop.addEventListener('click', () => host.post({ type: 'stopSource', id: source.id }));
      row.append(stop);
    }
    return row;
  };

  const rows = (): HTMLElement => {
    const shown = filterSources(list, state, byKind);
    if (list.length === 0) return el('div', 'empty', local ? 'No sources yet' : 'No connections yet');
    if (shown.length === 0)
      return el(
        'div',
        'empty',
        el('div', '', 'No sources match'),
        linkButton('clear-filters', 'Clear filters', clearFilters, 'link-button'),
      );
    if (!byKind || state.group === 'none') return el('div', 'rows flat', ...shown.map(sourceRow));
    const children: Child[] = [];
    for (const group of groupSources(shown)) {
      const open = !state.collapsedGroups.includes(group.name);
      const header = keyed(
        el(
          'button',
          'group',
          chevron(dom),
          text('grow', group.name),
          text('section-badge', String(group.items.length)),
        ),
        `group:${group.name}`,
      );
      header.setAttribute('aria-expanded', String(open));
      header.classList.toggle('collapsed', !open);
      header.addEventListener('click', () => {
        state.collapsedGroups = open
          ? [...state.collapsedGroups, group.name]
          : state.collapsedGroups.filter((name) => name !== group.name);
        ctx.persist();
        ctx.draw();
      });
      children.push(header);
      if (open) children.push(...group.items.map(sourceRow));
    }
    return el('div', 'rows', ...children);
  };
  let current = rows();

  const menu = (): HTMLElement => {
    const popup = keyed(el('div', 'menu'), 'menu');
    popup.setAttribute('role', 'menu');
    popup.setAttribute('aria-label', 'Filter and group sources');
    const item = (
      role: string,
      key: string,
      checked: boolean,
      name: string,
      count: number | undefined,
      run: () => void,
    ) => {
      const button = keyed(
        el(
          'button',
          'menu-item',
          svg(checked ? 'icon' : 'icon blank', ...icons.check),
          text('grow', name),
          count !== undefined && text('muted', String(count)),
        ),
        key,
      );
      button.setAttribute('role', role);
      button.setAttribute('aria-checked', String(checked));
      button.addEventListener('click', run);
      return button;
    };
    const radio = (key: string, checked: boolean, name: string, set: () => void) =>
      item('menuitemradio', key, checked, name, undefined, () => {
        set();
        ctx.persist();
        ui.menu = false;
        ctx.draw();
        findKey(ctx.root, ui.opener)?.focus();
      });
    const heading = (name: string) => el('div', 'menu-heading', name);
    popup.append(
      heading('Show'),
      radio('menu:show:all', !state.live, 'All sources', () => (state.live = false)),
      radio('menu:show:running', state.live, 'Running only', () => (state.live = true)),
    );
    if (local) {
      const counts = groupSources(view.local);
      if (counts.length > 0) {
        popup.append(el('div', 'menu-separator'), heading('Kind'));
        for (const group of counts)
          popup.append(
            item(
              'menuitemcheckbox',
              `menu:kind:${group.name}`,
              !state.hiddenKinds.includes(group.name),
              group.name,
              group.items.length,
              () => {
                state.hiddenKinds = state.hiddenKinds.includes(group.name)
                  ? state.hiddenKinds.filter((name) => name !== group.name)
                  : [...state.hiddenKinds, group.name];
                ctx.persist();
                ctx.draw();
              },
            ),
          );
      }
    }
    popup.append(
      el('div', 'menu-separator'),
      heading('Group by'),
      radio('menu:group:kind', state.group === 'kind', 'Kind', () => (state.group = 'kind')),
      radio('menu:group:none', state.group === 'none', 'None', () => (state.group = 'none')),
    );
    popup.addEventListener('keydown', (event: KeyboardEvent) => {
      const items = menuItems();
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
        close(true);
      } else if (event.key === 'Tab') close(false);
    });
    return popup;
  };

  return section(
    ctx,
    { id: 'sources', title: 'Sources', badge: String(view.local.length + view.connections.length) },
    add,
    tabs,
    toolbar,
    input,
    ui.menu && menu(),
    current,
  );
}
