import type { OverviewSource, OverviewView } from '../../protocol/overview';
import type { SourceKind } from '../../core/types';
import { chevron, section, shortCount, type Child, type Ctx } from './dom';
import { filterButton, icons, menu as popupMenu, search, tool, toggleMenu, type MenuEntry } from './menu';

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

export function sourcesSection(ctx: Ctx, view: OverviewView) {
  const { dom, state, ui, host } = ctx;
  const { el, text, keyed, svg, dot, linkButton } = dom;
  const local = state.tab === 'local';
  const list = local ? view.local : view.connections;
  const byKind = local;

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

  const toggle = (opener: string) => toggleMenu(ctx, 'sources', 'menu', opener);
  const running = list.filter((source) => source.running).length;
  const menuOpen = ui.menu === 'sources';

  const liveButton = tool(
    ctx,
    { key: 'live', className: 'live', title: 'Show only running sources', pressed: state.live },
    svg('icon', ...icons.live),
    `Live · ${running}`,
  );
  liveButton.addEventListener('click', () => {
    state.live = !state.live;
    ctx.persist();
    ctx.draw();
  });

  const filter = filterButton(ctx, 'filter', 'Filter sources', menuOpen);
  filter.addEventListener('click', toggle('filter'));

  const groupName = state.group === 'kind' ? 'Kind' : 'None';
  const groupButton = tool(
    ctx,
    { key: 'groupby', className: 'group-by', title: 'Group by', label: `Group by: ${groupName}`, expanded: menuOpen },
    svg('icon', ...icons.lines),
    groupName,
  );
  groupButton.addEventListener('click', toggle('groupby'));

  const { button: searchButton, input } = search(ctx, {
    key: 'search',
    label: 'Search sources',
    flag: 'searchOpen',
    value: state.query,
    onInput: (value) => {
      state.query = value;
      ctx.persist();
      const next = rows();
      current.replaceWith(next);
      current = next;
    },
    onClear: () => (state.query = ''),
  });

  const toolbar = el('div', 'toolbar', filter, liveButton, searchButton, groupButton);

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
    const radio = (key: string, checked: boolean, name: string, set: () => void): MenuEntry => ({
      type: 'radio',
      key,
      checked,
      name,
      run: set,
    });
    const entries: MenuEntry[] = [
      { type: 'heading', name: 'Show' },
      radio('menu:show:all', !state.live, 'All sources', () => (state.live = false)),
      radio('menu:show:running', state.live, 'Running only', () => (state.live = true)),
    ];
    const counts = local ? groupSources(view.local) : [];
    if (counts.length > 0) {
      entries.push({ type: 'separator' }, { type: 'heading', name: 'Kind' });
      for (const group of counts)
        entries.push({
          type: 'checkbox',
          key: `menu:kind:${group.name}`,
          checked: !state.hiddenKinds.includes(group.name),
          name: group.name,
          count: group.items.length,
          run: () => {
            state.hiddenKinds = state.hiddenKinds.includes(group.name)
              ? state.hiddenKinds.filter((name) => name !== group.name)
              : [...state.hiddenKinds, group.name];
          },
        });
    }
    entries.push(
      { type: 'separator' },
      { type: 'heading', name: 'Group by' },
      radio('menu:group:kind', state.group === 'kind', 'Kind', () => (state.group = 'kind')),
      radio('menu:group:none', state.group === 'none', 'None', () => (state.group = 'none')),
    );
    return popupMenu(ctx, 'menu', 'Filter and group sources', entries);
  };

  return section(
    ctx,
    { id: 'sources', title: 'Sources', badge: String(view.local.length + view.connections.length) },
    add,
    tabs,
    toolbar,
    input,
    menuOpen && menu(),
    current,
  );
}
