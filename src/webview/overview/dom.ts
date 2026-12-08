import type { OverviewCommand, OverviewRequest } from '../../protocol/overview';

// What the parts of the overview share: its saved state, the small DOM helpers, and collapsible sections.

export type SourceTab = 'local' | 'connections';
export type SourceGroup = 'kind' | 'none';
export type SessionSort = 'recent' | 'tokens';

/** What the overview keeps between visits, through the webview's own state. */
export interface OverviewState {
  collapsed: string[];
  tab: SourceTab;
  /** How the Local tab is grouped. */
  group: SourceGroup;
  /** Only running sources. */
  live: boolean;
  /** Names of the kind groups the filter hides. */
  hiddenKinds: string[];
  /** The text the Sources search narrows by. */
  query: string;
  /** Names of the kind groups folded in the list. */
  collapsedGroups: string[];
  /** Names of the agents whose sessions the AI usage filter hides. */
  hiddenAgents: string[];
  /** Only sessions that were active in the last few minutes. */
  sessionsActive: boolean;
  /** How the sessions are ordered: newest first, or by tokens. */
  sessionsSort: SessionSort;
  /** The text the sessions search narrows by. */
  sessionsQuery: string;
  /** Which requests the Requests section lists. */
  requestsFilter: 'all' | 'failed' | 'slow';
}

export interface OverviewHost {
  post(message: OverviewRequest): void;
  save(state: OverviewState): void;
}

