import type { OverviewCommand, OverviewRequest, OverviewSource, OverviewView } from '../../protocol/overview';

// The Logline overview in the side bar: collapsible sections of what is captured, where it comes from, saved
// searches, and sharing. It is drawn again, whole, from each view the extension host sends, and the focused
// control and the scroll position are put back after.

export type SourceTab = 'local' | 'connections';

/** What the overview keeps between visits, through the webview's own state. */
export interface OverviewState {
  collapsed: string[];
  tab: SourceTab;
}

export interface OverviewHost {
  post(message: OverviewRequest): void;
  save(state: OverviewState): void;
}

const SVG = 'http://www.w3.org/2000/svg';

type Child = Node | string | false | undefined;

/** A short count: 999, 1.2k, 12k, 1.2M. */
export function shortCount(value: number): string {
  const unit = (divisor: number, suffix: string) => {
    const scaled = value / divisor;
    return `${scaled < 10 ? Math.round(scaled * 10) / 10 : Math.round(scaled)}${suffix}`;
  };
  if (value < 1000) return String(value);
  if (value < 1_000_000) return unit(1000, 'k');
  return unit(1_000_000, 'M');
}

/** A size in bytes: 512 B, 3 KB, 42 MB, 1.5 GB. */
export function shortBytes(value: number): string {
  const unit = (divisor: number, suffix: string) => {
    const scaled = value / divisor;
    return `${scaled < 10 ? Math.round(scaled * 10) / 10 : Math.round(scaled)} ${suffix}`;
  };
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 ** 2) return unit(1024, 'KB');
  if (value < 1024 ** 3) return unit(1024 ** 2, 'MB');
  return unit(1024 ** 3, 'GB');
}

export function createOverview(root: HTMLElement, host: OverviewHost, saved?: Partial<OverviewState>, doc = document) {
  const state: OverviewState = {
    collapsed: Array.isArray(saved?.collapsed) ? [...saved.collapsed] : [],
    tab: saved?.tab === 'connections' ? 'connections' : 'local',
  };
  let view: OverviewView | undefined;

  const persist = () => host.save({ collapsed: [...state.collapsed], tab: state.tab });

  const el = (tag: string, className?: string, ...children: Child[]): HTMLElement => {
    const node = doc.createElement(tag);
    if (tag === 'button') (node as HTMLButtonElement).type = 'button';
    if (className) node.className = className;
    for (const child of children) {
      if (child === false || child === undefined) continue;
      node.append(typeof child === 'string' ? doc.createTextNode(child) : child);
    }
    return node;
  };
  const text = (className: string, value: string) => {
    const node = el('span', className);
    node.textContent = value;
    return node;
  };
  const keyed = (node: HTMLElement, key: string) => {
    node.dataset.key = key;
    return node;
  };
  const svg = (className: string, ...shapes: [string, Record<string, string>][]) => {
    const node = doc.createElementNS(SVG, 'svg');
    node.setAttribute('class', className);
    node.setAttribute('viewBox', '0 0 16 16');
    node.setAttribute('width', '12');
    node.setAttribute('height', '12');
    node.setAttribute('aria-hidden', 'true');
    for (const [tag, attributes] of shapes) {
      const shape = doc.createElementNS(SVG, tag);
      for (const [name, value] of Object.entries(attributes)) shape.setAttribute(name, value);
      node.append(shape);
    }
    return node as unknown as HTMLElement;
  };
  const command = (name: OverviewCommand) => () => host.post({ type: 'command', command: name });

  const section = (id: string, title: string, badge: string | undefined, ...body: Child[]) => {
    const open = !state.collapsed.includes(id);
    const header = keyed(el('button', 'section-header'), `section:${id}`);
    header.setAttribute('aria-expanded', String(open));
    header.setAttribute('aria-controls', `section-${id}`);
    header.append(
      svg('chevron', ['path', { d: 'M6 4l4 4-4 4', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' }]),
      text('section-title', title),
    );
    if (badge) header.append(text('section-badge', badge));
    header.addEventListener('click', () => {
      state.collapsed = open ? [...state.collapsed, id] : state.collapsed.filter((item) => item !== id);
      persist();
      draw();
    });
    const content = el('div', 'section-body', ...body);
    content.id = `section-${id}`;
    content.hidden = !open;
    return el('section', open ? 'section' : 'section collapsed', header, content);
  };

  const dot = (kind: string) => el('span', `dot ${kind}`);

  const capture = (v: OverviewView) => {
    const percent = v.maxBytes > 0 ? Math.min(100, Math.round((v.bytes / v.maxBytes) * 100)) : 0;
    const fill = el('div', 'meter-fill');
    fill.style.width = `${percent}%`;
    const meter = el('div', percent >= 90 ? 'meter full' : 'meter', fill);
    meter.setAttribute('role', 'progressbar');
    meter.setAttribute('aria-label', 'Memory used by retained logs');
    meter.setAttribute('aria-valuemin', '0');
    meter.setAttribute('aria-valuemax', '100');
    meter.setAttribute('aria-valuenow', String(percent));
    const summary = el(
      'div',
      'summary',
      text('count', `${shortCount(v.logs)} ${v.logs === 1 ? 'log' : 'logs'}`),
      text('sep', '·'),
      text(v.errors > 0 ? 'count errors' : 'count', `${shortCount(v.errors)} ${v.errors === 1 ? 'error' : 'errors'}`),
    );
    const rows = v.status.map((item) => {
      const marker = dot(item.state === 'ok' ? 'ok' : item.state === 'off' ? 'off' : 'problem');
      const parts = [marker, text('area', item.area), text('muted grow', item.summary)];
      if (!item.action) {
        const row = el('div', 'row static', ...parts);
        row.title = item.summary;
        return row;
      }
      const row = keyed(el('button', 'row', ...parts), `status:${item.area}`);
      row.title = item.action;
      row.addEventListener('click', () => host.post({ type: 'runStatus', area: item.area }));
      return row;
    });
    return section(
      'capture',
      'Capture & usage',
      undefined,
      summary,
      meter,
      text('meter-label', `${shortBytes(v.bytes)} of ${shortBytes(v.maxBytes)}`),
      el('div', 'rows', ...rows),
    );
  };

  const sourceRow = (source: OverviewSource) => {
    const open = keyed(
      el('button', 'row-main', source.running ? dot('live') : dot('idle'), text('grow label', source.label)),
      `source:${source.id}`,
    );
    open.title = source.running ? `${source.label} (running)` : source.label;
    open.append(text('count', shortCount(source.events)));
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

  const sources = (v: OverviewView) => {
    const tabs = el('div', 'switch');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Kind of source');
    const list = state.tab === 'local' ? v.local : v.connections;
    for (const [tab, label, items] of [
      ['local', 'Local', v.local],
      ['connections', 'Connections', v.connections],
    ] as const) {
      const button = keyed(
        el('button', 'switch-tab', text('grow', label), text('count', String(items.length))),
        `tab:${tab}`,
      );
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(state.tab === tab));
      button.addEventListener('click', () => {
        state.tab = tab;
        persist();
        draw();
      });
      tabs.append(button);
    }
    const rows = list.map(sourceRow);
    const empty =
      list.length === 0 && el('div', 'empty', state.tab === 'local' ? 'No sources yet' : 'No connections yet');
    let add: Child = false;
    if (state.tab === 'connections') {
      const button = keyed(el('button', 'link-button'), 'add-connection');
      button.append(
        svg('plus', ['path', { d: 'M8 3v10M3 8h10', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' }]),
        text('', 'Add connection'),
      );
      button.addEventListener('click', command('addConnection'));
      add = button;
    }
    return section(
      'sources',
      'Sources',
      String(v.local.length + v.connections.length),
      tabs,
      el('div', 'rows', ...rows),
      empty,
      add,
    );
  };

  const searches = (v: OverviewView) => {
    const rows = v.searches.map((search) => {
      const watched = search.watch === true;
      const open = keyed(
        el('button', 'row-main', text('label', search.name), text('muted grow', search.query)),
        `search:${search.id}`,
      );
      open.title = `${search.name}: ${search.query}`;
      open.addEventListener('click', () => host.post({ type: 'applySearch', id: search.id }));
      const row = el('div', 'row source', open);
      const matched = search.matched ?? 0;
      if (watched && matched > 0) {
        const badge = el(
          'span',
          'section-badge match',
          text('match-count', shortCount(matched)),
          text('match-word', ' new'),
        );
        badge.title = `${matched} new ${matched === 1 ? 'log matches' : 'logs match'}`;
        row.append(badge);
      }
      const eye = keyed(el('button', watched ? 'watch on' : 'watch'), `watch:${search.id}`);
      eye.title = watched ? 'Stop watching' : 'Watch this search: count new logs that match';
      eye.setAttribute('aria-label', `${watched ? 'Stop watching' : 'Watch'} ${search.name}`);
      eye.setAttribute('aria-pressed', String(watched));
      eye.append(
        svg(
          '',
          [
            'path',
            {
              d: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z',
              fill: 'none',
              stroke: 'currentColor',
              'stroke-width': '1.3',
            },
          ],
          [
            'circle',
            {
              cx: '8',
              cy: '8',
              r: '2',
              fill: watched ? 'currentColor' : 'none',
              stroke: 'currentColor',
              'stroke-width': '1.3',
            },
          ],
        ),
      );
      eye.addEventListener('click', () => host.post({ type: 'watchSearch', id: search.id, watch: !watched }));
      row.append(eye);
      return row;
    });
    return section(
      'searches',
      'Saved searches',
      v.searches.length ? String(v.searches.length) : undefined,
      el('div', 'rows', ...rows),
      v.searches.length === 0 && el('div', 'empty', 'Save a search in the Logs panel to see it here.'),
    );
  };

  const agents = (v: OverviewView) => {
    const { active, sources: shared } = v.sharing;
    const status = el(
      'div',
      'summary',
      dot(active ? 'ok' : 'off'),
      text('grow', active ? `Sharing on · ${shared} ${shared === 1 ? 'source' : 'sources'}` : 'Not sharing'),
    );
    const rows = v.agents.map((name) => {
      const row = el('div', 'row static', dot('ok'), text('grow label', name));
      row.title = name;
      return row;
    });
    const button = keyed(el('button', 'button secondary', active ? 'Stop sharing' : 'Share with agent'), 'share');
    button.addEventListener('click', command(active ? 'stopSharing' : 'shareWithAgent'));
    return section('agents', 'Agents', undefined, status, el('div', 'rows', ...rows), button);
  };

  const firstRun = () => {
    const make = (label: string, name: OverviewCommand, primary: boolean) => {
      const button = keyed(el('button', primary ? 'button' : 'button secondary', label), `first:${name}`);
      button.addEventListener('click', command(name));
      return button;
    };
    return el(
      'div',
      'first-run',
      el('p', 'first-run-title', 'Nothing captured yet'),
      el('p', 'first-run-hint', 'Logline gathers logs from terminals, files, and debug sessions in one place.'),
      make('Capture my terminals', 'captureTerminals', true),
      make('Open a log file…', 'openFile', false),
      make('Set up for my agent', 'setUpAgent', false),
    );
  };

  function draw() {
    if (!view) return;
    const active = doc.activeElement as HTMLElement | null;
    const focusKey = active && root.contains(active) ? active.dataset?.key : undefined;
    const scroller = doc.scrollingElement as HTMLElement | null;
    const scrollTop = scroller?.scrollTop ?? 0;
    const empty = view.logs === 0 && view.local.length === 0 && view.connections.length === 0;
    root.replaceChildren(...(empty ? [firstRun()] : [capture(view), sources(view), searches(view), agents(view)]));
    if (focusKey) {
      const target = findKey(root, focusKey);
      target?.focus({ preventScroll: true });
    }
    if (scroller) scroller.scrollTop = scrollTop;
  }

  return {
    state,
    render(next: OverviewView) {
      view = next;
      draw();
    },
  };
}

function findKey(node: HTMLElement, key: string): HTMLElement | undefined {
  if (node.dataset?.key === key) return node;
  for (const child of Array.from(node.children) as HTMLElement[]) {
    const found = findKey(child, key);
    if (found) return found;
  }
  return undefined;
}