/** What is open now, which is not kept between visits. */
export interface OverviewUi {
  /** Which menu is open, if any: only one is. */
  menu: false | 'sources' | 'sessions';
  /** The key of the button that opened the menu, which gets focus back. */
  opener: string;
  searchOpen: boolean;
  sessionsSearchOpen: boolean;
  /** How many sessions the list shows now; it starts again when the filters change. */
  sessionsShown: number;
  /** The filters the count belongs to. */
  sessionsFilterKey: string;
  /** The Requests section lists every request of its filter, not only the first few. */
  requestsAll: boolean;
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/** Saved state, read defensively: what is unknown or of the wrong type falls back to its default. */
export function parseState(saved?: Partial<OverviewState>): OverviewState {
  return {
    collapsed: strings(saved?.collapsed),
    tab: saved?.tab === 'connections' ? 'connections' : 'local',
    group: saved?.group === 'none' ? 'none' : 'kind',
    live: saved?.live === true,
    hiddenKinds: strings(saved?.hiddenKinds),
    query: typeof saved?.query === 'string' ? saved.query : '',
    collapsedGroups: strings(saved?.collapsedGroups),
    hiddenAgents: strings(saved?.hiddenAgents),
    sessionsActive: saved?.sessionsActive === true,
    sessionsSort: saved?.sessionsSort === 'tokens' ? 'tokens' : 'recent',
    sessionsQuery: typeof saved?.sessionsQuery === 'string' ? saved.sessionsQuery : '',
    requestsFilter:
      saved?.requestsFilter === 'failed' || saved?.requestsFilter === 'slow' ? saved.requestsFilter : 'all',
  };
}

const SVG = 'http://www.w3.org/2000/svg';

export type Child = Node | string | false | undefined;
export type Shape = [string, Record<string, string>];

export function makeDom(doc: Document) {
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
  const svg = (className: string, ...shapes: Shape[]) => {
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
  const dot = (kind: string) => el('span', `dot ${kind}`);
  const label = (value: string) => el('div', 'sub', value);
  /** A button that looks like a link, in the muted colour of a header action. */
  const linkButton = (key: string, value: string, onClick: () => void, className = 'link-button') => {
    const button = keyed(el('button', className, value), key);
    button.addEventListener('click', onClick);
    return button;
  };
  /** A key and its value, on one line. */
  const kv = (name: string, value: string, valueClass = 'r') =>
    el('div', 'kv', text('grow', name), text(valueClass, value));
  /** A progress bar of a percent; it turns to the warning colour from `warnAt`. */
  const meter = (percent: number, ariaLabel: string, warnAt: number) => {
    const fill = el('div', 'meter-fill');
    fill.style.width = `${percent}%`;
    const bar = el('div', percent >= warnAt ? 'meter full' : 'meter', fill);
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-label', ariaLabel);
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-valuenow', String(percent));
    return bar;
  };
  return { doc, el, text, keyed, svg, dot, label, linkButton, kv, meter };
}
export type Dom = ReturnType<typeof makeDom>;

/** What each part of the overview draws with. */
export interface Ctx {
  root: HTMLElement;
  dom: Dom;
  state: OverviewState;
  ui: OverviewUi;
  host: OverviewHost;
  persist(): void;
  /** Draws the whole view again. */
  draw(): void;
  command(name: OverviewCommand): () => void;
  now(): number;
}

export const chevron = (dom: Dom) =>
  dom.svg('chevron', ['path', { d: 'M6 4l4 4-4 4', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' }]);

/**
 * A group header: a button with a chevron, the name, and a count badge, that folds what is under it. `id` is what the
 * state keeps in `collapsedGroups` and what the header's key is made of; `name` is what it shows. Returns whether the
 * group is open with the header.
 */
export function groupHeader(ctx: Ctx, id: string, name: string, badge?: string) {
  const { dom, state } = ctx;
  const open = !state.collapsedGroups.includes(id);
  const header = dom.keyed(
    dom.el(
      'button',
      'group',
      chevron(dom),
      dom.text('grow', name),
      badge !== undefined && dom.text('section-badge', badge),
    ),
    `group:${id}`,
  );
  header.setAttribute('aria-expanded', String(open));
  header.classList.toggle('collapsed', !open);
  header.addEventListener('click', () => {
    state.collapsedGroups = open ? [...state.collapsedGroups, id] : state.collapsedGroups.filter((item) => item !== id);
    ctx.persist();
    ctx.draw();
  });
  return { header, open };
}

export interface SectionOptions {
  id: string;
  title: string;
  badge?: string;
  /** A link-styled button at the right of the header. */
  action?: { key: string; label: string; run: () => void };
}

/** A section whose header folds it; what is folded is kept in the state. */
export function section(ctx: Ctx, options: SectionOptions, ...body: Child[]) {
  const { dom, state } = ctx;
  const { id, title, badge, action } = options;
  const open = !state.collapsed.includes(id);
  const header = dom.keyed(dom.el('button', 'section-header'), `section:${id}`);
  header.setAttribute('aria-expanded', String(open));
  header.setAttribute('aria-controls', `section-${id}`);
  header.append(chevron(dom), dom.text('section-title', title));
  if (badge) header.append(dom.text('section-badge', badge));
  header.addEventListener('click', () => {
    state.collapsed = open ? [...state.collapsed, id] : state.collapsed.filter((item) => item !== id);
    ctx.persist();
    ctx.draw();
  });
  const content = dom.el('div', 'section-body', ...body);
  content.id = `section-${id}`;
  content.hidden = !open;
  const top = action
    ? dom.el('div', 'section-top', header, dom.linkButton(action.key, action.label, action.run, 'header-link'))
    : header;
  return dom.el('section', open ? 'section' : 'section collapsed', top, content);
}

export function findKey(node: HTMLElement, key: string): HTMLElement | undefined {
  if (node.dataset?.key === key) return node;
  for (const child of Array.from(node.children) as HTMLElement[]) {
    const found = findKey(child, key);
    if (found) return found;
  }
  return undefined;
}

/** The elements under a node, itself included, that a test accepts, in document order. */
export function collect(node: HTMLElement, accept: (node: HTMLElement) => boolean): HTMLElement[] {
  const found = accept(node) ? [node] : [];
  for (const child of Array.from(node.children) as HTMLElement[]) found.push(...collect(child, accept));
  return found;
}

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
