import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import assert from 'node:assert/strict';
import { setMaxListeners } from 'node:events';
import { afterEach, test } from 'node:test';
import { type Context, createContext, runInContext } from 'node:vm';
import type { buildEventDetails } from './inspection/details';
import type { createViewer } from './viewer';
import { isTabName, tabOf } from './views';
import { displayText } from '../core/display-text';

// A minimal DOM adapter checks the real webview's message/state transitions.
// It does not simulate layout; visual verification still needs a browser.
class Element {
  children: Element[] = [];
  listeners = new Map<string, (event?: any) => void>();
  handlers = new Map<string, Set<(event?: any) => void>>();
  dataset: Record<string, unknown> = {};
  style: Record<string, any> = {
    setProperty(name: string, value: string) {
      this[name] = value;
    },
    removeProperty(name: string) {
      delete this[name];
    },
  };
  attributes: Record<string, string> = {};
  className = '';
  textContent = '';
  title = '';
  value = '';
  open = false;
  checked = false;
  hidden = false;
  disabled = false;
  tabIndex = -1;
  scrollTop = 0;
  scrollHeight = 1000;
  clientHeight = 300;
  clientWidth = 1000;
  parent?: Element;
  height = 30;
  width = 140;
  focusCalls: unknown[] = [];
  blurCalls = 0;
  placeholder = '';
  scrollIntoViewCalls: unknown[] = [];
  onFocus?: (options?: { preventScroll?: boolean }) => void;
  get firstChild() {
    return this.children[0];
  }
  get classList() {
    const names = () => this.className.split(' ').filter(Boolean);
    return {
      contains: (name: string) => names().includes(name),
      add: (name: string) => {
        if (!names().includes(name)) this.className = [...names(), name].join(' ');
      },
      remove: (name: string) => {
        this.className = names()
          .filter((item) => item !== name)
          .join(' ');
      },
      toggle: (name: string, force?: boolean) => {
        const on = force ?? !names().includes(name);
        this.className = [...names().filter((item) => item !== name), ...(on ? [name] : [])].join(' ');
      },
    };
  }
  append(...children: Element[]) {
    for (const child of children) child.parent = this;
    this.children.push(...children);
  }
  prepend(...children: Element[]) {
    for (const child of children) child.parent = this;
    this.children.unshift(...children);
  }
  replaceChildren(...children: Element[]) {
    this.children = [];
    this.append(...children);
  }
  get parentNode() {
    return this.parent;
  }
  get nextSibling() {
    const siblings = this.parent?.children ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  replaceWith(...nodes: Element[]) {
    const parent = this.parent;
    if (!parent) return;
    const index = parent.children.indexOf(this);
    parent.children.splice(index, 1, ...nodes);
    for (const node of nodes) node.parent = parent;
    this.parent = undefined;
  }
  removeChild(child: Element) {
    this.children = this.children.filter((item) => item !== child);
    if (child.parent === this) child.parent = undefined;
    return child;
  }
  insertBefore(child: Element, reference: Element | null) {
    this.children = this.children.filter((item) => item !== child);
    const index = reference ? this.children.indexOf(reference) : -1;
    this.children.splice(index < 0 ? this.children.length : index, 0, child);
    child.parent = this;
    return child;
  }
  addEventListener(name: string, callback: (event?: any) => void, options?: AddEventListenerOptions) {
    if (!this.handlers.has(name)) this.handlers.set(name, new Set());
    this.handlers.get(name)!.add(callback);
    this.listeners.set(name, (event) => {
      // Copy: a handler may remove itself while the event is dispatched.
      for (const handler of Array.from(this.handlers.get(name) ?? [])) handler(event);
    });
    if (options?.signal) setMaxListeners(0, options.signal);
    options?.signal?.addEventListener('abort', () => this.removeEventListener(name, callback), { once: true });
  }
  removeEventListener(name: string, callback: (event?: any) => void) {
    this.handlers.get(name)?.delete(callback);
    if (!this.handlers.get(name)?.size) this.listeners.delete(name);
  }
  removeAttribute(name: string) {
    delete this.attributes[name];
  }
  getAttribute(name: string) {
    return this.attributes[name] ?? null;
  }
  get parentElement() {
    return this.parent;
  }
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
    if (name === 'class') this.className = value;
  }
  contains(element: Element): boolean {
    return element === this || this.children.some((child) => child.contains(element));
  }
  closest(selector: string): Element | undefined {
    if (selector === 'tr' || selector === 'tr.event-row')
      return this.classList.contains('event-row')
        ? this
        : selector === 'tr' && this.classList.contains('detail-row')
          ? this
          : this.parent?.closest(selector);
    if (selector === 'td[data-column]') return this.dataset.column ? this : this.parent?.closest(selector);
    return this;
  }
  querySelectorAll(selector: string): Element[] {
    return this.children.flatMap((child) => [
      ...(selector.startsWith('.') &&
      selector
        .slice(1)
        .split('.')
        .every((name) => child.classList.contains(name))
        ? [child]
        : []),
      ...(selector === 'td[data-column]' && child.dataset.column ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }
  querySelector(selector: string): Element | undefined {
    const row = selector.match(/^tr.event-row\[data-id="(\d+)"\] .message-button$/);
    if (row)
      return this.querySelectorAll('.event-row')
        .find((element) => String(element.dataset.id) === row[1])
        ?.querySelector('.message-button');
    return this.querySelectorAll(selector)[0];
  }
  getBoundingClientRect() {
    return { height: this.height, width: this.width, top: 0, left: 0, bottom: this.height, right: this.width };
  }
  remove() {}
  cloneNode(): Element {
    const copy = new Element();
    Object.assign(copy, {
      className: this.className,
      textContent: this.textContent,
      attributes: { ...this.attributes },
      dataset: { ...this.dataset },
    });
    copy.append(...this.children.map((child) => child.cloneNode()));
    return copy;
  }
  focus(options?: { preventScroll?: boolean }) {
    this.focusCalls.push(options);
    this.onFocus?.(options);
  }
  blur() {
    this.blurCalls++;
  }
  scrollIntoView(options?: unknown) {
    this.scrollIntoViewCalls.push(options);
  }
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
    this.listeners.get('close')?.();
  }
}

/** What a suggestion list's rows show. */
const suggested = (list: Element) => list.children.map((item) => item.children[0].textContent);

/** A click whose target answers only the one selector that `closest` is asked for. */
const clickOn = (selector: string, target: Element | undefined) => ({
  target: { closest: (wanted: string) => (wanted === selector ? target : undefined) },
});
const eventRow = (get: (id: string) => Element, id: number) =>
  get('logs')
    .querySelectorAll('.event-row')
    .find((row) => String(row.dataset.id) === String(id))!;
const rowButton = (get: (id: string) => Element, id: number) => eventRow(get, id).querySelector('.message-button')!;

/** The browser globals the panel reads, which each viewer's context provides. */
const panelGlobals = [
  'document',
  'window',
  'acquireVsCodeApi',
  'ResizeObserver',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
] as const;
const originalGlobals = new Map(
  ['Date', ...panelGlobals].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const),
);

/**
 * Points the panel's globals at a viewer's context until the test ends. Its `Date` is the context's,
 * so a test can change `Date.now` there, and a global the test replaces in the context, such as
 * `setTimeout`, is the one the panel calls.
 */
function useGlobals(runtime: Context) {
  const scope = runtime as Record<string, unknown>;
  for (const name of panelGlobals)
    Object.defineProperty(globalThis, name, {
      configurable: true,
      get: () => scope[name],
      set: (value) => {
        scope[name] = value;
      },
    });
  Object.defineProperty(globalThis, 'Date', {
    configurable: true,
    writable: true,
    value: runInContext('Date', runtime),
  });
}

function restoreGlobals() {
  for (const [name, descriptor] of originalGlobals)
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
}

const compiled = path.join(__dirname, '..');
/** The panel's modules and the core modules it imports, loaded afresh for each viewer so no state carries over. */
const isPanelModule = (file: string) =>
  file.startsWith(compiled) &&
  /[\\/](webview|core)[\\/]/.test(file.slice(compiled.length)) &&
  !file.endsWith('.test.js');

/**
 * Loads the panel's modules afresh, as `tsc` compiled them for the tests. Loading them, rather than
 * a bundle, lets coverage count them against src/webview; V8 reuses each module's compiled script,
 * so the counts of every viewer add up.
 */
function loadPanel() {
  for (const file of Object.keys(require.cache)) if (isPanelModule(file)) delete require.cache[file];
  return {
    createViewer: (require('./viewer') as { createViewer: typeof createViewer }).createViewer,
    buildEventDetails: (require('./inspection/details') as { buildEventDetails: typeof buildEventDetails })
      .buildEventDetails,
  };
}

const disposables: { dispose(): void }[] = [];
afterEach(() => {
  for (const item of disposables.splice(0)) item.dispose();
  restoreGlobals();
});
/**
 * @param options.hidden Elements hidden before the viewer starts, as the page's markup hides them.
 * @param options.snapshot Extra fields of the first snapshot.
 */
function viewer(
  saved: Record<string, unknown> = {},
  options: { hidden?: string[]; snapshot?: Record<string, unknown>; firstRun?: boolean } = {},
) {
  const frames: (() => void)[] = [];
  const elements = new Map<string, Element>();
  const makeElement = () => {
    const element = new Element();
    element.onFocus = () => {
      document.activeElement = element;
    };
    return element;
  };
  const get = (id: string) => {
    if (!elements.has(id)) elements.set(id, Object.assign(makeElement(), { id }));
    return elements.get(id)!;
  };
  const messages: Record<string, any>[] = [];
  const savedStates: Record<string, any>[] = [];
  const timers = new Map<number, () => void>();
  let nextTimer = 0;
  const window = Object.assign(new Element(), { innerWidth: 1000, innerHeight: 600 });
  const body = new Element();
  if (options.firstRun) body.dataset.firstRun = 'true';
  const document = Object.assign(new Element(), {
    body,
    activeElement: undefined as Element | undefined,
    getElementById: get,
    querySelector: () => get('viewport'),
    createElement: makeElement,
    createElementNS: makeElement,
    createTextNode: makeElement,
    createDocumentFragment: makeElement,
  });
  get('cellFilterMenu').append(
    get('cellFilterLabel'),
    get('cellFilterInclude'),
    get('cellFilterExclude'),
    get('cellFilterReason'),
  );
  const runtime = createContext({
    document,
    window,
    Intl,
    console,
    AbortController,
    cancelAnimationFrame() {},
    clearInterval() {},
    module: { exports: {} },
    acquireVsCodeApi: () => ({
      getState: () => ({ query: 'timeout', levels: ['error'], server: 'api', ...saved }),
      setState: (state: Record<string, any>) => savedStates.push(state),
      postMessage: (message: Record<string, any>) => messages.push(message),
    }),
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (callback: () => void) => frames.push(callback),
    setInterval() {},
    setTimeout(callback: () => void) {
      timers.set(++nextTimer, callback);
      return nextTimer;
    },
    clearTimeout(id: number) {
      timers.delete(id);
    },
  });
  for (const id of options.hidden ?? []) get(id).hidden = true;
  useGlobals(runtime);
  const exports = loadPanel();
  const app = exports.createViewer(runtime.acquireVsCodeApi());
  disposables.push(app);
  const renderDetails = (...args: Parameters<typeof buildEventDetails>) =>
    exports.buildEventDetails(...args) as unknown as Element;
  const receive = (data: Record<string, unknown>) => window.listeners.get('message')!({ data });
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 100,
    status: 'Running',
    command: 'node server',
    running: true,
    total: 100,
    retained: 100,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    truncated: 0,
    events: [{ id: 42, message: 'timeout', level: 'error', timestamp: '12:00', stream: 'stderr' }],
    columns: [],
    page: 0,
    pages: 2,
    matched: 100,
    ...options.snapshot,
  });
  const flushFrames = () => {
    let count = 0;
    while (frames.length && count++ < 10) frames.shift()!();
    assert.ok(count < 10, 'rendering settles without a scroll loop');
  };
  return { get, messages, savedStates, timers, app, runtime, dom: document, renderDetails, receive, flushFrames };
}

test('context preserves search, levels, server, paging, selected event and scroll position', () => {
  const { get, app, receive, messages } = viewer();
  get('older').listeners.get('click')!();
  app.table.select(42);
  get('viewport').scrollTop = 450;
  const state = () =>
    JSON.stringify({
      page: app.state.page,
      before: app.state.before,
      following: app.state.following,
      selected: app.state.selected,
      selectedServer: app.state.selectedServer,
      levels: [...app.state.checkedLevels],
      query: get('search').value,
    });
  const original = state();
  app.inspection.showContext(42);
  assert.equal(get('contextDialog').open, true);
  assert.equal(messages.at(-1)?.type, 'context');
  receive({
    type: 'context',
    id: 42,
    server: 'API',
    missing: false,
    events: [
      { id: 41, message: 'Preparing', level: 'debug', timestamp: '12:00', stream: 'stdout' },
      { id: 42, message: 'timeout', level: 'error', timestamp: '12:00', stream: 'stderr' },
    ],
  });
  assert.equal(get('contextLogs').children.length, 2);
  assert.equal(messages.at(-1)?.target, 'context');
  app.inspection.selectContextEvent(41);
  receive({ type: 'details', target: 'context', id: 42, text: 'stale', exceptions: [] });
  assert.equal(get('contextDetails').textContent, 'Loading…');
  get('viewport').scrollTop = 10;
  get('contextClose').listeners.get('click')!();
  assert.equal(get('contextDialog').open, false);
  assert.equal(get('viewport').scrollTop, 450);
  assert.equal(state(), original);
  receive({ type: 'context', id: 42, missing: false, events: [{ id: 99 }] });
  assert.equal(get('contextLogs').children.length, 0, 'late responses cannot reopen a closed context');
});

test('context handles evicted anchors and source links send only frame coordinates', () => {
  const { get, app, renderDetails, receive, messages } = viewer();
  (() => {
    app.table.select(42);
    app.inspection.showContext(42);
  })();
  receive({ type: 'context', id: 42, missing: true, events: [] });
  assert.match(get('contextStatus').textContent, /discarded/);
  assert.equal(get('contextLogs').children.length, 0);
  const details = renderDetails(42, 'raw', [
    {
      title: '<script>unsafe</script>',
      lines: [{ text: '    at run (src/main.ts:42:9)', source: { file: 'src/main.ts', line: 42, column: 9 } }],
    },
  ]) as Element;
  assert.equal(details.querySelector('.exception-block')?.children[0].textContent, '<script>unsafe</script>');
  const source = details.querySelector('.source-link')!;
  get('contextDetails').listeners.get('click')!({
    target: { closest: (selector: string) => (selector === '.source-link' ? source : undefined) },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'openSource', id: 42, block: 0, line: 0 });
});

test('plain logs initialize interactive headers and sorting toggles the displayed source field', () => {
  const { get, app, messages } = viewer();
  assert.equal(get('head-row').children.length, 4);
  const sourceHeader = () => get('head-row').children.find((header) => header.dataset.column === 'base:source')!;
  sourceHeader().querySelector('.column-sort')!.listeners.get('click')!();
  assert.equal(messages.at(-1)?.sort, 'stream');
  assert.equal(messages.at(-1)?.sortDirection, 'desc');
  assert.equal(sourceHeader().attributes['aria-sort'], 'descending');
  assert.equal(get('viewport').scrollTop, 0);
  app.bridge.pending = false;
  sourceHeader().querySelector('.column-sort')!.listeners.get('click')!();
  assert.equal(messages.at(-1)?.sortDirection, 'asc');
  assert.equal(sourceHeader().attributes['aria-sort'], 'ascending');
  app.table.renderRows(app.table.events);
  assert.equal(get('viewport').scrollTop, 0, 'live updates must not scroll a sorted result to the bottom');
  assert.equal(get('older').attributes['aria-label'], 'Next page', 'a sorted result pages forward, not back in time');
});

test('plain startup output does not lock out columns from later structured logs', () => {
  const { app, receive } = viewer();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 101,
    status: 'Running',
    running: true,
    total: 101,
    retained: 101,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    truncated: 0,
    events: [{ id: 101, level: 'info', message: 'request', fields: { service: 'api' } }],
    columns: ['service'],
    columnFields: ['service'],
    page: 0,
    pages: 1,
    matched: 1,
  });
  assert.deepEqual([...app.table.currentColumns], ['service']);
});

test('resize updates the actual table column and preserves its width after column reorder', () => {
  const { get, app, dom, messages } = viewer();
  const timeHeader = get('head-row').children[0];
  const messageCount = messages.length;
  timeHeader.querySelector('.resize-handle')!.listeners.get('pointerdown')!({ clientX: 100, button: 0 });
  dom.listeners.get('pointermove')!({ clientX: 180 });
  assert.equal(get('eventColumns').children[0].style.width, '220px');
  assert.equal(get('eventsTable').style.width, '1000px');
  dom.listeners.get('pointerup')!();
  assert.equal(dom.listeners.has('pointermove'), false);
  assert.equal(messages.length, messageCount, 'resizing must not issue a sort request');
  const messageHeader = get('head-row').children.find((header) => header.dataset.column === 'base:message')!;
  messageHeader.querySelector('.resize-handle')!.listeners.get('pointerdown')!({ clientX: 100, button: 0 });
  dom.listeners.get('pointermove')!({ clientX: 140 });
  dom.listeners.get('pointerup')!();
  assert.equal(
    get('eventsTable').style.width,
    '1000px',
    'a narrowed message column must not leave empty right-edge space',
  );
  (() => {
    app.state.columnOrder = ['base:message', 'base:level', 'base:source', 'base:time'];
    app.table.updateColumns([], true);
  })();
  assert.equal(get('head-row').children[3].dataset.column, 'base:time');
  assert.equal(get('eventColumns').children[3].style.width, '220px');
  assert.equal(get('head-row').children[0].querySelector('.column-grip')!.listeners.has('dragstart'), true);
});

test('saved searches restore visible filter controls and expose useful empty states', () => {
  const { get, receive, app } = viewer();
  receive({ type: 'searches', searches: { saved: [] } });
  assert.match(get('savedSearchList').children[0].textContent, /Save a search/);
  receive({
    type: 'searches',
    searches: { saved: [{ id: 's1', name: 'Warnings', query: 'slow', levels: ['warn'], serverId: 'worker' }] },
  });
  get('savedSearchList').children[0].querySelector('.search-item')!.listeners.get('click')!();
  assert.equal(get('search').value, 'slow');
  assert.equal(app.state.selectedServer, 'worker');
  assert.equal(get('levelButton').textContent, 'Warn only');
  assert.equal(get('searchToolsPanel').hidden, true);
});

test('an invalid saved search leaves the current filters untouched', () => {
  const { app, get, receive } = viewer();
  const before = { query: app.search.query(), server: app.state.selectedServer, levels: [...app.state.checkedLevels] };
  receive({
    type: 'searches',
    searches: { saved: [{ id: 's1', name: 'Bad', query: 'message:/error/v', levels: ['warn'], serverId: 'worker' }] },
  });
  get('savedSearchList').children[0].querySelector('.search-item')!.listeners.get('click')!();
  assert.equal(app.search.query(), before.query);
  assert.equal(app.state.selectedServer, before.server);
  assert.deepEqual([...app.state.checkedLevels], before.levels);
});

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

test('More actions supports keyboard navigation and restores focus on dismissal', () => {
  const { get, dom } = viewer();
  get('actionsMenu').hidden = true;
  get('actionsMenu').className = 'actions-menu';
  get('moreActions').listeners.get('click')!({ stopPropagation() {} });
  assert.equal(get('actionsMenu').hidden, false);
  assert.equal(get('actionsMenu').style.position, 'fixed');
  assert.equal(dom.activeElement, get('copyResults'));
  const key = (value: string) => get('actionsMenu').listeners.get('keydown')!({ key: value, preventDefault() {} });
  key('ArrowUp');
  assert.equal(dom.activeElement, get('clear'));
  key('ArrowDown');
  assert.equal(dom.activeElement, get('copyResults'));
  key('End');
  assert.equal(dom.activeElement, get('clear'));
  key('Home');
  assert.equal(dom.activeElement, get('copyResults'));
  key('ArrowDown');
  assert.equal(dom.activeElement, get('export'));
  key('Tab');
  assert.equal(get('actionsMenu').hidden, true);
  assert.equal(dom.activeElement, get('moreActions'));
  get('moreActions').listeners.get('keydown')!({ key: 'ArrowUp', preventDefault() {} });
  assert.equal(dom.activeElement, get('clear'));
  dom.listeners.get('keydown')!({ key: 'Escape' });
  assert.equal(get('actionsMenu').hidden, true);
  assert.equal(dom.activeElement, get('moreActions'));
});

test('More actions preserves commands and closes after selection or an outside click', () => {
  const { get, dom, messages } = viewer();
  for (const [id, type] of [
    ['export', 'export'],
    ['manage', 'manageServers'],
    ['config', 'config'],
    ['help', 'showGuide'],
    ['suggestFeature', 'suggestFeature'],
    ['about', 'showAbout'],
    ['clear', 'clear'],
  ]) {
    get('actionsMenu').hidden = true;
    const before = messages.length;
    get('moreActions').listeners.get('click')!({ stopPropagation() {} });
    get(id).listeners.get('click')!();
    assert.equal(messages.find((message, index) => index >= before && message.type === type)?.type, type);
    assert.equal(get('actionsMenu').hidden, true);
    assert.equal(get('moreActions').attributes['aria-expanded'], 'false');
    assert.equal(dom.activeElement, get('moreActions'));
  }
  get('moreActions').listeners.get('click')!({ stopPropagation() {} });
  dom.listeners.get('click')!({ target: get('search') });
  assert.equal(get('actionsMenu').hidden, true);
});

test('saved searches refresh Copy results visibility', () => {
  const { get, receive } = viewer();
  assert.equal(get('copyResults').hidden, false, 'the initial timeout filter exposes Copy results');

  receive({ type: 'searches', searches: { saved: [{ id: 'all', name: 'Everything', query: '' }] } });
  get('savedSearchList').children[0].querySelector('.search-item')!.listeners.get('click')!();
  assert.equal(get('copyResults').hidden, true);

  receive({
    type: 'searches',
    searches: { saved: [{ id: 'errors', name: 'Errors', query: 'failure', levels: ['error'] }] },
  });
  get('savedSearchList').children[0].querySelector('.search-item')!.listeners.get('click')!();
  assert.equal(get('copyResults').hidden, false);
});

test('save current opens a dialog (not window.prompt, which webviews block) and posts the entered name', () => {
  const { get, messages } = viewer();
  get('search').value = 'timeout';
  get('saveSearch').listeners.get('click')!();
  assert.equal(get('saveSearchDialog').open, true);
  assert.equal(get('saveSearchName').value, 'timeout');
  get('saveSearchName').value = 'Timeouts';
  get('saveSearchForm').listeners.get('submit')!({ preventDefault() {} });
  assert.equal(get('saveSearchDialog').open, false);
  const saved = messages.find((message) => message.type === 'saveSearch');
  assert.equal(saved?.name, 'Timeouts');
  assert.equal(saved?.query, 'timeout');
});

test('analysis renders patterns, error groups and anomalies with trends', () => {
  const { get, receive } = viewer();
  receive({
    type: 'analysis',
    analysis: {
      rate: [
        { bucket: 0, count: 1, anomalous: false },
        { bucket: 1, count: 40, anomalous: true },
      ],
      errors: [{ bucket: 0, count: 0, anomalous: false }],
      latency: [{ bucket: 0, average: 10, p95: 12, count: 1, anomalous: false }],
      statusCodes: [],
      patterns: [
        {
          key: 'user <n> logged in',
          message: 'user 1 logged in',
          pattern: 'user * logged in',
          level: 'info',
          count: 3,
          sampleIds: [1],
          trend: [1, 2],
          isNew: true,
          query: 'message:"user" message:"logged in"',
        },
      ],
      errorGroups: [
        {
          key: 'paymenterror@/work/billing.ts:55',
          message: 'Failed to charge card',
          count: 2,
          sampleIds: [1],
          location: '/work/billing.ts:55',
          trend: [0, 2],
        },
      ],
      range: {},
      summary: { events: 41, errors: 2, sources: 1, outside: 0, latency: { p50: 10, p95: 12, p99: 12, count: 1 } },
    },
  });
  const content = get('analysisContent');
  assert.deepEqual(
    content.querySelectorAll('.tile-value').map((tile) => tile.textContent),
    ['41', '2', '12 ms', '1'],
  );
  const texts = content.querySelectorAll('.group-text').map((text) => text.textContent);
  assert.deepEqual(texts, ['Failed to charge card', 'user * logged in']);
  assert.match(content.querySelectorAll('.group-detail')[0].textContent, /\/work\/billing\.ts:55/);
  assert.equal(content.querySelectorAll('.new-pattern').length, 1);
  assert.equal(content.querySelectorAll('.sparkline-bar').length, 4);
  assert.equal(content.querySelectorAll('.anomalous').length, 1);
  assert.equal(content.querySelectorAll('.anomaly-marker').length, 1);
});

test('volume is stacked by level, and a window dragged across it is offered to Logs', () => {
  const { get, receive, app } = viewer();
  const from = Date.parse('2026-10-04T12:00:00Z');
  get('analyze').listeners.get('click')!();
  receive({
    type: 'analysis',
    analysis: {
      rate: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: 10, anomalous: false })),
      errors: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: bucket === 2 ? 4 : 0, anomalous: false })),
      warnings: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: 3 })),
      latency: [],
      statusCodes: [],
      patterns: [],
      errorGroups: [],
      range: { from, to: from + 4 * 60000 },
      summary: { events: 40, errors: 4, sources: 1, outside: 0 },
    },
  });
  const content = get('analysisContent');
  assert.equal(content.querySelectorAll('.volume-bar-warn').length, 4);
  assert.equal(content.querySelectorAll('.volume-bar-error').length, 1);
  const svg = content.querySelectorAll('.volume-chart')[0];
  // The test DOM's chart is 140 wide: four buckets of 35.
  svg.listeners.get('pointerdown')!({ button: 0, clientX: 40 });
  svg.listeners.get('pointermove')!({ clientX: 110 });
  svg.listeners.get('pointerup')!({ clientX: 110 });
  const bar = content.querySelectorAll('.volume-selection-bar')[0];
  assert.equal(bar.hidden, false);
  assert.match(bar.children[0].textContent, /selected · 30 logs, 4 errors$/);
  const showLogs = bar.children[1];
  assert.equal(
    showLogs.dataset.term,
    `timestamp:[${new Date(from + 60000).toISOString()} TO ${new Date(from + 4 * 60000).toISOString()}]`,
  );
  content.listeners.get('click')!({ target: showLogs });
  assert.match(app.search.query(), /timestamp:\[2026-10-04T12:01:00\.000Z TO 2026-10-04T12:04:00\.000Z\]/);
});

test('analysis rows, values and bars narrow the search to their logs', () => {
  const { get, receive, app } = viewer();
  const from = Date.parse('2026-10-04T12:00:00Z');
  const analyze = () => {
    get('analyze').listeners.get('click')!();
    receive({
      type: 'analysis',
      analysis: {
        rate: [
          { bucket: 0, count: 5, anomalous: false },
          { bucket: 1, count: 0, anomalous: false },
        ],
        errors: [],
        latency: [],
        statusCodes: [
          { code: '200', count: 8 },
          { code: '500', count: 2 },
        ],
        patterns: [
          {
            key: 'k',
            message: 'cache miss 1',
            pattern: 'cache miss *',
            level: 'info',
            count: 2,
            sampleIds: [],
            trend: [],
            query: 'message:"cache miss"',
          },
        ],
        errorGroups: [],
        topValues: [
          { field: 'serverId', label: 'Source', total: 10, values: [{ value: 'worker', label: 'Worker', count: 4 }] },
        ],
        range: { from, to: from + 60000 },
      },
    });
  };
  const click = (target: Element) => get('analysisContent').listeners.get('click')!({ target });
  analyze();
  const rows = get('analysisContent').querySelectorAll('.bar-row');
  assert.deepEqual(
    rows.map((row) => row.querySelector('.bar-label')!.textContent),
    ['200', '500', 'Worker'],
  );
  click(rows[1]);
  assert.equal(get('search').value, 'timeout status:500', 'added to the current search');
  assert.equal(app.views.active(), 'logs', 'the filtered logs come into view');
  assert.equal(get('analysisView').hidden, true);
  analyze();
  click(get('analysisContent').querySelectorAll('.volume-bar')[0]);
  assert.equal(
    get('search').value,
    'timeout status:500 timestamp:[2026-10-04T12:00:00.000Z TO 2026-10-04T12:00:30.000Z]',
  );
  assert.equal(
    get('analysisContent').querySelectorAll('.volume-bar')[1].dataset.term,
    undefined,
    'an empty bar has nothing to show',
  );
  analyze();
  click(get('analysisContent').querySelectorAll('.group-row')[0]);
  assert.match(get('search').value, / message:"cache miss"$/);
  analyze();
  click(get('analysisContent').querySelectorAll('.bar-row')[2]);
  assert.equal(app.state.selectedServer, 'worker', 'a source is selected exactly, not searched by substring');
});

test('autocomplete suggestions list known field names alongside matching values', () => {
  const { get, receive } = viewer();
  // Suggestions are shown only while the box has focus.
  get('search').focus();
  receive({
    type: 'autocomplete',
    input: 'timeout',
    serverId: 'api',
    fields: ['service', 'status'],
    values: [{ value: 'api', count: 4 }],
  });
  assert.deepEqual(suggested(get('fieldSuggestions')), ['service:', 'status:']);
  assert.equal(get('fieldSuggestions').hidden, false);
  assert.equal(get('search').attributes['aria-expanded'], 'true');
});

test('Clear removes stale autocomplete suggestions', () => {
  const { get, receive } = viewer();
  receive({
    type: 'autocomplete',
    input: 'timeout',
    serverId: 'api',
    fields: ['service'],
    values: [{ value: 'api', count: 4 }],
  });

  get('clear').listeners.get('click')!();

  assert.equal(get('fieldSuggestions').children.length, 0);
});

test('clearing Search logs removes column suggestions and ignores an in-flight autocomplete response', () => {
  const { get, receive } = viewer();
  // Suggestions are shown only while the box has focus.
  get('search').focus();
  receive({
    type: 'autocomplete',
    input: 'timeout',
    serverId: 'api',
    fields: ['service'],
    values: [{ value: 'api', count: 4 }],
  });
  assert.equal(get('fieldSuggestions').children.length, 1);

  get('search').value = '';
  get('search').listeners.get('input')!();
  receive({
    type: 'autocomplete',
    input: 'timeout',
    serverId: 'api',
    fields: ['service'],
    values: [{ value: 'api', count: 4 }],
  });

  assert.equal(get('fieldSuggestions').children.length, 0);
});

test('the arrow keys and Enter pick a search suggestion, and Escape closes the list', () => {
  const { get, app, receive, messages, timers } = viewer();
  get('searchClear').listeners.get('click')!({ stopPropagation() {} });
  const search = get('search');
  const list = get('fieldSuggestions');
  const key = (name: string) => {
    let prevented = false;
    search.listeners.get('keydown')!({ key: name, preventDefault: () => (prevented = true) });
    return prevented;
  };
  search.value = 'app';
  receive({ type: 'autocomplete', input: 'app', serverId: 'api', fields: ['appname', 'status'], values: [] });
  assert.equal(key('ArrowDown'), true);
  assert.equal(search.attributes['aria-activedescendant'], 'search-0');
  key('ArrowDown');
  key('ArrowDown');
  assert.equal(search.attributes['aria-activedescendant'], 'search-0', 'Down from the last wraps');
  // Picking a field name leaves it to be finished, and asks for its values.
  timers.clear();
  key('Enter');
  assert.equal(search.value, 'appname:');
  assert.equal(app.search.query(), '');
  assert.equal(list.hidden, true);
  [...timers.values()].at(-1)!();
  assert.deepEqual({ ...messages.at(-1) }, { type: 'autocomplete', input: 'appname:', serverId: 'api' });
  // Picking a whole term, here with a click, applies it.
  receive({
    type: 'autocomplete',
    input: 'appname:',
    serverId: 'api',
    fields: ['appname'],
    values: [{ value: 'prod', count: 2 }],
  });
  assert.deepEqual(suggested(list), ['appname:"prod"']);
  let kept = false;
  list.listeners.get('mousedown')!({ preventDefault: () => (kept = true) });
  assert.equal(kept, true, 'pressing a suggestion keeps focus in the box');
  list.listeners.get('click')!({ target: list.children[0] });
  assert.equal(app.search.query(), 'appname:"prod"');
  assert.equal(search.value, '');
  // Enter with nothing highlighted applies what is typed; Escape closes the list and keeps it.
  search.value = 'status:';
  receive({
    type: 'autocomplete',
    input: 'status:',
    serverId: 'api',
    fields: ['status'],
    values: [{ value: 'ok', count: 1 }],
  });
  assert.equal(key('Escape'), true);
  assert.equal(list.hidden, true);
  assert.equal(search.value, 'status:');
  assert.equal(key('ArrowDown'), false, 'a closed list leaves the arrow keys to the box');
  search.value = 'level:error';
  receive({ type: 'autocomplete', input: 'level:error', serverId: 'api', fields: ['level'], values: [] });
  key('Enter');
  assert.equal(app.search.query(), 'appname:"prod" level:error');
  assert.equal(list.hidden, true);
});

test('search drafts become removable include and exclude chips when applied', () => {
  const { get, app, messages } = viewer();
  get('searchClear').listeners.get('click')!({ stopPropagation() {} });
  const snapshots = () => messages.filter((message) => message.type === 'snapshot');
  const before = snapshots().length;
  get('search').value = 'service:api';
  get('search').listeners.get('input')!();
  assert.equal(snapshots().length, before, 'typing keeps the current filter until Enter');
  get('search').value = 'service:api';
  get('search').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  assert.equal(app.search.query(), 'service:api');
  assert.equal(get('searchChips').children.length, 1);
  const chip = get('searchChips').children[0];
  assert.equal(chip.className, 'filter-chip');
  chip.children[1].listeners.get('click')!({ stopPropagation() {} });
  assert.equal(app.search.query(), '');
  assert.equal(get('searchChips').children.length, 0);
  get('search').value = 'first';
  get('search').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  get('search').value = 'OR second';
  get('search').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  assert.equal(app.search.query(), 'first OR second');
  get('searchClear').listeners.get('click')!({ stopPropagation() {} });
  get('search').value = '-status:500';
  get('search').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  assert.equal(app.search.query(), '-status:500');
  assert.match(get('searchChips').children[0].className, /exclude/);
});

test('clicking a chip edits its value inline', () => {
  const { get, app } = viewer();
  get('searchClear').listeners.get('click')!({ stopPropagation() {} });
  get('search').value = 'service:api';
  get('search').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  get('searchChips').children[0].children[0].listeners.get('click')!({ stopPropagation() {} });
  const editor = get('searchChips').children[0].children[0];
  assert.equal(editor.className, 'filter-chip-input');
  assert.equal(editor.value, 'service:api');
  editor.value = 'service:web';
  editor.listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  assert.equal(app.search.query(), 'service:web');
});

test('Copy filtered results is offered for an active filter and requests the filtered rows', () => {
  const { get, messages } = viewer();
  assert.equal(get('copyResults').hidden, false);
  get('copyResults').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: 'copyFiltered',
    query: 'timeout',
    levels: ['error'],
    serverId: 'api',
  });
});

test('right-clicking a table value offers an additional field-value filter', () => {
  const { get, messages } = viewer();
  const row = get('logs')
    .querySelectorAll('.event-row')
    .find((row) => String(row.dataset.id) === '42')!;
  const levelCell = row.children.find((cell) => cell.dataset.column === 'base:level')!;
  let prevented = false;
  get('logs').listeners.get('contextmenu')!({
    target: levelCell,
    clientX: 20,
    clientY: 20,
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(get('cellFilterMenu').hidden, false);
  assert.equal(get('cellFilterLabel').textContent, 'level: "error"');
  get('cellFilterInclude').listeners.get('click')!();
  assert.equal(get('search').value, 'timeout level:"error"');
  assert.equal(messages.at(-1)?.type, 'snapshot');
  assert.equal(messages.at(-1)?.query, 'timeout level:"error"');
});

test('Exclude saves the narrowed query and preserves scope while the event stays selected', () => {
  const { get, app, messages, savedStates, timers, receive } = viewer();
  get('search').value = 'service:api OR service:worker';
  get('search').listeners.get('input')!();
  assert.equal(timers.size, 2);
  app.table.select(42);
  app.state.page = 1;
  const row = get('logs').querySelectorAll('.event-row')[0];
  const cell = row.children.find((cell) => cell.dataset.column === 'base:level')!;
  get('logs').listeners.get('contextmenu')!({ target: cell, clientX: 20, clientY: 20, preventDefault() {} });
  get('cellFilterExclude').listeners.get('click')!();
  const expected = 'service:api -level:"error" OR service:worker -level:"error"';
  assert.equal(get('search').value, expected);
  assert.equal(savedStates.at(-1)?.query, expected);
  assert.equal(messages.at(-1)?.query, expected);
  assert.equal(messages.at(-1)?.serverId, 'api');
  assert.deepEqual(Array.from(messages.at(-1)?.levels ?? []), ['error']);
  assert.equal(app.state.page, 0);
  assert.equal(app.state.selected, 42, 'filtering does not close the event');
  assert.equal(get('cellFilterMenu').hidden, true);
  assert.equal(timers.size, 0);
  assert.equal(get('fieldSuggestions').children.length, 0);
  receive({
    type: 'autocomplete',
    input: 'service:api OR service:worker',
    serverId: 'api',
    fields: ['service'],
    values: [],
  });
  assert.equal(get('fieldSuggestions').children.length, 0);
});

test('cell menu explains disabled actions and revalidates against the current search', () => {
  const { get, app, messages } = viewer();
  app.table.updateColumns(['bad-key', 'empty']);
  app.table.renderRows([{ id: 43, level: 'info', fields: { 'bad-key': 'x', empty: '' } }]);
  const open = (column: string) => {
    const cell = get('logs')
      .querySelectorAll('.event-row')[0]
      .children.find((cell) => cell.dataset.column === column)!;
    get('logs').listeners.get('contextmenu')!({ target: cell, clientX: 20, clientY: 20, preventDefault() {} });
  };
  for (const column of ['field:bad-key', 'field:empty', 'base:message']) {
    open(column);
    assert.equal(get('cellFilterInclude').disabled, true);
    assert.equal(get('cellFilterExclude').disabled, true);
    assert.match(get('cellFilterReason').textContent, column === 'field:bad-key' ? /field name/ : /no value/);
  }
  open('base:level');
  assert.equal(get('cellFilterInclude').disabled, false);
  get('search').value = 'x'.repeat(256);
  const count = messages.length;
  get('cellFilterInclude').listeners.get('click')!();
  assert.equal(messages.length, count);
  assert.equal(get('search').value, 'x'.repeat(256));
  assert.match(get('cellFilterReason').textContent, /256-character/);
  assert.equal(get('cellFilterInclude').disabled, true);
});

test('cell menu fits viewport edges and dismisses on outside click, scroll and row replacement', () => {
  const { get, app, dom, runtime } = viewer();
  runtime.window.innerWidth = 220;
  runtime.window.innerHeight = 150;
  get('cellFilterMenu').width = 180;
  get('cellFilterMenu').height = 120;
  const open = () => {
    const cell = get('logs').querySelectorAll('.event-row')[0].children[1];
    get('logs').listeners.get('contextmenu')!({ target: cell, clientX: 215, clientY: 145, preventDefault() {} });
  };
  open();
  assert.equal(get('cellFilterMenu').style.left, '32px');
  assert.equal(get('cellFilterMenu').style.top, '22px');
  dom.listeners.get('click')!({ target: get('search') });
  assert.equal(get('cellFilterMenu').hidden, true);
  open();
  dom.listeners.get('scroll')!({ target: get('viewport') });
  assert.equal(get('cellFilterMenu').hidden, true);
  open();
  app.table.renderRows([{ id: 99, level: 'info' }]);
  assert.equal(get('cellFilterMenu').hidden, true);
  assert.equal(dom.activeElement, get('logs').querySelectorAll('.event-row')[0].children[0]);
});

test('roving table focus opens keyboard actions, navigates them and restores focus on Escape', () => {
  const { get, app, dom } = viewer();
  app.state.newestFirst = false; // terminal order: these rows are laid out oldest first
  app.table.renderRows([
    { id: 42, level: 'error', message: 'timeout' },
    { id: 43, level: 'info' },
  ]);
  const rows = get('logs').querySelectorAll('.event-row');
  const all = rows.flatMap((row) => row.children);
  assert.equal(all.filter((cell) => cell.tabIndex === 0).length, 1);
  assert.equal(rows[0].children[0].tabIndex, 0);
  const key = (target: Element, key: string, shiftKey = false) => {
    get('logs').listeners.get('keydown')!({ target, key, shiftKey, preventDefault() {} });
  };
  rows[0].children[0].focus();
  key(rows[0].children[0], 'ArrowRight');
  assert.equal(dom.activeElement, rows[0].children[1]);
  key(rows[0].children[1], 'ArrowDown');
  assert.equal(dom.activeElement, rows[1].children[1]);
  key(rows[1].children[1], 'ArrowUp');
  assert.equal(dom.activeElement, rows[0].children[1]);
  key(rows[0].children[1], 'F10', true);
  assert.equal(dom.activeElement, get('cellFilterInclude'));
  get('cellFilterMenu').listeners.get('keydown')!({ key: 'ArrowDown', preventDefault() {} });
  assert.equal(dom.activeElement, get('cellFilterExclude'));
  dom.listeners.get('keydown')!({ key: 'Escape', preventDefault() {} });
  assert.equal(get('cellFilterMenu').hidden, true);
  assert.equal(dom.activeElement, rows[0].children[1]);
  assert.equal(all.filter((cell) => cell.tabIndex === 0).length, 1);
  key(rows[0].children[1], 'F10', true);
  get('cellFilterMenu').listeners.get('keydown')!({ key: 'ArrowDown', preventDefault() {} });
  get('cellFilterMenu').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  assert.equal(get('search').value, 'timeout -level:"error"');
});

test('a refreshed table restores the focused cell and keeps one tab stop', () => {
  const { get, app, dom } = viewer();
  const row = get('logs').querySelectorAll('.event-row')[0];
  const cell = row.children[1];
  cell.focus();
  get('logs').listeners.get('focusin')!({ target: cell });
  app.table.renderRows(app.table.events);
  const newCells = get('logs')
    .querySelectorAll('.event-row')
    .flatMap((row) => row.children);
  assert.equal(dom.activeElement, newCells[1]);
  assert.equal(newCells.filter((cell) => cell.tabIndex === 0).length, 1);
  assert.equal(newCells[1].tabIndex, 0);
});

test('newest first: Live stays at the top, scrolling down holds rows still, and the top resumes Live', () => {
  const { get, app, messages } = viewer();
  const rows = (last: number) =>
    Array.from({ length: last }, (_, i) => ({ id: i + 1, level: 'info', message: 'line ' + i }));
  const ids = () =>
    get('logs')
      .querySelectorAll('.event-row')
      .map((row) => Number(row.dataset.id));
  const scroll = (top: number) => {
    get('viewport').scrollTop = top;
    get('viewport').listeners.get('scroll')!();
  };
  app.table.renderRows(rows(100));
  assert.equal(ids()[0], 100);
  app.table.renderRows(rows(105));
  assert.equal(ids()[0], 105, 'new rows appear on top');
  assert.equal(get('viewport').scrollTop, 0);
  scroll(300);
  assert.equal(app.state.following, false, 'reading older rows leaves Live');
  assert.match(get('mode').textContent, /^Browsing/);
  // Row 95 is at the top of the viewport; five newer rows above must not move it.
  app.table.renderRows(rows(110));
  assert.equal(get('viewport').scrollTop, 450);
  scroll(0);
  assert.equal(app.state.following, true, 'the top resumes Live');
  assert.equal(messages.at(-1)?.type, 'snapshot');
  assert.equal(messages.at(-1)?.before, undefined);
});

test('a partial refresh merges new rows with the held ones, reuses their DOM, and falls back to a full page', () => {
  const { get, messages, receive } = viewer();
  const row = (id: number) => ({ id, message: 'line ' + id, level: 'info', timestamp: '12:00', stream: 'stdout' });
  const ids = () =>
    get('logs')
      .querySelectorAll('.event-row')
      .map((item) => Number(item.dataset.id));
  const respond = (extra: Record<string, unknown>) =>
    receive({
      type: 'snapshot',
      requestId: messages.at(-1)!.requestId,
      generation: 1,
      newest: 10,
      status: 'Running',
      command: 'node server',
      running: true,
      total: 10,
      retained: 10,
      discarded: 0,
      bytes: 1000,
      maxBytes: 10000,
      truncated: 0,
      columns: [],
      page: 0,
      pages: 1,
      matched: 3,
      ...extra,
    });
  receive({ type: 'update' });
  assert.equal(messages.at(-1)!.have, undefined);
  respond({ events: [row(1), row(2), row(3)], rowsVersion: 'v1' });
  assert.deepEqual(ids(), [3, 2, 1]);
  const kept = get('logs').querySelectorAll('.event-row').slice(0, 2);
  receive({ type: 'update' });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1)!.have)), { last: 3, count: 3, version: 'v1' });
  respond({ events: [row(4)], keep: 2, keepFirst: 2, rowsVersion: 'v1' });
  assert.deepEqual(ids(), [4, 3, 2]);
  assert.deepEqual(get('logs').querySelectorAll('.event-row').slice(1), kept, 'held rows keep their DOM');
  receive({ type: 'update' });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1)!.have)), { last: 4, count: 3, version: 'v1' });
  const sent = messages.length;
  respond({ events: [row(6)], keep: 3, keepFirst: 99, rowsVersion: 'v1' });
  assert.deepEqual(ids(), [4, 3, 2], 'rows that cannot be placed are not shown');
  assert.equal(messages.length, sent + 1);
  assert.equal(messages.at(-1)!.have, undefined, 'the follow-up asks for the whole page');
});

test('in terminal order, Live settles at the new bottom after layout and resumes even when row IDs are unchanged', () => {
  const { get, app, flushFrames } = viewer();
  app.state.newestFirst = false;
  app.table.renderRows(Array.from({ length: 1000 }, (_, i) => ({ id: i + 1, level: 'info', message: 'line ' + i })));
  get('viewport').scrollHeight = 32000; // layout finishes after the initial render
  flushFrames();
  assert.equal(get('viewport').scrollTop, 32000);
  (() => {
    app.state.following = false;
    app.state.before = 50;
    app.state.page = 3;
    app.state.selectedSort = 'message';
    app.state.selected = 42;
  })();
  get('viewport').scrollTop = 100;
  get('follow').listeners.get('click')!();
  flushFrames();
  assert.equal(get('viewport').scrollTop, 32000);
  assert.equal(
    app.state.following && app.state.page === 0 && app.state.before === undefined && app.state.selectedSort === '',
    true,
  );
  assert.equal(app.state.selected, 42, 'resuming Live leaves the open event alone');
  assert.equal(app.state.lastRows, undefined, 'the same result IDs must still be rendered after resuming');
});

test('live rows keep arriving and rendering while an event is selected', () => {
  const { app, receive, get } = viewer();
  app.table.select(42);
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 101,
    total: 101,
    retained: 101,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    columns: [],
    events: [
      { id: 101, level: 'info', message: 'new line' },
      { id: 42, level: 'error', message: 'timeout' },
    ],
    page: 0,
    pages: 1,
    matched: 101,
  });
  assert.equal(app.state.selected, 42);
  assert.equal(app.state.following, true, 'selecting does not stop Live');
  assert.equal(app.table.events[0].id, 101, 'the new row is shown');
  const rows = get('logs').querySelectorAll('.event-row');
  assert.ok(rows.some((row) => String(row.dataset.id) === '101'));
  const selected = rows.find((row) => String(row.dataset.id) === '42')!;
  assert.equal(selected.classList.contains('selected'), true, 'the selection stays marked as rows change');
});

test('clearing the logs while an event is selected applies at once and closes the inspector', () => {
  const { app, receive, get, messages } = viewer();
  const snapshot = (generation: number, id: number) =>
    receive({
      type: 'snapshot',
      generation,
      newest: id,
      total: 1,
      retained: 1,
      discarded: 0,
      bytes: 100,
      maxBytes: 10000,
      columns: [],
      events: [{ id, level: 'info', message: `line ${id}` }],
      page: 0,
      pages: 1,
      matched: 1,
    });
  snapshot(1, 42);
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  assert.equal(app.state.selected, 42);
  assert.equal(get('inspector').hidden, false);
  app.state.page = 3;
  snapshot(2, 7);
  assert.equal(app.state.generation, 2, 'the reset is applied immediately');
  assert.equal(app.state.page, 0);
  assert.equal(app.table.events.length, 0, 'the old rows are dropped until the next snapshot');
  // The host is asked whether the open event is still kept; it is gone, so the inspector closes.
  assert.deepEqual(JSON.parse(JSON.stringify(messages.filter((message) => message.type === 'details').at(-1))), {
    type: 'details',
    id: 42,
  });
  receive({ type: 'details', id: 42, text: 'discarded', target: 'main', exceptions: [], missing: true });
  assert.equal(app.state.selected, undefined);
  assert.equal(get('inspector').hidden, true);

  // Removing another source keeps an event that is still kept open.
  snapshot(2, 7);
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 7)));
  snapshot(3, 7);
  receive({ type: 'details', id: 7, text: 'line 7', target: 'main', exceptions: [] });
  assert.equal(app.state.selected, 7);
  assert.equal(get('inspector').hidden, false);
});

test('snapshot errors release the bridge and keep the next refresh possible', () => {
  const { app, receive, messages, get } = viewer();
  app.bridge.request();
  const requestId = messages.at(-1)?.requestId;
  assert.equal(app.bridge.pending, true);
  receive({ type: 'snapshotError', requestId, message: 'temporary host failure' });
  assert.equal(app.bridge.pending, false);
  assert.equal(get('status').textContent, 'Snapshot failed: temporary host failure');
  app.bridge.request();
  assert.equal(messages.at(-1)?.type, 'snapshot');
});

test('explicit paging, filtering, sorting and column selection keep the selected event open', () => {
  for (const action of ['page', 'filter', 'sort', 'columns']) {
    const { app, get, receive, messages } = viewer();
    app.table.select(42);
    if (action === 'page') get('older').listeners.get('click')!();
    if (action === 'filter') get('levelMenu').children[0].children[0].listeners.get('click')!({ stopPropagation() {} });
    if (action === 'sort') get('head-row').children[0].querySelector('.column-sort')!.listeners.get('click')!();
    if (action === 'columns') get('fieldsAll').listeners.get('click')!();
    const request = messages.at(-1)!;
    assert.equal(request.type, 'snapshot', action);
    assert.equal(app.state.selected, 42, action);
    if (action === 'page' || action === 'sort') assert.equal(app.state.following, false, action);
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 110,
      status: 'Running',
      running: true,
      total: 110,
      retained: 110,
      discarded: 0,
      bytes: 1000,
      maxBytes: 10000,
      truncated: 0,
      events: [{ id: 43, level: 'info', message: 'new result' }],
      columns: [],
      page: 0,
      pages: 1,
      matched: 1,
    });
    assert.equal(app.table.events[0].id, 43, action);
    assert.equal(app.state.selected, 42, action);
  }
});

test('autocomplete ignores changed input or server and inserts a complete query', () => {
  const { get, app, receive } = viewer();
  // Suggestions are shown only while the box has focus.
  get('search').focus();
  get('search').value = 'level:error service:a';
  const response = {
    type: 'autocomplete',
    input: 'level:error service:a',
    serverId: 'api',
    fields: ['service'],
    values: [{ value: 'API west', count: 1 }],
  };
  receive(response);
  assert.deepEqual(suggested(get('fieldSuggestions')), ['level:error service:"API west"']);
  get('search').value = 'level:error service:b';
  get('search').listeners.get('input')!();
  receive(response);
  assert.equal(get('fieldSuggestions').children.length, 0);
  get('search').value = response.input;
  app.state.selectedServer = 'worker';
  receive(response);
  assert.equal(get('fieldSuggestions').children.length, 0);
});

test('scrolling past the selected row keeps rows in place and adds no detail row or spacer height', () => {
  const { get, app, flushFrames, receive } = viewer();
  app.state.newestFirst = false; // terminal order: these rows are laid out oldest first
  get('viewport').scrollTop = 0;
  (() => {
    app.state.following = false;
    app.table.renderRows(Array.from({ length: 100 }, (_, i) => ({ id: i + 1, level: 'info', message: 'line ' + i })));
    app.table.select(10);
  })();
  receive({ type: 'details', id: 10, text: 'large payload', exceptions: [] });
  flushFrames();
  assert.equal(get('logs').querySelector('.detail-row'), undefined, 'nothing expands inside the table');
  assert.equal(get('logs').querySelector('.detail-cell'), undefined);
  const row = get('logs').querySelector('tr.event-row[data-id="10"] .message-button')!.closest('tr')!;
  const children = get('logs').children;
  get('viewport').scrollTop = 1;
  app.table.renderWindow();
  assert.equal(get('logs').children, children, 'a scroll within the same virtual window preserves the DOM');
  assert.equal(row.scrollIntoViewCalls.length, 0, 'detail responses must not yank the viewport');
  get('viewport').scrollTop = 2300;
  app.table.renderWindow();
  assert.equal(get('viewport').scrollTop, 2300);
  get('viewport').scrollTop = 0;
  app.table.renderWindow();
  assert.equal(
    get('logs')
      .querySelector('tr.event-row[data-id="10"] .message-button')!
      .closest('tr')!
      .classList.contains('selected'),
    true,
    'the selected row is still marked after scrolling back',
  );
});

test('restoring row focus during scrolling uses preventScroll', () => {
  const { get, app, dom } = viewer();
  app.state.newestFirst = false; // terminal order: these rows are laid out oldest first
  get('viewport').scrollTop = 0;
  (() => {
    app.state.following = false;
    app.table.renderRows(Array.from({ length: 100 }, (_, i) => ({ id: i + 1, level: 'info', message: 'line ' + i })));
  })();
  const focused = get('logs').querySelector('tr.event-row[data-id="10"] .message-button')!;
  dom.activeElement = get('logs').querySelector('tr.event-row[data-id="10"] .message-button');
  get('viewport').scrollTop = 300;
  app.table.renderWindow();
  // Scrolling keeps rows that stay in the window, so the same button is refocused.
  const kept = get('logs').querySelector('tr.event-row[data-id="10"] .message-button')!;
  assert.equal(kept, focused);
  assert.deepEqual(JSON.parse(JSON.stringify(kept.focusCalls)), [{ preventScroll: true }]);
  assert.equal(get('viewport').scrollTop, 300);
  // A refresh with new row data rebuilds rows; the new button for the same event takes focus.
  dom.activeElement = kept;
  app.table.renderRows(app.table.events.map((event) => ({ ...event })));
  const restored = get('logs').querySelector('tr.event-row[data-id="10"] .message-button')!;
  assert.notEqual(restored, focused);
  assert.deepEqual(JSON.parse(JSON.stringify(restored.focusCalls)), [{ preventScroll: true }]);
  assert.equal(get('viewport').scrollTop, 300);
});

test('scrolling builds only the rows entering the window and keeps the others in place', () => {
  const { get, app } = viewer();
  app.state.newestFirst = false; // terminal order: these rows are laid out oldest first
  app.state.following = false;
  get('viewport').scrollTop = 0;
  app.table.renderRows(Array.from({ length: 1000 }, (_, i) => ({ id: i + 1, level: 'info', message: 'line ' + i })));
  const before = new Map(
    get('logs')
      .querySelectorAll('.event-row')
      .map((row) => [row.dataset.id, row]),
  );
  get('viewport').scrollTop = 300;
  app.table.renderWindow();
  const children = get('logs').children;
  const after = get('logs').querySelectorAll('.event-row');
  assert.equal(children[0].className, 'virtual-spacer');
  assert.equal(children.at(-1)!.className, 'virtual-spacer');
  assert.deepEqual(
    after.map((row) => Number(row.dataset.id)),
    Array.from({ length: after.length }, (_, i) => Number(after[0].dataset.id) + i),
  );
  assert.equal(after.filter((row) => before.get(row.dataset.id) !== row).length, 2, 'two rows scrolled into view');
  // A refresh that keeps the same row data keeps the rows; new data rebuilds them.
  const current = get('logs').querySelectorAll('.event-row');
  app.table.renderRows([...app.table.events]);
  assert.deepEqual(get('logs').querySelectorAll('.event-row'), current);
  app.table.renderRows(app.table.events.map((event) => ({ ...event })));
  assert.ok(
    get('logs')
      .querySelectorAll('.event-row')
      .every((row, index) => current[index] !== row),
  );
});

test('keyboard navigation skips a collapsed Source column without measuring cells', () => {
  const { get, app, dom } = viewer();
  get('eventColumns').children.find((col) => col.dataset.column === 'base:source')!.style.visibility = 'collapse';
  const measure = Element.prototype.getBoundingClientRect;
  let measured = 0;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.dataset.column) measured++;
    return measure.call(this);
  };
  try {
    app.table.renderRows([
      { id: 1, level: 'info', message: 'first' },
      { id: 2, level: 'info', message: 'second' },
    ]);
  } finally {
    Element.prototype.getBoundingClientRect = measure;
  }
  assert.equal(measured, 0, 'a refresh does not force layout per cell');
  const cells = get('logs').querySelectorAll('.event-row')[0].children;
  const message = cells.find((cell) => cell.dataset.column === 'base:message')!;
  const source = cells.find((cell) => cell.dataset.column === 'base:source')!;
  message.focus();
  get('logs').listeners.get('keydown')!({ target: message, key: 'ArrowRight', preventDefault() {} });
  assert.equal(dom.activeElement, message, 'the collapsed Source cell is not a stop');
  assert.equal(source.tabIndex, -1);
});

test('Columns exposes additional payload fields and requests their values when selected', () => {
  const { get, receive, messages, app } = viewer();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 100,
    total: 100,
    retained: 100,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    columns: ['service'],
    columnFields: ['service', 'custom.jobId', 'attempt'],
    fields: ['service', 'custom.jobId', 'attempt'],
  });
  const custom = get('fieldList').children.find((row) => row.dataset.field === 'custom.jobId')!;
  assert.ok(custom);
  const checkbox = custom.children[0] as Element & { checked: boolean };
  assert.equal(checkbox.checked, false);
  checkbox.checked = true;
  checkbox.listeners.get('change')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1)?.columns)), ['service', 'custom.jobId']);
  assert.equal(app.table.currentColumns.includes('custom.jobId'), true);
  const updated = get('fieldList').children.find((row) => row.dataset.field === 'custom.jobId')!
    .children[0] as Element & { checked: boolean };
  assert.equal(updated.checked, true);
  updated.checked = false;
  updated.listeners.get('change')!();
  assert.equal(app.table.currentColumns.includes('custom.jobId'), false);
});

test('checking a column keeps its position in the Columns picker', () => {
  const { get, receive } = viewer();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 100,
    total: 100,
    retained: 100,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    columns: ['service'],
    columnFields: ['service', 'custom.jobId', 'attempt'],
    fields: ['service', 'custom.jobId', 'attempt'],
  });
  const fields = () => get('fieldList').children.map((row) => row.dataset.field);
  assert.deepEqual(JSON.parse(JSON.stringify(fields())), ['service', 'custom.jobId', 'attempt']);

  const attempt = get('fieldList').children.find((row) => row.dataset.field === 'attempt')!;
  const checkbox = attempt.children[0] as Element & { checked: boolean };
  checkbox.checked = true;
  checkbox.listeners.get('change')!();

  assert.deepEqual(JSON.parse(JSON.stringify(fields())), ['service', 'custom.jobId', 'attempt']);
});

test('Columns All and None apply to every field offered by the picker', () => {
  const { get, app, receive } = viewer();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 100,
    total: 100,
    retained: 100,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    columns: ['service'],
    columnFields: ['service', 'custom.jobId', 'attempt'],
    fields: ['service', 'custom.jobId', 'attempt'],
  });
  get('fieldsAll').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(app.table.currentColumns)), ['service', 'custom.jobId', 'attempt']);
  get('fieldsNone').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(app.table.currentColumns)), []);
});

test('Clear immediately removes payload fields from the Columns picker', () => {
  const { get, receive } = viewer();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 100,
    total: 100,
    retained: 100,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    columns: ['service'],
    columnFields: ['service', 'custom.jobId'],
    fields: ['service', 'custom.jobId'],
  });
  assert.equal(get('fieldList').children.length, 2);

  get('clear').listeners.get('click')!();

  assert.equal(
    get('fieldList').children.some((row) => row.dataset.field),
    false,
  );
});

test('Clear ignores an in-flight pre-clear snapshot so it cannot restore Columns fields', () => {
  const { app, get, messages, receive } = viewer();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 100,
    total: 100,
    retained: 100,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    columns: ['service'],
    columnFields: ['service'],
    fields: ['service'],
  });
  app.bridge.request();
  get('clear').listeners.get('click')!();

  receive({
    type: 'snapshot',
    generation: 1,
    newest: 100,
    total: 100,
    retained: 100,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    columns: ['service'],
    columnFields: ['service'],
    fields: ['service'],
  });

  assert.equal(
    get('fieldList').children.some((row) => row.dataset.field),
    false,
  );
  assert.equal(messages.at(-1)?.type, 'snapshot', 'the queued post-clear snapshot is requested');

  receive({
    type: 'snapshot',
    generation: 2,
    newest: 100,
    total: 0,
    retained: 0,
    discarded: 0,
    bytes: 0,
    maxBytes: 10000,
    columns: [],
    columnFields: [],
    fields: [],
  });
  assert.equal(
    get('fieldList').children.some((row) => row.dataset.field),
    false,
  );
});

test('stale source and run selections reset when their metadata disappears', () => {
  const { app, messages, receive } = viewer();
  app.state.selectedServer = 'terminal-1';
  app.state.selectedSession = 'run-1';
  app.bridge.pending = false;
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 101,
    total: 0,
    retained: 0,
    discarded: 0,
    bytes: 0,
    maxBytes: 10000,
    truncated: 0,
    servers: [],
    sessions: [],
    columns: [],
    columnFields: [],
    fields: [],
    page: 0,
    pages: 1,
    matched: 0,
  });
  assert.equal(app.state.selectedServer, '');
  assert.equal(app.state.selectedSession, '');
  assert.equal(messages.at(-1)?.type, 'snapshot', 'a follow-up snapshot removes the stale host-side filters');
});

/** The rail's rows, and the parts of one, as the Sources rail renders them. */
function rail(get: (id: string) => Element) {
  const list = get('railList');
  const row = (id: string) =>
    list.children.find((child) => child.dataset.sourceId === id && child.classList.contains('rail-row'));
  const select = (id: string) => row(id)?.children[0];
  const name = (id: string) => select(id)?.querySelector('.rail-name')?.textContent;
  const actions = (id: string) => row(id)?.querySelectorAll('.rail-action') ?? [];
  const runs = () => list.querySelectorAll('.run-select');
  return { list, row, select, name, actions, runs };
}

const railSnapshot = {
  type: 'snapshot',
  generation: 1,
  newest: 100,
  total: 0,
  retained: 0,
  discarded: 0,
  bytes: 0,
  maxBytes: 10000,
  truncated: 0,
  columns: [],
  columnFields: [],
  fields: [],
  page: 0,
  pages: 1,
  matched: 0,
  servers: [
    { id: 'api', label: 'API', status: 'running', activeSessions: 2, configured: true, canStop: true },
    { id: 'worker', label: 'Worker', status: 'idle', activeSessions: 0, configured: true },
    { id: 'terminal-1', label: 'Terminal', status: 'running', activeSessions: 1, kind: 'terminal' },
    { id: 'task-build', label: 'build', taskName: 'build', status: 'exited', activeSessions: 0, kind: 'task' },
  ],
  sessions: [
    {
      id: 'run-a',
      serverId: 'api',
      server: 'API',
      command: 'npm run api',
      status: 'running',
      startedAt: 100,
      canStop: true,
    },
    {
      id: 'run-b',
      serverId: 'api',
      server: 'API',
      command: 'npm run worker',
      status: 'running',
      startedAt: 200,
      canStop: true,
    },
    {
      id: 'done',
      serverId: 'api',
      server: 'API',
      command: 'npm run done',
      status: 'exited',
      startedAt: 400,
      canStop: true,
    },
    {
      id: 'terminal-a',
      serverId: 'terminal-1',
      server: 'Terminal',
      command: 'npm test',
      status: 'running',
      startedAt: 300,
      sourceKind: 'terminal',
      canStop: false,
    },
    {
      id: '5438c7c6b6d137bd',
      serverId: 'task-build',
      server: 'build',
      taskName: 'build',
      status: 'exited',
      startedAt: 500,
    },
  ],
};

test('the Sources rail lists each source with its status, and the runs of the selected one', () => {
  const { get, messages, receive, app } = viewer({ server: '' });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  receive(railSnapshot);
  const view = rail(get);
  assert.equal(view.name(''), 'All sources');
  assert.equal(view.select('')!.attributes['aria-current'], 'true');
  assert.equal(view.name('task-build'), 'Task: build', 'a task is named by its task');
  assert.equal(view.select('api')!.querySelector('.rail-dot')!.className, 'rail-dot running');
  assert.equal(view.runs().length, 0, 'runs show under the selected source only');
  // A configured command that is not running can run again; a running one that Logline started can stop.
  view.actions('worker')[0].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'run', serverId: 'worker' });
  view.actions('api')[0].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'stop', serverId: 'api' });
  assert.deepEqual(
    view.actions('terminal-1').map((button) => button.attributes['aria-label']),
    ['Remove Terminal and its logs'],
    'a terminal Logline does not own cannot be stopped, only removed',
  );
  assert.equal(view.actions('api')[1].attributes['aria-label'], 'Stop and remove API');
  view.actions('task-build')[0].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'removeSource', serverId: 'task-build' });
  view.select('worker')!.focus();
  get('railList').listeners.get('keydown')!({ key: 'Delete', preventDefault() {} });
  assert.deepEqual(
    plain(messages.at(-1)),
    { type: 'removeSource', serverId: 'worker' },
    'Delete removes the focused source',
  );
  assert.equal(get('railStopAll').hidden, false);
  get('railStopAll').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'stop' });

  view.select('api')!.listeners.get('click')!();
  assert.equal(app.state.selectedServer, 'api');
  const runs = view.runs();
  assert.deepEqual(
    runs.map((run) => run.children[0].textContent),
    ['All runs · 3', 'npm run done', 'npm run worker', 'npm run api'],
    'the newest run first',
  );
  const runRows = view.list.querySelectorAll('.run-option-row');
  runRows[2].querySelector('.run-stop')!.listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'stop', serverId: 'api', sessionId: 'run-a' });
  assert.equal(runRows[0].querySelector('.run-stop'), undefined, 'a finished run has nothing to stop');

  view.select('task-build')!.listeners.get('click')!();
  // One command's runs are named by when they started; the command, here its task, is in the title.
  assert.match(view.runs()[1].title, /^Name\tTask: build/, 'a run without a command is named by its task');
});

test('the rail selects a run, moves with the arrow keys, and collapses to a strip of icons', () => {
  const { get, messages, receive, app, dom, savedStates } = viewer({ server: 'api' });
  receive(railSnapshot);
  const view = rail(get);
  view.runs()[1].listeners.get('click')!();
  assert.equal(app.state.selectedSession, 'done');
  assert.equal(messages.at(-1)?.type, 'snapshot');
  assert.equal(rail(get).runs()[1].attributes['aria-current'], 'true');

  rail(get).select('')!.focus();
  get('railList').listeners.get('keydown')!({ key: 'ArrowDown', preventDefault() {} });
  assert.equal(dom.activeElement, rail(get).select('api'));
  get('railList').listeners.get('keydown')!({ key: 'End', preventDefault() {} });
  assert.equal(dom.activeElement?.classList.contains('rail-focusable'), true);

  assert.equal(get('sourceRail').classList.contains('collapsed'), false);
  get('railToggle').listeners.get('click')!();
  assert.equal(get('sourceRail').classList.contains('collapsed'), true);
  assert.equal(get('railToggle').attributes['aria-expanded'], 'false');
  assert.equal(get('railToggle').attributes['aria-label'], 'Expand sources');
  assert.equal(savedStates.at(-1)?.rail, 'collapsed');
});

test('clicking the selected source again hides its runs, and again shows them', () => {
  const { get, receive, app } = viewer({ server: 'api' });
  receive(railSnapshot);
  assert.equal(rail(get).runs().length, 4, 'All runs and the source’s three runs');
  assert.equal(rail(get).select('api')!.attributes['aria-expanded'], 'true');
  rail(get).runs()[1].listeners.get('click')!();
  assert.equal(app.state.selectedSession, 'done');

  rail(get).select('api')!.listeners.get('click')!();
  assert.equal(rail(get).runs().length, 0);
  assert.equal(rail(get).select('api')!.attributes['aria-expanded'], 'false');
  assert.equal(app.state.selectedServer, 'api', 'the source stays selected');
  assert.equal(app.state.selectedSession, '', 'a hidden run no longer narrows the logs');
  receive(railSnapshot);
  assert.equal(rail(get).runs().length, 0, 'a new snapshot keeps them hidden');

  rail(get).select('api')!.listeners.get('click')!();
  assert.equal(rail(get).runs().length, 4);
  assert.equal(rail(get).select('api')!.attributes['aria-expanded'], 'true');

  // Hidden, then another source chosen and this one again: its runs show.
  rail(get).select('api')!.listeners.get('click')!();
  rail(get).select('terminal-1')!.listeners.get('click')!();
  assert.equal(rail(get).select('terminal-1')!.attributes['aria-expanded'], 'true');
  assert.equal(rail(get).select('api')!.attributes['aria-expanded'], undefined, 'only the selected source expands');
  rail(get).select('api')!.listeners.get('click')!();
  assert.equal(rail(get).runs().length, 4);
  assert.equal(rail(get).select('')!.attributes['aria-expanded'], undefined, 'All sources has no runs to hide');
});

test('the rail is resized by dragging its edge or with the arrow keys, and the width is kept', () => {
  const { get, dom, savedStates } = viewer();
  const handle = get('railResizer');
  assert.equal(handle.attributes['aria-valuenow'], '236');
  handle.listeners.get('pointerdown')!({ clientX: 236, button: 0 });
  dom.listeners.get('pointermove')!({ clientX: 336 });
  assert.equal(dom.body.style['--rail-width'], '336px');
  dom.listeners.get('pointerup')!();
  assert.equal(savedStates.at(-1)?.railWidth, 336);
  // Never narrower than the minimum, nor so wide the table has no room.
  handle.listeners.get('pointerdown')!({ clientX: 0, button: 0 });
  dom.listeners.get('pointermove')!({ clientX: -900 });
  dom.listeners.get('pointerup')!();
  assert.equal(savedStates.at(-1)?.railWidth, 160);
  get('tabRailResizer').listeners.get('keydown')!({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(savedStates.at(-1)?.railWidth, 176);
  handle.listeners.get('dblclick')!();
  assert.equal(savedStates.at(-1)?.railWidth, undefined);
  assert.equal(dom.body.style['--rail-width'], undefined);

  const restored = viewer({ railWidth: 2000 });
  assert.equal(restored.dom.body.style['--rail-width'], '560px', 'a saved width is fitted to the panel');
});

test('the inspector width is set by dragging its left edge or with the arrow keys, and is kept', () => {
  const { get, dom, savedStates } = viewer({}, { hidden: ['inspector'] });
  const handle = get('inspectorResizer');
  assert.equal(handle.attributes['aria-valuenow'], '440', 'a hidden inspector reports the default');
  assert.equal(handle.attributes['aria-valuemin'], '280');
  assert.equal(handle.attributes['aria-valuemax'], '680', 'the list beside it keeps 320px of the 1000px panel');
  // Until a width is chosen, the stylesheet's width is where a drag starts.
  get('inspector').hidden = false;
  get('inspector').width = 532;
  handle.listeners.get('focus')!();
  assert.equal(handle.attributes['aria-valuenow'], '532');
  handle.listeners.get('pointerdown')!({ clientX: 600, button: 0 });
  dom.listeners.get('pointermove')!({ clientX: 592 });
  assert.equal(dom.body.style['--inspector-width'], '540px', 'dragging left widens it from its drawn width');
  dom.listeners.get('pointerup')!();
  assert.equal(savedStates.at(-1)?.inspectorWidth, 540);
  assert.equal(savedStates.at(-1)?.railWidth, undefined, 'the rails keep their own width');
  // Never narrower than 280, nor wider than the panel less 320.
  handle.listeners.get('pointerdown')!({ clientX: 500, button: 0 });
  dom.listeners.get('pointermove')!({ clientX: 5000 });
  dom.listeners.get('pointerup')!();
  assert.equal(savedStates.at(-1)?.inspectorWidth, 280);
  handle.listeners.get('pointerdown')!({ clientX: 500, button: 0 });
  dom.listeners.get('pointermove')!({ clientX: -5000 });
  dom.listeners.get('pointerup')!();
  assert.equal(savedStates.at(-1)?.inspectorWidth, 680);
  // ArrowLeft widens, ArrowRight narrows, and Shift takes bigger steps.
  handle.listeners.get('keydown')!({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(savedStates.at(-1)?.inspectorWidth, 664);
  handle.listeners.get('keydown')!({ key: 'ArrowLeft', preventDefault() {} });
  assert.equal(savedStates.at(-1)?.inspectorWidth, 680);
  handle.listeners.get('keydown')!({ key: 'ArrowRight', shiftKey: true, preventDefault() {} });
  assert.equal(savedStates.at(-1)?.inspectorWidth, 632);
  handle.listeners.get('dblclick')!();
  assert.equal(savedStates.at(-1)?.inspectorWidth, undefined);
  assert.equal(dom.body.style['--inspector-width'], undefined);

  const restored = viewer({ inspectorWidth: 2000 });
  assert.equal(restored.dom.body.style['--inspector-width'], '680px', 'a saved width is fitted to the panel');
  assert.equal(viewer({ inspectorWidth: 500 }).dom.body.style['--inspector-width'], '500px');

  // Beside an open Sources rail, the list keeps its room in what is left.
  const beside = viewer({ inspectorWidth: 2000 });
  const split = beside.get('contentSplit');
  split.width = 764;
  beside.get('inspector').parent = split;
  beside.get('inspectorResizer').listeners.get('focus')!();
  assert.equal(beside.dom.body.style['--inspector-width'], '444px');
});

test('a narrower panel narrows a chosen width once a frame, however many resize events arrive', () => {
  const { dom, runtime, flushFrames } = viewer({ inspectorWidth: 600, railWidth: 500 });
  flushFrames();
  assert.equal(dom.body.style['--inspector-width'], '600px');
  runtime.window.innerWidth = 700;
  for (let i = 0; i < 5; i++) runtime.window.listeners.get('resize')!();
  assert.equal(dom.body.style['--inspector-width'], '600px', 'nothing is measured until the frame');
  flushFrames();
  assert.equal(dom.body.style['--inspector-width'], '380px', 'the list keeps 320px of the 700px panel');
  assert.equal(dom.body.style['--rail-width'], '460px', 'the table keeps 240px beside the rail');
});

test('a click anywhere in a row opens it, but not on another control or after selecting text', () => {
  const { get, app, runtime } = viewer();
  const row = eventRow(get, 42);
  const click = (matches: Record<string, Element | undefined>) =>
    get('logs').listeners.get('click')!({ target: { closest: (wanted: string) => matches[wanted] } });
  click({ 'button, a, input, select, textarea': row });
  assert.equal(app.state.selected, undefined, 'a control in the row keeps its own click');
  const selection = { isCollapsed: false };
  (runtime.window as { getSelection?: () => typeof selection }).getSelection = () => selection;
  click({ 'tr.event-row': row });
  assert.equal(app.state.selected, undefined, 'selecting text to copy does not open the row');
  selection.isCollapsed = true;
  click({ 'tr.event-row': row });
  assert.equal(app.state.selected, 42, 'a click on its time, level, or a field opens it');
});

test('clicking a row opens the event in the inspector with its message, meta, details, and the one-time tip', () => {
  const { get, app, dom, messages, savedStates } = viewer();
  assert.equal(get('inspector').hidden, false, 'the fake page starts with it visible; opening keeps it shown');
  get('inspector').hidden = true;
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  assert.equal(app.state.selected, 42);
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'details', id: 42 });
  assert.equal(get('inspector').hidden, false);
  assert.equal(dom.body.dataset.inspector, 'event');
  assert.equal(get('inspectorTitle').textContent, 'timeout');
  assert.match(get('inspectorMeta').textContent, /^ERROR · .+ · stderr$/);
  assert.equal(get('inspectorMeta').hidden, false);
  const [details, hint] = get('inspectorBody').children;
  assert.equal(details.classList.contains('event-details'), true);
  assert.equal(details.querySelector('.context-button')?.dataset.id, '42', 'Surrounding logs leads the actions');
  assert.equal(get('logs').querySelector('.detail-row'), undefined, 'nothing opens inside the table');
  assert.equal(hint.classList.contains('detail-hint'), true);
  assert.equal(hint.children.length, 2, 'the tip text and its Got it button');
  const dismiss = hint.querySelector('.dismiss-hint')!;
  assert.equal(dismiss.textContent, 'Got it');
  get('inspectorBody').listeners.get('click')!(clickOn('.dismiss-hint', dismiss));
  assert.equal(app.state.cellHintDismissed, true);
  assert.equal(savedStates.at(-1)?.cellHintDismissed, true);
  // Once dismissed the tip is not offered again.
  get('inspectorClose').listeners.get('click')!();
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  assert.equal(get('inspectorBody').querySelector('.detail-hint'), undefined);
  assert.equal(viewer({ cellHintDismissed: true }).get('inspectorBody').querySelector('.detail-hint'), undefined);
});

test('the selected row is marked, and choosing it again clears the mark', () => {
  const { get, app } = viewer();
  app.table.renderRows([
    { id: 1, level: 'info', message: 'one' },
    { id: 2, level: 'info', message: 'two' },
  ]);
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 2)));
  const marked = eventRow(get, 2);
  assert.equal(marked.classList.contains('selected'), true);
  const button = rowButton(get, 2);
  assert.equal(button.attributes['aria-pressed'], 'true', 'the message is a toggle for the inspector');
  assert.equal(button.attributes['aria-controls'], 'inspector');
  assert.equal(eventRow(get, 1).classList.contains('selected'), false);
  assert.equal(rowButton(get, 1).attributes['aria-pressed'], 'false');
  // Another row takes the mark, and the rows are kept rather than rebuilt.
  const rows = [eventRow(get, 1), eventRow(get, 2)];
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 1)));
  assert.equal(eventRow(get, 1).classList.contains('selected'), true);
  assert.equal(eventRow(get, 2).classList.contains('selected'), false);
  assert.equal(rowButton(get, 1).attributes['aria-pressed'], 'true');
  assert.equal(rowButton(get, 2).attributes['aria-pressed'], 'false');
  assert.equal(eventRow(get, 1), rows[0], 'selecting moves the mark without rebuilding the rows');
  assert.equal(eventRow(get, 2), rows[1]);
  assert.equal(get('inspectorTitle').textContent, 'one');
  // The same row again closes it.
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 1)));
  assert.equal(eventRow(get, 1).classList.contains('selected'), false);
  assert.equal(rowButton(get, 1).attributes['aria-pressed'], 'false');
  assert.equal(app.state.selected, undefined);
});

test('the inspector closes by the same row, its close button, Escape, Clear logs, or another tab', () => {
  const routes: [string, (t: ReturnType<typeof viewer>) => void][] = [
    ['the same row', ({ get }) => get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)))],
    ['the close button', ({ get }) => get('inspectorClose').listeners.get('click')!()],
    [
      'Escape in the inspector',
      ({ get }) => get('inspector').listeners.get('keydown')!({ key: 'Escape', stopPropagation() {} }),
    ],
    [
      'Escape on the row',
      ({ get }) =>
        get('logs').listeners.get('keydown')!({ key: 'Escape', target: rowButton(get, 42), preventDefault() {} }),
    ],
    [
      'Escape on a cell of a row',
      ({ get }) =>
        get('logs').listeners.get('keydown')!({
          key: 'Escape',
          target: eventRow(get, 42).children[0],
          preventDefault() {},
        }),
    ],
    ['Clear logs', ({ get }) => get('clear').listeners.get('click')!()],
    ['another tab', ({ get }) => get('analyze').listeners.get('click')!()],
  ];
  for (const [name, close] of routes) {
    const t = viewer();
    const { get, app, dom } = t;
    get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
    assert.equal(get('inspector').hidden, false, name);
    assert.equal(dom.body.dataset.inspector, 'event', name);
    close(t);
    assert.equal(get('inspector').hidden, true, name);
    assert.equal(dom.body.dataset.inspector, undefined, name);
    assert.equal(app.state.selected, undefined, name);
    if (name !== 'Clear logs' && name !== 'another tab')
      assert.equal(eventRow(get, 42).classList.contains('selected'), false, name);
  }
});

test('closing the inspector with focus inside it returns focus to the event’s row', () => {
  const { get, dom } = viewer();
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  get('inspector').append(get('inspectorClose'));
  get('inspectorClose').focus();
  get('inspector').listeners.get('keydown')!({ key: 'Escape', stopPropagation() {} });
  assert.equal(get('inspector').hidden, true);
  assert.equal(dom.activeElement, rowButton(get, 42));
});

test('Escape elsewhere in the table leaves the inspector open', () => {
  const { get, app } = viewer();
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  let prevented = false;
  get('logs').listeners.get('keydown')!({
    key: 'Escape',
    target: { closest: () => undefined },
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, false);
  assert.equal(app.state.selected, 42);
  assert.equal(get('inspector').hidden, false);
});

test('the details reply rebuilds the inspector body for the selected event and ignores other ids', () => {
  const { get, receive } = viewer();
  const raw = () => get('inspectorBody').children[0].children.at(-1)?.textContent;
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  assert.equal(raw(), 'Loading…');
  receive({ type: 'details', id: 7, text: 'someone else', exceptions: [] });
  assert.equal(raw(), 'Loading…', 'another id is ignored');
  receive({ type: 'details', id: 42, text: 'the full text', exceptions: [] });
  assert.equal(raw(), 'the full text');
  assert.equal(get('inspectorBody').querySelector('.detail-hint')?.classList.contains('detail-hint'), true);
  get('inspectorClose').listeners.get('click')!();
  receive({ type: 'details', id: 42, text: 'late', exceptions: [] });
  assert.equal(get('inspectorBody').children.length, 0, 'a reply after closing does not reopen or fill it');
  assert.equal(get('inspector').hidden, true);
});

test('a JSON event lists its fields, and each field adds or excludes its value in the search', () => {
  const { get, receive, messages } = viewer();
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  assert.equal(get('inspectorBody').querySelector('.event-fields'), undefined, 'no list while the text loads');
  receive({
    type: 'details',
    id: 42,
    text: JSON.stringify({ user: 'ana', count: 3, nested: { a: 1 }, empty: '' }),
    exceptions: [],
  });
  const rows = get('inspectorBody').querySelectorAll('.event-field');
  assert.deepEqual(
    rows.map((row) => row.querySelector('.event-field-name')!.textContent),
    ['user', 'count', 'nested', 'empty'],
  );
  const buttons = get('inspectorBody').querySelectorAll('.field-filter');
  assert.equal(buttons.length, 4, 'a nested or empty value has no filter buttons');
  const [include, exclude] = buttons;
  const click = (button: Element) => get('inspectorBody').listeners.get('click')!(clickOn('.field-filter', button));
  click(include);
  assert.equal(get('search').value, 'timeout user:"ana"');
  assert.equal(messages.at(-1)?.type, 'snapshot');
  assert.equal(messages.at(-1)?.query, 'timeout user:"ana"');
  click(exclude);
  assert.equal(get('search').value, 'timeout user:"ana" -user:"ana"');
  // A field name the search cannot express explains itself instead.
  const odd = buttons[0].cloneNode();
  odd.dataset.field = 'bad-key';
  odd.dataset.value = 'x';
  click(odd);
  assert.equal(get('search').value, 'timeout user:"ana" -user:"ana"');
  assert.match(odd.title, /cannot be used/);
});

test('with an event open, ArrowDown and ArrowUp on a row select the next and previous row in display order', () => {
  const { get, app, dom } = viewer();
  app.table.renderRows(Array.from({ length: 4 }, (_, i) => ({ id: i + 1, level: 'info', message: `line ${i + 1}` })));
  const order = () =>
    get('logs')
      .querySelectorAll('.event-row')
      .map((row) => Number(row.dataset.id));
  const [first, second, third] = order();
  const key = (name: string, id: number) => {
    let prevented = false;
    get('logs').listeners.get('keydown')!({
      key: name,
      target: rowButton(get, id),
      preventDefault() {
        prevented = true;
      },
    });
    return prevented;
  };
  assert.equal(key('ArrowDown', first), false, 'nothing happens while no event is open');
  assert.equal(app.state.selected, undefined);
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, second)));
  assert.equal(key('ArrowDown', second), true);
  assert.equal(app.state.selected, third);
  assert.equal(get('inspectorTitle').textContent, `line ${third}`);
  assert.equal(dom.activeElement, rowButton(get, third), 'focus follows the selection');
  assert.equal(key('ArrowUp', third), true);
  assert.equal(app.state.selected, second);
  key('ArrowUp', second);
  assert.equal(app.state.selected, first);
  assert.equal(key('ArrowUp', first), false, 'the first row has no row above it');
  assert.equal(app.state.selected, first);
  const last = order().at(-1)!;
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, last)));
  assert.equal(key('ArrowDown', last), false);
  assert.equal(app.state.selected, last);
});

test('the Live button is only Live or Browse, and selecting an event never says paused', () => {
  const { get, app } = viewer();
  assert.equal(get('follow').dataset.mode, 'live');
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  assert.equal(get('follow').dataset.mode, 'live', 'an open event does not stop Live');
  assert.doesNotMatch(get('mode').textContent, /Paused/);
  get('older').listeners.get('click')!();
  assert.equal(get('follow').dataset.mode, 'browse');
  assert.doesNotMatch(get('mode').textContent, /Paused/);
  assert.equal(app.state.selected, 42);
  get('follow').listeners.get('click')!();
  assert.equal(get('follow').dataset.mode, 'live');
  assert.equal(app.state.selected, 42, 'returning to Live keeps the open event');
});

test('the table controller selects an event, reports its details, and finds neighbours', () => {
  const { app, messages } = viewer();
  app.table.renderRows([
    { id: 1, level: 'info', message: 'one' },
    { id: 2, level: 'warn', message: 'two' },
  ]);
  assert.equal(app.table.selectedEvent(), undefined);
  assert.equal(app.table.neighbor(1), undefined, 'no neighbour without a selection');
  assert.equal(app.table.select(1), true);
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'details', id: 1 });
  assert.equal(app.table.selectedEvent()?.message, 'one');
  const sent = messages.length;
  assert.equal(app.table.select(1), false, 'choosing it again clears it');
  assert.equal(messages.length, sent, 'closing asks the host for nothing');
  assert.equal(app.table.selectedEvent(), undefined);
  app.table.select(2);
  assert.equal(app.table.receiveDetails({ type: 'details', id: 2, text: 'x', exceptions: [] } as never), true);
  assert.equal(app.table.receiveDetails({ type: 'details', id: 1, text: 'x', exceptions: [] } as never), false);
  app.table.clearSelection();
  assert.equal(app.state.selected, undefined);
  assert.equal(app.table.selectedEvent(), undefined);
  assert.equal(app.table.receiveDetails({ type: 'details', id: 2, text: 'x', exceptions: [] } as never), false);
});

test('a connection source without its settings stays under Connections, offering to remove it', () => {
  const { get, messages, receive } = viewer({ server: 'conn:prod' });
  receive({
    ...railSnapshot,
    servers: [...railSnapshot.servers, { id: 'conn:prod', label: 'Datadog · prod', status: 'idle', activeSessions: 0 }],
    sessions: [
      {
        id: 'r1',
        serverId: 'conn:prod',
        server: 'Datadog · prod',
        command: 'All rows · last 15m',
        status: 'exited',
        startedAt: 1,
        sourceKind: 'remote',
      },
    ],
    connections: [],
  });
  const view = rail(get);
  const groups = view.list.children.map((child) =>
    child.classList.contains('rail-group') ? child.children[0].textContent : child.dataset.sourceId,
  );
  assert.ok(groups.indexOf('Connections') < groups.indexOf('conn:prod'), 'listed under Connections, not Local');
  assert.equal(
    view.select('conn:prod')!.querySelector('.rail-status')!.textContent,
    'Not connected · fetched logs kept',
  );
  assert.equal(get('railList').querySelectorAll('.rail-empty').length, 0);
  const run = view.runs().find((button) => button.dataset.runId === 'r1')!;
  assert.ok(run.classList.contains('stacked'), 'a fetched run shows its time on a line of its own');
  assert.equal(run.querySelector('.rail-name')!.textContent, 'All rows · last 15m');
  view.actions('conn:prod')[0].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'removeSource', serverId: 'conn:prod' });
});

test('the Connection form opens as a tab of the panel, and closes back to the tab it came from', () => {
  const { get, messages, receive } = viewer();
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  // A view starting up asks for a form left open in an earlier one.
  assert.ok(messages.some((message) => message.type === 'connectionForm' && message.request.type === 'resume'));
  // Opened even by a snapshot whose rest is skipped, as one that selects another source is.
  receive({ ...railSnapshot, applySource: 'worker', openConnectionForm: { session: 3, title: 'Edit App DB' } });
  assert.equal(get('connectionTab').hidden, false);
  assert.equal(get('connectionTabLabel').textContent, 'Edit App DB');
  assert.equal(get('connectionView').hidden, false);
  assert.equal(get('logsView').hidden, true);
  assert.deepEqual(plain(messages.at(-1)), { type: 'connectionForm', session: 3, request: { type: 'ready' } });
  // Its rail lists every connection, the one being edited marked, each to edit or remove.
  const saved = (id: string, label: string, type: string) => ({
    id,
    sourceId: `conn:${id}`,
    label,
    type,
    mapped: type === 'datadog',
    sql: type !== 'datadog',
    watching: [],
    agents: false,
    tailing: false,
  });
  receive({
    ...railSnapshot,
    connections: [saved('app', 'App DB', 'postgres'), saved('dd', 'Datadog · prod', 'datadog')],
    openConnectionForm: { session: 3, title: 'Edit App DB', connectionId: 'app' },
  });
  assert.equal(get('tabRail').hidden, false);
  assert.equal(get('tabRailTitle').textContent, 'Connections');
  const rows = get('tabRailList').querySelectorAll('.rail-row');
  assert.deepEqual(
    rows.map((row) => row.querySelector('.rail-name')!.textContent),
    ['App DB', 'Datadog · prod'],
  );
  assert.ok(rows[0].classList.contains('selected'));
  assert.equal(rows[0].querySelector('.rail-status')!.textContent, 'No log table · SQL only');
  rows[1].querySelectorAll('.rail-select')[0].listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'editConnection', connectionId: 'dd' });
  rows[1].querySelectorAll('.rail-remove')[0].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'removeConnection', connectionId: 'dd' });
  get('tabRailList').querySelectorAll('.rail-add')[0].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'addConnection' });
  // Another tab can be visited meanwhile; the form stays in its tab.
  get('logsTab').listeners.get('click')!();
  assert.equal(get('connectionView').hidden, true);
  assert.equal(get('connectionTab').hidden, false);
  get('connectionTab').listeners.get('click')!();
  assert.equal(get('connectionView').hidden, false);
  // An answer meant for an earlier form is dropped; closing this one hides its tab.
  receive({ type: 'connectionForm', session: 2, update: { type: 'close' } });
  assert.equal(get('connectionTab').hidden, false);
  receive({ type: 'connectionForm', session: 3, update: { type: 'close' } });
  assert.equal(get('connectionTab').hidden, true);
  assert.equal(get('connectionView').hidden, true);
  assert.equal(get('logsView').hidden, false);
  // Going back to Analyze loads it again, as choosing its tab does.
  get('analyze').listeners.get('click')!();
  receive({ ...railSnapshot, openConnectionForm: { session: 4, title: 'Add connection' } });
  receive({ type: 'connectionForm', session: 4, update: { type: 'close' } });
  assert.equal(get('analysisView').hidden, false);
  assert.equal(messages.at(-1)?.type, 'analysis');
});

test('a rail collapsed or opened by hand stays that way', () => {
  assert.equal(viewer({ rail: 'collapsed' }).get('sourceRail').classList.contains('collapsed'), true);
  assert.equal(viewer({ rail: 'open' }).get('sourceRail').classList.contains('collapsed'), false);
});

test('an agent with sessions in the folder is offered under Local, to show or to stop offering', () => {
  const { get, messages, receive } = viewer({ server: '' });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  receive({ ...railSnapshot, servers: [], agentHints: [{ agent: 'claude-code', label: 'Claude Code', sessions: 3 }] });
  const groups = get('railList')
    .querySelectorAll('.rail-group-label')
    .map((label) => label.textContent);
  assert.deepEqual(groups, ['Local'], 'Local is listed for the offer alone');
  const [hint] = get('railList').querySelectorAll('.rail-hint');
  assert.ok(hint, 'the offer is a row');
  const select = hint.querySelectorAll('.rail-select')[0];
  assert.equal(select.querySelectorAll('.rail-name')[0].textContent, 'Claude Code');
  assert.equal(select.querySelectorAll('.rail-status')[0].textContent, '3 sessions in this folder');
  assert.equal(select.querySelectorAll('.rail-hint-show')[0].textContent, 'Show');
  assert.match(select.title, /Read on this machine only/);
  select.listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'agentHint', action: 'show', agent: 'claude-code' });
  const dismiss = hint.querySelectorAll('.rail-hint-dismiss')[0];
  assert.equal(dismiss.attributes['aria-label'], 'Stop offering Claude Code sessions in this folder');
  dismiss.listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'agentHint', action: 'dismiss', agent: 'claude-code' });

  receive({ ...railSnapshot, servers: [] });
  assert.equal(get('railList').querySelectorAll('.rail-hint').length, 0, 'gone once it is not offered');
});

test('the rail lists connections with what they are doing, and offers to add one', () => {
  const { get, messages, receive } = viewer({ server: '' });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  receive({ ...railSnapshot, connections: [] });
  assert.equal(get('railList').querySelectorAll('.rail-add').length, 0, 'no + while the link adds one');
  assert.ok(
    !get('railList')
      .querySelectorAll('.rail-group-label')
      .some((label) => label.textContent === 'Connections'),
    'no heading over nothing',
  );
  assert.equal(get('railList').querySelectorAll('.rail-info').length, 0);
  const [empty] = get('railList').querySelectorAll('.rail-empty-add');
  assert.equal(empty.textContent, 'Add connection');
  assert.equal((empty as unknown as { id: string }).id, 'railAddConnection', 'the tour and Show me point at it');
  assert.match(empty.title, /^Search Datadog/, 'what a connection is shows on hover');
  empty.listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'addConnection' });

  const connection = {
    id: 'pg',
    sourceId: 'conn:pg',
    label: 'Postgres · orders',
    type: 'postgres',
    mapped: true,
    sql: true,
    watching: [],
    agents: true,
    tailing: true,
    last: { sessionId: 's', kind: 'tail', running: true, fetched: 12, kept: 12, local: [], at: 0 },
  };
  receive({
    ...railSnapshot,
    servers: [
      ...railSnapshot.servers,
      { id: 'conn:pg', label: 'Postgres · orders', status: 'idle', activeSessions: 0 },
    ],
    connections: [connection],
  });
  const view = rail(get);
  assert.equal(view.name('conn:pg'), 'Postgres · orders');
  assert.equal(view.select('conn:pg')!.querySelector('.rail-status')!.textContent, 'Tailing · 12 rows');
  assert.ok(view.select('conn:pg')!.querySelector('.rail-agents'), 'agents may fetch from it');
  assert.equal(get('railList').querySelectorAll('.rail-empty').length, 0);
  assert.equal(get('railList').querySelectorAll('.rail-add').length, 1, 'with a connection, + adds another');
  view.actions('conn:pg')[0].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), {
    type: 'connectionTail',
    connectionId: 'pg',
    query: 'timeout',
    enabled: false,
  });
  view.actions('conn:pg')[1].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'editConnection', connectionId: 'pg' });
  view.actions('conn:pg')[2].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'removeConnection', connectionId: 'pg' });
  receive({ ...railSnapshot, connections: [{ ...connection, tailing: false, last: undefined, mapped: false }] });
  assert.equal(rail(get).select('conn:pg')!.querySelector('.rail-status')!.textContent, 'No log table · SQL only');
});

test('the terminal capture toggle exposes explicit state labels', () => {
  const { get, receive } = viewer();
  const snapshot = (captureTerminals: boolean, captureStatus: Record<string, unknown>) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 100,
      total: 100,
      retained: 100,
      discarded: 0,
      bytes: 1000,
      maxBytes: 10000,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      captureTerminals,
      captureStatus,
    });
  assert.equal(get('captureToggle').textContent, 'Capture off');

  snapshot(false, { state: 'off', detail: 'Terminal capture is off', active: 0, failed: 0 });
  assert.equal(get('captureToggle').attributes['aria-pressed'], 'false');

  snapshot(true, { state: 'waiting', detail: 'Ready for the next supported terminal command', active: 0, failed: 0 });
  assert.equal(get('captureToggle').textContent, 'Capture on');
  assert.equal(get('captureToggle').attributes['aria-pressed'], 'true');

  snapshot(true, { state: 'capturing', detail: 'Capturing terminal command', active: 1, failed: 0 });
  assert.equal(get('captureToggle').textContent, 'Capturing…');

  snapshot(true, { state: 'attention', detail: '1 terminal capture failed', active: 0, failed: 1 });
  assert.equal(get('captureToggle').textContent, 'Capture needs attention');
});

test('automatic columns settle after the first useful schema while later fields remain opt-in', () => {
  const { app, get } = viewer();
  app.state.columnFields = ['service', 'status'];
  app.table.resetAutomaticColumns();
  app.table.updateColumns(['service'], true);
  app.table.lockAutomaticColumns();
  app.table.updateColumns(['service', 'status'], true);
  assert.deepEqual(JSON.parse(JSON.stringify(app.table.currentColumns)), ['service']);
  assert.ok(get('fieldList').children.some((row) => row.dataset.field === 'status'));
});

test('an empty snapshot does not lock automatic columns before structured logs arrive', () => {
  const { app, receive } = viewer();
  app.table.resetAutomaticColumns();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 100,
    total: 100,
    retained: 100,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    columns: [],
    columnFields: [],
    fields: [],
    events: [],
    page: 0,
    pages: 1,
    matched: 0,
  });
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 101,
    total: 101,
    retained: 101,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    columns: ['service'],
    columnFields: ['service'],
    fields: ['service'],
    events: [{ id: 101, level: 'info', message: 'ready', fields: { service: 'api' } }],
    page: 0,
    pages: 1,
    matched: 1,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(app.table.currentColumns)), ['service']);
});

test('an update received during a snapshot queues another request without hiding the current rows', () => {
  const { receive, messages, app } = viewer();
  app.bridge.request();
  const count = messages.length;
  receive({ type: 'update' });
  assert.equal(messages.length, count, 'only one snapshot is in flight');
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 101,
    total: 101,
    retained: 101,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    columns: [],
    events: [{ id: 101, level: 'error', message: 'latest' }],
    page: 0,
    pages: 1,
    matched: 1,
  });
  assert.equal(app.table.events[0].id, 101);
  assert.equal(messages.length, count + 1);
  assert.equal(messages.at(-1)?.type, 'snapshot');
});

test('unchanged snapshot controls preserve their DOM and update when metadata changes', () => {
  const { get, app } = viewer();
  const render = () =>
    (() => {
      app.search.renderSearchState({
        saved: [{ id: 'saved', name: 'Errors', query: 'error', createdAt: 0, lastUsedAt: 0 }],
      });
      app.state.columnFields = ['custom'];
      app.table.renderFieldList();
    })();
  render();
  const search = get('savedSearchList').firstChild;
  const field = get('fieldList').firstChild;
  render();
  assert.equal(get('savedSearchList').firstChild, search);
  assert.equal(get('fieldList').firstChild, field);
  (() => {
    app.search.renderSearchState({ saved: [] });
    app.state.columnFields = ['next'];
    app.table.renderFieldList();
  })();
  assert.notEqual(get('savedSearchList').firstChild, search);
  assert.notEqual(get('fieldList').firstChild, field);
  const unchecked = get('fieldList').firstChild;
  app.table.resetAutomaticColumns();
  app.table.updateColumns(['next'], true);
  assert.notEqual(get('fieldList').firstChild, unchecked);
  assert.equal((get('fieldList').firstChild.firstChild as Element & { checked: boolean }).checked, true);
});

test('disposing a viewer removes host listeners and cancels queued rendering', () => {
  const { app, get, receive, flushFrames } = viewer();
  app.table.scheduleRenderWindow(true);
  const scroll = get('viewport').scrollTop;
  app.dispose();
  flushFrames();
  assert.equal(get('viewport').scrollTop, scroll);
  assert.throws(() => receive({ type: 'update' }), /is not a function/);
});

test('the packaged browser entry starts and renders without a module loader', () => {
  const { app, runtime, get, messages, receive } = viewer();
  app.dispose();
  messages.length = 0;
  runInContext(readFileSync(path.join(__dirname, '../../media/viewer.js'), 'utf8'), runtime);
  assert.equal(messages[0]?.type, 'snapshot');
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 7,
    status: 'Running',
    command: 'smoke',
    running: true,
    total: 1,
    retained: 1,
    discarded: 0,
    bytes: 100,
    maxBytes: 1000,
    truncated: 0,
    columns: [],
    events: [{ id: 7, level: 'info', message: 'Packaged viewer ready' }],
    page: 0,
    pages: 1,
    matched: 1,
  });
  assert.equal(get('status').textContent, 'Running');
  assert.equal(get('logs').querySelector('.message-button')?.textContent, 'Packaged viewer ready');
});

test('the panel entry starts the viewer and reports failures of its own script once, by kind only', () => {
  const { app, runtime, messages } = viewer();
  app.dispose();
  messages.length = 0;
  loadPanel();
  require('./main');
  assert.equal(messages[0]?.type, 'snapshot');
  const { window } = runtime as { window: Element };
  window.listeners.get('error')!({ message: 'boom at token=abc', error: new Error('boom') });
  window.listeners.get('unhandledrejection')!({ reason: new Error('later') });
  const reports = messages.filter((message) => message.type === 'panelError');
  assert.deepEqual(JSON.parse(JSON.stringify(reports)), [{ type: 'panelError' }]);
});

test('Help opens What’s new for unread highlights and the guide after acknowledgement', () => {
  const { get, receive, messages } = viewer();
  receive({ type: 'guideStatus', version: '1.7.0', unread: true });
  get('help').listeners.get('click')!();
  assert.equal(messages.at(-1)?.type, 'showGuide');
  assert.equal(messages.at(-1)?.section, 'whatsNew');
  receive({ type: 'guideStatus', version: '1.7.0', unread: false });
  get('help').listeners.get('click')!();
  assert.equal(messages.at(-1)?.type, 'showGuide');
  assert.equal(messages.at(-1)?.section, 'guide');
});

test('the main sharing button ignores view filters and stops active sharing', () => {
  const { get, messages, receive, app } = viewer();
  app.state.selectedServer = 'api';
  get('server').value = 'api';
  // The run picker is a custom popover; sharing still reads the viewer state
  // independently of the current source/run filters.
  app.state.selectedSession = 'selected-run';
  get('shareAgent').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'shareWithAgent' });
  receive({
    type: 'snapshot',
    generation: 100,
    newest: 100,
    events: [],
    columns: [],
    total: 0,
    retained: 0,
    discarded: 0,
    bytes: 0,
    maxBytes: 10000,
    truncated: 0,
    page: 0,
    pages: 1,
    matched: 0,
    agentSharing: { active: true, scope: 'all', revision: 1, sources: [] },
  });
  assert.equal(get('shareAgent').textContent, 'Stop sharing');
  assert.equal(get('shareAgent').attributes['aria-pressed'], 'true');
  assert.equal(get('shareScope').hidden, false);
  assert.equal(get('shareScope').textContent, 'Sharing all runs');
  assert.match(get('shareScope').title, /existing and new runs/);
  receive({
    type: 'snapshot',
    generation: 100,
    newest: 100,
    events: [],
    columns: [],
    total: 0,
    retained: 0,
    discarded: 0,
    bytes: 0,
    maxBytes: 10000,
    truncated: 0,
    page: 0,
    pages: 1,
    matched: 0,
    agentSharing: { active: true, scope: 'all', revision: 1, sources: [] },
    agentClients: ['Claude Code', 'Codex'],
  });
  assert.equal(get('shareScope').textContent, 'Sharing all runs · read by Claude Code, Codex');
  get('shareAgent').listeners.get('click')!();
  assert.equal(messages.at(-1)?.type, 'stopSharing');
  receive({
    type: 'snapshot',
    generation: 101,
    newest: 100,
    events: [],
    columns: [],
    total: 0,
    retained: 0,
    discarded: 0,
    bytes: 0,
    maxBytes: 10000,
    truncated: 0,
    page: 0,
    pages: 1,
    matched: 0,
    agentSharing: { active: false, revision: 2, sources: [] },
  });
  assert.equal(get('shareAgent').textContent, 'Share with agent');
  assert.equal(get('shareScope').hidden, true);
});

test('the status bar counts matches, pages compactly, and shows memory with its details', () => {
  const { get, messages, receive } = viewer();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 100,
    status: 'Imported 19 events',
    total: 2214,
    retained: 2214,
    discarded: 0,
    bytes: 18 * 1048576,
    maxBytes: 100 * 1048576,
    truncated: 3,
    events: [{ id: 1, message: 'one', level: 'info', timestamp: '12:00' }],
    columns: [],
    page: 1,
    pages: 4,
    matched: 1204,
  });
  assert.equal(get('page').textContent, '1,204 matches');
  assert.equal(get('pageNumber').textContent, '2 / 4');
  assert.equal(get('status').hidden, false, 'news is shown');
  assert.equal(get('status').textContent, 'Imported 19 events');
  assert.equal(get('memoryText').textContent, '18 / 100 MiB');
  assert.equal(get('memoryFill').style.width, '18%');
  const details = get('memoryDetails').children.map((child) => child.textContent);
  assert.deepEqual(details.slice(0, 4), ['Received', '2,214', 'Kept', '2,214']);
  assert.ok(details.includes('Lines cut short') && details.includes('3'));
  get('memorySettings').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'config', setting: 'logline.maxMemoryMb' });
  assert.equal(get('counts').hidden, true, 'memory stays out of the status bar below 80% of the limit');
  get('statusPanel').hidden = true;
  get('statusIcon').listeners.get('click')!({ stopPropagation() {} });
  assert.equal(get('statusPanel').hidden, false, 'the status icon opens the status panel');
  get('statusTroubleshoot').listeners.get('click')!();
  assert.equal(messages.at(-1)?.type, 'showStatus');
  assert.equal(get('mode').hidden, true, 'plain Live is what the Live button says');
});

test('the guide points at a control, opening its menu first, or at its fallback while it is hidden', () => {
  const { get, receive, flushFrames } = viewer();
  get('actionsMenu').append(get('manage'));
  get('actionsMenu').hidden = true;
  const snapshot = (reveal: Record<string, string>) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 100,
      total: 0,
      retained: 0,
      discarded: 0,
      bytes: 0,
      maxBytes: 1,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      reveal,
    });
  snapshot({ target: 'manage' });
  flushFrames();
  assert.equal(get('actionsMenu').hidden, false, 'the menu holding it opens');
  assert.ok(get('manage').classList.contains('reveal-pulse'));
  get('connectionRun').hidden = true;
  snapshot({ target: 'connectionRun', fallback: 'sourceRail' });
  flushFrames();
  assert.equal(get('connectionRun').classList.contains('reveal-pulse'), false);
  assert.ok(get('sourceRail').classList.contains('reveal-pulse'), 'the rail is shown while no connection is selected');
});

test('a first run welcomes, and the tour walks the panel with Next, Back, and Skip', () => {
  const { get, messages, dom, receive, flushFrames } = viewer({}, { firstRun: true });
  assert.equal(get('welcomeDialog').open, true, 'a fresh install is welcomed');
  assert.ok(
    messages.some((message) => message.type === 'onboardingSeen' && message.choice === undefined),
    'seen as soon as it opens, so a rebuilt panel does not open it again',
  );
  get('welcomeTour').listeners.get('click')!();
  assert.equal(get('welcomeDialog').open, false);
  assert.equal(messages.at(-1)?.type, 'onboardingSeen', 'the welcome shows once');
  assert.equal(messages.at(-1)?.choice, 'tour', 'and says which option was chosen');
  const layer = dom.body.children.at(-1)!;
  const card = () => layer.children.at(-1)!;
  const title = () => card().children[1].textContent;
  const buttons = () => card().querySelectorAll('.tour-primary').concat(card().querySelectorAll('.tour-secondary'));
  assert.equal(title(), 'Your sources');
  assert.equal(card().children[0].children[0].textContent, '1 of 7');
  assert.equal(layer.children[0].className, 'tour-spotlight', 'the stop spotlights its control');
  buttons()[0].listeners.get('click')!();
  assert.equal(title(), 'Production, next to local');
  card().querySelectorAll('.tour-secondary')[0].listeners.get('click')!();
  assert.equal(title(), 'Your sources', 'Back returns to the previous stop');
  for (let step = 0; step < 7; step++) card().querySelectorAll('.tour-primary')[0].listeners.get('click')!();
  assert.equal(card().children[0].textContent, 'You’re set');
  card().querySelectorAll('.tour-primary')[0].listeners.get('click')!();
  assert.equal(layer.children.length, 0, 'Done ends the tour');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'tourEnded', finished: true });

  // The tour starts again from the menu, a snapshot (the Command Palette or the guide), and ends with Escape.
  get('takeTour').listeners.get('click')!();
  assert.equal(dom.body.children.at(-1)!.children.at(-1)!.children[1].textContent, 'Your sources');
  dom.listeners.get('keydown')!({ key: 'Escape', preventDefault() {} });
  assert.equal(dom.body.children.at(-1)!.children.length, 0);
  assert.deepEqual(
    JSON.parse(JSON.stringify(messages.at(-1))),
    { type: 'tourEnded', finished: false },
    'Escape skips it',
  );
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 100,
    total: 0,
    retained: 0,
    discarded: 0,
    bytes: 0,
    maxBytes: 1,
    truncated: 0,
    events: [],
    columns: [],
    page: 0,
    pages: 1,
    matched: 0,
    startTour: true,
  });
  flushFrames();
  assert.equal(dom.body.children.at(-1)!.children.at(-1)!.children[1].textContent, 'Your sources');
});

test('a welcome left open shows once: the rebuilt panel points to the tour instead', () => {
  const first = viewer({}, { firstRun: true });
  assert.equal(first.get('welcomeDialog').open, true);
  assert.equal(first.savedStates.at(-1)?.welcomeOpen, true);
  // Switching panel tabs rebuilds the view; the host no longer says it is a first run.
  const rebuilt = viewer(first.savedStates.at(-1)!);
  assert.equal(rebuilt.get('welcomeDialog').open, false);
  assert.equal(rebuilt.get('tourHint').hidden, false);
  assert.ok(rebuilt.messages.some((message) => message.type === 'onboardingSeen' && message.choice === 'dismissed'));
  assert.equal(rebuilt.savedStates.at(-1)?.welcomeOpen, undefined, 'and only once');
  // An answered welcome leaves nothing behind.
  const answered = viewer({}, { firstRun: true });
  answered.get('welcomeTour').listeners.get('click')!();
  assert.equal(answered.savedStates.at(-1)?.welcomeOpen, undefined);
});

test('exploring alone leaves a hint about the tour, and a later window is not welcomed', () => {
  const first = viewer({}, { firstRun: true });
  first.get('welcomeExplore').listeners.get('click')!();
  assert.equal(first.messages.at(-1)?.type, 'onboardingSeen');
  assert.equal(first.get('tourHint').hidden, false);
  first.get('tourHintDismiss').listeners.get('click')!();
  assert.equal(first.get('tourHint').hidden, true);
  const quick = viewer({}, { firstRun: true });
  quick.get('welcomeCapture').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(quick.messages.at(-1))), { type: 'toggleTerminalCapture', enabled: true });
  assert.equal(viewer().get('welcomeDialog').open, false);
});

test('the Share panel sets what agents read, connects an agent, and allows a connection', () => {
  const { get, messages, receive } = viewer();
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const base = {
    type: 'snapshot',
    generation: 100,
    newest: 100,
    events: [],
    columns: [],
    total: 0,
    retained: 0,
    discarded: 0,
    bytes: 0,
    maxBytes: 10000,
    truncated: 0,
    page: 0,
    pages: 1,
    matched: 0,
  };
  receive({
    ...base,
    agentSharing: { active: false, revision: 1, sources: [] },
    agentSetup: { external: true, copilot: true, connected: ['Claude Code'] },
    agentClients: ['Claude Code'],
    connections: [
      {
        id: 'dd',
        sourceId: 'conn:dd',
        label: 'Datadog · prod',
        type: 'datadog',
        mapped: true,
        sql: false,
        watching: [],
        agents: true,
        tailing: false,
      },
    ],
  });
  get('sharePanel').hidden = true;
  get('shareMenuButton').listeners.get('click')!({ stopPropagation() {} });
  assert.equal(get('sharePanel').hidden, false);
  assert.equal(get('shareState').textContent, 'Off');
  assert.equal(get('shareToggle').textContent, 'Start sharing');
  const agents = get('shareAgentList').children;
  const text = (row: Element) =>
    row.children.map((child) => child.textContent || child.children.map((part) => part.textContent).join(' | '));
  assert.deepEqual(text(agents[0]), ['GitHub Copilot | Built in · reads shared logs from agent chat', 'Ready']);
  assert.deepEqual(text(agents[1]), ['Claude Code | Read shared logs in the last few minutes', 'Reading']);
  assert.deepEqual(text(agents[2]), ['Codex | Not set up in this editor yet', 'Connect…']);
  agents[2].children[1].listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'connectAgent', agent: 'codex' });

  assert.equal(get('shareProduction').hidden, false);
  const allow = get('shareConnectionList').children[0].children[1];
  assert.equal(allow.textContent, 'Allowed');
  allow.listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'connectionAgents', connectionId: 'dd', enabled: false });

  get('shareToggle').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'shareWithAgent' });
  const sent = messages.length;
  get('shareScopeRuns').listeners.get('change')!();
  assert.equal(messages.length, sent, 'choosing the scope while not sharing only sets what sharing will share');
  assert.equal(get('shareSpecificRuns').hidden, false);
  get('shareAgent').listeners.get('click')!();
  assert.deepEqual(
    plain(messages.at(-1)),
    { type: 'shareWithAgent', chooseRuns: true },
    'the button shares that scope',
  );

  receive({
    ...base,
    agentSharing: {
      active: true,
      scope: 'selected',
      revision: 2,
      sources: [{ id: 'api', label: 'API', sessions: 2, events: 9, runs: [{}, {}] }],
    },
    agentSetup: { external: false, copilot: false, connected: [] },
  });
  assert.equal(get('shareState').textContent, 'On · 2 runs');
  assert.equal(get('shareToggle').textContent, 'Stop sharing');
  assert.equal(get('shareScopeRuns').checked, true);
  assert.deepEqual(text(get('shareAgentList').children[0]), [
    'GitHub Copilot | Install GitHub Copilot Chat to use it',
    'Not installed',
  ]);
  assert.deepEqual(text(get('shareAgentList').children[1]), [
    'Claude Code | Turn on logline.externalAgents to connect it',
    'Off',
  ]);
  assert.equal(get('shareProduction').hidden, true, 'nothing to allow without a connection');
  get('shareToggle').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'stopSharing' });
  get('statusAction').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'showStatus' });
});

test('More actions holds the data actions, and its keys skip Copy filtered results without a filter', () => {
  const { get, messages, app } = viewer({
    query: '',
    server: '',
    levels: ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'unclassified'],
  });
  get('clear').listeners.get('click')!();
  assert.equal(messages.at(-2)?.type, 'clear', 'Clear logs is a menu item');
  assert.equal(get('copyResults').hidden, true, 'nothing to copy beyond the export without a filter');
  get('actionsMenu').hidden = true;
  get('moreActions').listeners.get('keydown')!({ key: 'ArrowDown', preventDefault() {} });
  get('actionsMenu').listeners.get('keydown')!({ key: 'ArrowDown', preventDefault() {} });
  get('actionsMenu').listeners.get('keydown')!({ key: 'ArrowDown', preventDefault() {} });
  assert.equal(app.search.query(), '');
  assert.notEqual(get('copyResults').focusCalls.length, 1, 'the hidden item is never focused');
  assert.equal(get('export').focusCalls.length, 1, 'Export is the first item shown without a filter');
});

test('views are tabs: one shows at a time, arrow keys move between visible tabs, and the panel remembers its tab', () => {
  const { get, app, messages, savedStates } = viewer(
    {},
    { snapshot: { doctor: { revision: 1, total: 1, findings: [] } } },
  );
  assert.equal(app.views.active(), 'logs');
  assert.equal(get('logsTab').attributes['aria-selected'], 'true');
  assert.equal(get('logsTab').tabIndex, 0);
  assert.equal(get('analyze').tabIndex, -1, 'only the selected tab is in the tab order');
  get('analyze').listeners.get('click')!();
  assert.equal(app.views.active(), 'analysis');
  assert.equal(get('analysisView').hidden, false);
  assert.equal(get('logsView').hidden, true);
  assert.equal(messages.at(-1)?.type, 'analysis');
  assert.equal(savedStates.at(-1)?.view, 'analysis');
  // Analyze follows the filter while it is shown.
  app.search.setQuery('status:500', true);
  assert.deepEqual(
    messages.slice(-2).map((message) => [message.type, message.query]),
    [
      ['snapshot', 'status:500'],
      ['analysis', 'status:500'],
    ],
  );
  // Metrics has no data, so its tab is hidden and the arrow keys pass over it.
  get('metrics').hidden = true;
  get('doctor').hidden = false;
  const key = (tab: string, name: string) => get(tab).listeners.get('keydown')!({ key: name, preventDefault() {} });
  key('analyze', 'ArrowRight');
  assert.equal(app.views.active(), 'traces');
  assert.equal(get('traces').focusCalls.length, 1);
  key('traces', 'ArrowRight');
  assert.equal(app.views.active(), 'doctor', 'Metrics is skipped');
  key('doctor', 'ArrowRight');
  assert.equal(app.views.active(), 'logs', 'the last tab wraps to the first');
  assert.equal(get('doctor').hidden, true, 'the Issues tab hides again once its view is left');
  get('doctor').hidden = false;
  key('logsTab', 'End');
  assert.equal(app.views.active(), 'doctor');
  key('doctor', 'Home');
  assert.equal(app.views.active(), 'logs');
  assert.equal(savedStates.at(-1)?.view, undefined, 'the default tab is not stored');

  const reopened = viewer({ view: 'traces' });
  assert.equal(reopened.app.views.active(), 'traces');
  assert.equal(
    reopened.messages.some((message) => message.type === 'traces'),
    true,
    'the list loads',
  );
  assert.equal(viewer({ view: 'trace' }).app.views.active(), 'logs', 'a single trace is not restored');
  // A tab that appears only with data reopens once the first snapshot shows it.
  const restored = viewer(
    { view: 'aiCalls' },
    { hidden: ['aiCalls'], snapshot: { aiCalls: { calls: 1, revision: 1 } } },
  );
  assert.equal(restored.app.views.active(), 'aiCalls');
  assert.equal(restored.messages.at(-1)?.type, 'aiCalls', 'the list loads');
  const empty = viewer({ view: 'aiCalls' }, { hidden: ['aiCalls'] });
  assert.equal(empty.app.views.active(), 'logs', 'a tab without data falls back to Logs');
  assert.notEqual(empty.savedStates.at(-1)?.view, 'logs', 'and the remembered tab is kept for next time');
});

test('rows show their code link and log doctor finding, with actions, and the Issues tab lists findings', () => {
  const { get, receive, messages, app, flushFrames } = viewer();
  const finding = {
    siteId: 'src/pay.ts\u00004',
    code: 'secret',
    severity: 'warning',
    message: 'Logged a bearer token.',
    file: 'src/pay.ts',
    line: 4,
  };
  assert.equal(get('doctor').hidden, true, 'no Issues tab while log doctor is off');
  assert.equal(get('rowHint').hidden, false, 'first-run tip explains opening events');
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 101,
    status: 'Running',
    command: 'node server',
    running: true,
    total: 101,
    retained: 101,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    truncated: 0,
    events: [
      {
        id: 43,
        message: 'charged card',
        level: 'info',
        timestamp: '12:01',
        stream: 'stdout',
        site: true,
        finding: { severity: 'warning', message: finding.message },
      },
    ],
    columns: [],
    page: 0,
    pages: 1,
    matched: 1,
    doctor: { revision: 3, findings: [finding], total: 1 },
  });
  const row = get('logs')
    .querySelectorAll('.event-row')
    .find((item) => String(item.dataset.id) === '43')!;
  const site = row.querySelector('.row-site-button')!;
  const badge = row.querySelector('.row-finding-button')!;
  assert.equal(
    row.querySelector('.message-button')!.title,
    '',
    'no tooltip repeats the message; clicking the row shows it',
  );
  assert.match(badge.title, /Log doctor: Logged a bearer token/);
  const click = (target: Element, selector: string) =>
    get('logs').listeners.get('click')!({
      target: { closest: (wanted: string) => (wanted === selector ? target : undefined) },
    });
  click(site, '.row-icon, .row-action');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'openLogSite', id: 43 });
  const slot = row.querySelector('.row-quick')!;
  assert.equal(slot.children.length, 0, 'quick actions are not built until the row is hovered');
  get('logs').listeners.get('pointerover')!({ target: { closest: () => row } });
  assert.deepEqual(
    slot.children.map((button) => button.className.split(' ').at(-1)),
    ['row-context-button', 'row-break-button'],
  );
  get('logs').listeners.get('pointerover')!({ target: { closest: () => row } });
  assert.equal(slot.children.length, 2, 'hovering again does not add more');
  click(slot.children[1], '.row-icon, .row-action');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'breakOnEvent', id: 43 });
  app.table.invalidateRows();
  app.table.renderWindow();
  const rebuilt = get('logs')
    .querySelectorAll('.event-row')
    .find((item) => String(item.dataset.id) === '43')!;
  assert.notEqual(rebuilt, row);
  assert.equal(
    rebuilt.querySelector('.row-quick')!.children.length,
    2,
    "a re-render under a still pointer keeps the hovered row's actions",
  );
  click(badge, '.row-icon, .row-action');
  assert.deepEqual(
    JSON.parse(JSON.stringify(messages.at(-1))),
    { type: 'details', id: 43 },
    'the badge opens the event in the inspector, where the finding is explained',
  );
  assert.equal(get('rowHint').hidden, true, 'opening an event dismisses the tip');
  assert.equal(get('inspector').hidden, false);
  receive({
    type: 'details',
    id: 43,
    text: 'raw',
    target: 'main',
    exceptions: [],
    site: 'src/pay.ts:4',
    findings: [finding],
  });
  assert.match(
    get('inspectorBody').querySelector('.event-finding')!.className,
    /severity-warning/,
    'the open event explains the finding',
  );

  assert.equal(get('doctor').hidden, true, 'the Issues tab shows only while its view is open');
  assert.equal(get('issuesChip').hidden, false);
  assert.equal(get('doctorCount').textContent, '1 issue');
  assert.match(get('issuesChip').className, /has-warnings/);
  const item = get('doctorList').querySelectorAll('.doctor-item')[0];
  assert.equal(item.querySelector('.doctor-location')!.textContent, 'pay.ts:4');
  const fix = item.querySelectorAll('.doctor-action').find((button) => button.textContent === 'Fix…')!;
  // As in the page, the list sits inside the Issues view.
  get('doctorView').append(get('doctorList'));
  get('issuesChip').listeners.get('click')!();
  assert.equal(app.views.active(), 'doctor');
  assert.equal(get('doctor').hidden, false);
  assert.equal(get('doctorView').hidden, false);
  get('doctorView').listeners.get('click')!({
    target: { closest: (wanted: string) => (wanted === '[data-doctor-action]' ? fix : undefined) },
  });
  assert.equal(app.views.active(), 'doctor', 'a fix opens the editor and leaves the tab in place');
  const showEvents = item.querySelectorAll('.doctor-action').find((button) => button.textContent === 'Show events')!;
  get('doctorView').listeners.get('click')!({
    target: { closest: (wanted: string) => (wanted === '[data-doctor-action]' ? showEvents : undefined) },
  });
  assert.equal(messages.at(-1)!.action, 'showEvents');
  assert.equal(app.views.active(), 'logs', 'the events it filters to come into view');
  // A thumbs up or down says whether this kind of finding helps, then thanks instead of asking again.
  const vote = item.querySelectorAll('.doctor-vote').find((button) => button.dataset.doctorFeedback === 'false')!;
  get('doctorView').listeners.get('click')!({
    target: { closest: (wanted: string) => (wanted === '[data-doctor-feedback]' ? vote : undefined) },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: 'doctorFeedback',
    code: 'secret',
    helpful: false,
  });
  assert.equal(item.querySelectorAll('.doctor-vote').length, 0);
  assert.equal(item.querySelector('.doctor-thanks')!.textContent, 'Thanks');
  app.bridge.pending = false;
  app.bridge.request(true);
  assert.equal(messages.at(-1)!.doctorRevision, 3, 'the host can skip a list the view already has');
  // The guide can point into the Issues view though its tab is hidden until then.
  Object.assign(get('doctorView'), { id: 'doctorView' }).classList.add('view-panel');
  assert.equal(get('doctor').hidden, true);
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 102,
    status: 'Running',
    command: 'node server',
    running: true,
    total: 102,
    retained: 102,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    truncated: 0,
    events: [],
    columns: [],
    page: 0,
    pages: 1,
    matched: 0,
    doctor: { revision: 3, total: 1 },
    reveal: { target: 'doctorView' },
  });
  flushFrames();
  assert.equal(app.views.active(), 'doctor');
  assert.ok(get('doctorView').classList.contains('reveal-pulse'));
  assert.equal(
    get('doctorList').querySelectorAll('.doctor-item').length,
    1,
    'a snapshot without the list keeps the one shown',
  );
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 103,
    status: 'Running',
    command: 'node server',
    running: true,
    total: 103,
    retained: 103,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    truncated: 0,
    events: [],
    columns: [],
    page: 0,
    pages: 1,
    matched: 0,
    doctor: { revision: 4, total: 0, findings: [] },
  });
  assert.equal(get('issuesChip').hidden, true, 'with nothing found the chip is hidden');
  assert.match(get('issuesChip').className, /is-clear/);
  assert.equal(get('doctorCount').hidden, true);
  assert.match(get('doctorList').querySelector('.popover-empty')!.textContent, /No problems found so far/);
  get('doctorView').listeners.get('click')!({
    target: { closest: (wanted: string) => (wanted === '[data-doctor-action]' ? fix : undefined) },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: 'doctorAction',
    action: 'fix',
    siteId: finding.siteId,
  });
});

test('a leak in output no statement accounts for names its source and opens an example locally', () => {
  const { get, receive, messages } = viewer();
  const finding = {
    code: 'secret',
    severity: 'warning',
    message: 'Vendor SDK logged a JSON Web Token.',
    source: 'Vendor SDK',
    eventId: 77,
  };
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 101,
    status: 'Running',
    command: 'node server',
    running: true,
    total: 101,
    retained: 101,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    truncated: 0,
    events: [],
    columns: [],
    page: 0,
    pages: 1,
    matched: 0,
    doctor: { revision: 1, findings: [finding], total: 1 },
  });
  const item = get('doctorList').querySelectorAll('.doctor-item')[0];
  assert.equal(item.querySelector('.doctor-source')!.textContent, 'Vendor SDK');
  assert.equal(
    item.querySelectorAll('.doctor-action').length - item.querySelectorAll('.doctor-vote').length,
    1,
    'nothing to open or fix in the editor',
  );
  assert.equal(item.querySelectorAll('.doctor-vote').length, 2, 'it can still be voted on');
  const example = item.querySelector('.doctor-action')!;
  assert.equal(example.dataset.doctorAction, 'example');
  const sent = messages.length;
  get('doctorView').listeners.get('click')!({
    target: { closest: (wanted: string) => (wanted === '[data-doctor-action]' ? example : undefined) },
  });
  assert.equal(get('contextDialog').open, true);
  assert.deepEqual(
    messages.slice(sent).map((message) => [message.type, message.id]),
    [['context', 77]],
  );
});

test('an OpenTelemetry convention finding names its service and opens a trace that shows it', () => {
  const { get, app, dom, receive, messages } = viewer();
  const finding = {
    code: 'span-name-ids',
    severity: 'warning',
    message: 'Names 4 spans with ids in them.',
    source: 'api',
    traceId: 'abc123',
  };
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 1,
    status: 'Running',
    command: '',
    running: true,
    total: 0,
    retained: 0,
    discarded: 0,
    bytes: 0,
    maxBytes: 1,
    truncated: 0,
    events: [],
    columns: [],
    page: 0,
    pages: 1,
    matched: 0,
    doctor: { revision: 1, findings: [finding], total: 1 },
  });
  assert.match(
    get('doctorList').querySelectorAll('.doctor-group')[0].children[0].textContent,
    /OpenTelemetry conventions · 1/,
  );
  const item = get('doctorList').querySelectorAll('.doctor-item')[0];
  assert.equal(item.querySelector('.doctor-source')!.textContent, 'api');
  const trace = item.querySelector('.doctor-action')!;
  assert.equal(trace.textContent, 'Show trace');
  get('doctorView').listeners.get('click')!({
    target: { closest: (wanted: string) => (wanted === '[data-doctor-action]' ? trace : undefined) },
  });
  assert.equal(app.views.active(), 'traces', 'the trace opens in the Traces tab');
  assert.equal(dom.body.dataset.inspector, 'trace');
  assert.equal(get('inspectorTitle').textContent, 'Trace abc123');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'trace', traceId: 'abc123' });
});

test('Got it hides the first-run tip for good', () => {
  const { get, receive, savedStates } = viewer();
  assert.equal(get('rowHint').hidden, false);
  get('rowHintDismiss').listeners.get('click')!();
  assert.equal(get('rowHint').hidden, true);
  assert.equal(savedStates.at(-1)!.rowHintDismissed, true);
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 101,
    status: 'Running',
    command: 'node server',
    running: true,
    total: 101,
    retained: 101,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    truncated: 0,
    events: [{ id: 44, message: 'later', level: 'info', timestamp: '12:02', stream: 'stdout' }],
    columns: [],
    page: 0,
    pages: 1,
    matched: 1,
  });
  assert.equal(get('rowHint').hidden, true, 'later snapshots keep it hidden');
});

test('live rows hold while the pointer is over them and catch up when it leaves', () => {
  const { get, receive } = viewer();
  const ids = () =>
    get('logs')
      .querySelectorAll('.event-row')
      .map((row) => Number(row.dataset.id));
  assert.deepEqual(ids(), [42]);
  get('viewport').listeners.get('pointerenter')!();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 101,
    status: 'Running',
    command: 'node server',
    running: true,
    total: 101,
    retained: 101,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    truncated: 0,
    events: [
      { id: 42, message: 'timeout', level: 'error', timestamp: '12:00', stream: 'stderr' },
      { id: 43, message: 'next', level: 'info', timestamp: '12:01', stream: 'stdout' },
    ],
    columns: [],
    page: 0,
    pages: 2,
    matched: 101,
  });
  assert.deepEqual(ids(), [42], 'rows do not move under the pointer');
  assert.match(get('mode').textContent, /held while you point at the table/);
  get('viewport').listeners.get('pointerleave')!();
  assert.deepEqual(ids(), [43, 42], 'the newest row is on top');
  assert.equal(get('mode').textContent, 'Live · newest 1,000');
});

test('a changed filter shows its results at once while the pointer is over the rows', () => {
  const { get, receive } = viewer();
  const ids = () =>
    get('logs')
      .querySelectorAll('.event-row')
      .map((row) => Number(row.dataset.id));
  const snapshot = (events: number[]) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 101,
      status: 'Running',
      command: 'node server',
      running: true,
      total: 101,
      retained: 101,
      discarded: 0,
      bytes: 1000,
      maxBytes: 10000,
      truncated: 0,
      events: events.map((id) => ({ id, message: 'tool', level: 'info', timestamp: '12:01', stream: 'stdout' })),
      columns: [],
      page: 0,
      pages: 1,
      matched: events.length,
    });
  get('viewport').listeners.get('pointermove')!();
  get('search').value = 'action:tool';
  get('search').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  snapshot([40, 41]);
  assert.deepEqual(ids(), [41, 40], 'the filter answers without waiting for the pointer to rest');
  get('viewport').listeners.get('pointermove')!();
  snapshot([40, 41, 43]);
  assert.deepEqual(ids(), [41, 40], 'new rows of the same filter still hold under the pointer');
});

test('a pointer resting on the table stops holding live rows after two seconds', () => {
  const { get, receive, runtime, timers } = viewer();
  let now = 1_000_000;
  runInContext('Date.now = () => globalThis.fakeNow()', runtime);
  (runtime as Record<string, unknown>).fakeNow = () => now;
  const ids = () =>
    get('logs')
      .querySelectorAll('.event-row')
      .map((row) => Number(row.dataset.id));
  const snapshot = (extra: number[]) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 101,
      status: 'Running',
      command: 'node server',
      running: true,
      total: 101,
      retained: 101,
      discarded: 0,
      bytes: 1000,
      maxBytes: 10000,
      truncated: 0,
      events: [
        { id: 42, message: 'timeout', level: 'error', timestamp: '12:00', stream: 'stderr' },
        ...extra.map((id) => ({ id, message: 'next', level: 'info', timestamp: '12:01', stream: 'stdout' })),
      ],
      columns: [],
      page: 0,
      pages: 2,
      matched: 101,
    });
  const runTimers = () => {
    // Copy: timers are deleted while running.
    for (const [id, callback] of Array.from(timers)) {
      timers.delete(id);
      callback();
    }
  };
  get('viewport').listeners.get('pointermove')!();
  snapshot([43]);
  assert.deepEqual(ids(), [42], 'held while the pointer moves');
  now += 1500;
  get('viewport').listeners.get('pointermove')!();
  now += 1500;
  runTimers();
  assert.deepEqual(ids(), [42], 'still held: the pointer moved 1.5 seconds ago');
  now += 600;
  runTimers();
  assert.deepEqual(ids(), [43, 42], 'released after two seconds without movement');
  snapshot([43, 44]);
  assert.deepEqual(ids(), [44, 43, 42], 'a resting pointer no longer holds new rows');
});

test('an open event explains log doctor findings on its statement', () => {
  const { renderDetails } = viewer();
  const details = renderDetails(42, 'raw', [], {
    site: 'src/pay.ts:4',
    findings: [
      {
        siteId: 's',
        code: 'secret',
        severity: 'warning',
        message: 'Logged a bearer token.',
        file: 'src/pay.ts',
        line: 4,
      },
    ],
  });
  const banner = details.querySelector('.event-finding')!;
  assert.match(banner.className, /severity-warning/);
  assert.deepEqual(
    banner
      .querySelectorAll('.doctor-action')
      .map((button) => [button.textContent, button.dataset.doctorAction, button.dataset.siteId]),
    [
      ['Fix…', 'fix', 's'],
      ['Show events', 'showEvents', 's'],
    ],
  );
  assert.equal(renderDetails(42, 'raw', []).querySelector('.event-finding'), undefined);
});

test('the inspector links the event to its log statement and the trace', () => {
  const { get, app, dom, renderDetails, messages, receive } = viewer();
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  receive({ type: 'details', id: 42, text: 'raw', exceptions: [], site: 'src/auth.ts:18', traceId: 'abc123' });
  const details = get('inspectorBody').querySelector('.event-details')!;
  const site = details.querySelector('.log-site-button')!;
  const trace = details.querySelector('.trace-button')!;
  assert.equal(site.querySelector('.event-action-label')!.textContent, 'Open code · auth.ts:18');
  assert.match(site.title, /src\/auth\.ts:18/);
  assert.equal(trace.dataset.traceId, 'abc123');
  const click = (target: Element, selector: string) =>
    get('inspectorBody').listeners.get('click')!(clickOn(selector, target));
  click(site, '.log-site-button');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'openLogSite', id: 42 });
  click(trace, '.trace-button');
  assert.equal(app.views.active(), 'traces', 'the trace opens in the Traces tab');
  assert.equal(dom.body.dataset.inspector, 'trace', 'the trace replaces the event in the inspector');
  assert.equal(app.state.selected, undefined, 'the event is no longer selected');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'trace', traceId: 'abc123' });
  // Actions that do not apply stay visible, explain why, and do nothing when clicked.
  const plain = renderDetails(43, 'raw', []);
  const unavailable = plain.querySelector('.trace-button')!;
  assert.match(String(unavailable.dataset.unavailable), /No trace id/);
  assert.equal(unavailable.attributes['aria-disabled'], 'true');
  assert.match(String(plain.querySelector('.log-site-button')!.dataset.unavailable), /No code location/);
  const sent = messages.length;
  get('inspectorBody').listeners.get('click')!(clickOn('.event-action', plain.querySelector('.log-site-button')));
  assert.equal(messages.length, sent);
  assert.equal(dom.body.dataset.inspector, 'trace', 'unchanged');
  assert.match(
    String(renderDetails(44, undefined, []).querySelector('.trace-button')!.dataset.unavailable),
    /Checking/,
    'unknown while details load',
  );
});

test('a JSON error shows the crash that followed it, and the crash links back', () => {
  const { renderDetails } = viewer();
  const exceptions = [
    {
      title: 'Exception',
      lines: [
        { text: 'TypeError: x' },
        { text: '    at f (/srv/a.js:3:7)', source: { file: '/srv/a.js', line: 3, column: 7 } },
      ],
    },
  ];
  const error = renderDetails(42, '{"level":"error"}', [], { crash: { id: 43, message: 'TypeError: x', exceptions } });
  const note = error.querySelector('.event-attachment')!;
  assert.equal(note.children[1].children[0].textContent, 'A crash followed this error: ');
  assert.equal(note.querySelector('.context-button')!.dataset.id, '43');
  // Frames open from the crash event, which owns them.
  const frame = error.querySelector('.source-link')!;
  assert.deepEqual([frame.dataset.id, frame.dataset.block, frame.dataset.line], ['43', '0', '1']);
  const crash = renderDetails(43, 'TypeError: x', exceptions, { attachedTo: { id: 42, message: 'checkout failed' } });
  const back = crash.querySelector('.event-attachment')!;
  assert.equal(back.children[1].children[0].textContent, 'This crash followed a JSON error: ');
  assert.equal(back.querySelector('.context-button')!.dataset.id, '42');
});

test('an open JSON error shows its crash in the inspector, and the crash row links back', () => {
  const { get, receive, messages } = viewer();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 2,
    status: 'Running',
    command: 'npm run dev',
    running: true,
    total: 2,
    retained: 2,
    discarded: 0,
    bytes: 100,
    maxBytes: 10000,
    truncated: 0,
    events: [
      { id: 1, message: 'checkout failed', level: 'error', timestamp: '12:01', stream: 'terminal' },
      { id: 2, message: 'TypeError: x', level: 'error', timestamp: '12:01', stream: 'terminal', attachedTo: 1 },
    ],
    columns: [],
    page: 0,
    pages: 1,
    matched: 2,
  });
  const rows = get('logs').querySelectorAll('.event-row');
  const crashRow = rows.find((item) => String(item.dataset.id) === '2')!;
  const back = crashRow.querySelector('.row-attached-button')!;
  assert.equal(back.dataset.id, '1');
  get('logs').listeners.get('click')!({
    target: { closest: (wanted: string) => (wanted === '.row-icon, .row-action' ? back : undefined) },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'context', id: 1 });
  const errorRow = rows.find((item) => String(item.dataset.id) === '1')!;
  get('logs').listeners.get('click')!({
    target: {
      closest: (wanted: string) =>
        wanted === '.message-button' ? errorRow.querySelector('.message-button') : undefined,
    },
  });
  const exceptions = [
    {
      title: 'Exception',
      lines: [
        { text: 'TypeError: x' },
        { text: '    at f (/srv/a.js:3:7)', source: { file: '/srv/a.js', line: 3, column: 7 } },
      ],
    },
  ];
  receive({
    type: 'details',
    id: 1,
    text: '{"level":"error"}',
    target: 'main',
    exceptions: [],
    crash: { id: 2, message: 'TypeError: x', exceptions },
  });
  assert.equal(
    get('inspectorBody').querySelector('.event-attachment')?.querySelector('.context-button')?.dataset.id,
    '2',
  );
  assert.equal(get('inspectorBody').querySelector('.source-link')?.dataset.id, '2');
});

test('the trace waterfall renders in the inspector with logs, and opens their context', () => {
  const { get, app, receive, messages } = viewer();
  app.traceView.show('ABC123');
  assert.equal(get('traceStatus').textContent, 'Loading…');
  assert.equal(get('inspectorBody').children[0], get('traceView'), 'the waterfall is the inspector body');
  const span = (spanId: string, depth: number, extra: Record<string, unknown> = {}) => ({
    spanId,
    name: `op ${spanId}`,
    service: 'api',
    kind: 'server',
    offsetMs: depth * 10,
    durationMs: 40,
    selfMs: 40 - depth * 25,
    depth,
    error: false,
    critical: depth === 0,
    attributes: { 'http.route': '/x' },
    events: [],
    ...extra,
  });
  receive({
    type: 'trace',
    trace: { traceId: 'other', spans: [], logs: [], services: [], durationMs: 0, errors: 0, omitted: 0, hotspots: [] },
  });
  assert.equal(get('traceStatus').textContent, 'Loading…', 'responses for another trace are ignored');
  receive({
    type: 'trace',
    trace: {
      traceId: 'abc123',
      durationMs: 50,
      services: ['api', 'db'],
      errors: 1,
      omitted: 0,
      hotspots: [
        { service: 'api', name: 'op a', count: 1, selfMs: 40, share: 0.727, errors: 0 },
        { service: 'db', name: 'op b', count: 1, selfMs: 15, share: 0.273, errors: 1 },
      ],
      spans: [span('a', 0), span('b', 1, { error: true, service: 'db', statusMessage: 'timeout' })],
      logs: [
        { id: 7, level: 'warn', message: 'slow query', offsetMs: 12, spanId: 'b', server: 'OTel · db' },
        { id: 8, level: 'info', message: 'stdout line', offsetMs: 30 },
      ],
    },
  });
  assert.match(get('traceStatus').textContent, /^2 services · 2 spans · 50 ms · 1 error · 2 logs/);
  const rows = get('traceRows').children;
  assert.deepEqual(
    rows.map((row) => row.className),
    ['trace-span trace-critical', 'trace-span trace-error', 'trace-log', 'trace-section', 'trace-log'],
  );
  assert.equal(rows[1].children[0].children[0].textContent, '⚠ op b');
  assert.equal(rows[1].children[2].children[0].children[0].style.left, '20%');
  assert.equal(rows[1].children[2].children[0].children[0].style.width, '80%');
  assert.equal(rows[1].children[0].title, "op b (server). Show this span's attributes and events.");
  assert.deepEqual(
    [rows[0].children[4].textContent, rows[1].children[4].textContent],
    ['40 ms', '15 ms'],
    'self time excludes children',
  );
  assert.equal(rows[2].children.length, 5, 'log rows keep the column count');

  // Hotspots rank operations by self time and lead to their span.
  assert.equal(get('traceHotspots').hidden, false);
  const hotspots = get('traceHotspotList').children.map((item) => item.children[0]);
  assert.deepEqual(
    hotspots.map((button) => button.children[2].textContent),
    ['40 ms · 73%', '15 ms · 27%'],
  );
  assert.equal(hotspots[1].className, 'trace-hotspot trace-hotspot-error');
  assert.equal(hotspots[1].children[1].children[0].style.width, '37.5%');
  get('traceHotspotList').listeners.get('click')!({ target: { closest: () => hotspots[1] } });
  // The hotspot opens the span it leads to, so the waterfall is drawn again with its details under it.
  const opened = get('traceRows').children;
  assert.deepEqual(
    opened.map((row) => row.className),
    [
      'trace-span trace-critical',
      'trace-span trace-error selected trace-flash',
      'trace-detail',
      'trace-log',
      'trace-section',
      'trace-log',
    ],
  );
  assert.equal(opened[1].scrollIntoViewCalls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'span', traceId: 'abc123', spanId: 'b' });
  assert.match(opened[2].querySelector('.trace-detail-error')!.textContent, /^Error: timeout$/);
  const log = opened[3].children[0].children[0];
  get('traceRows').listeners.get('click')!({
    target: { closest: (selector: string) => (selector === '.trace-log-button' ? log : undefined) },
  });
  assert.equal(get('contextDialog').open, true);
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'context', id: 7 });
});

test('a trace without spans explains how to collect them, and Filter logs by trace applies a query', () => {
  const { get, app, receive, messages } = viewer();
  app.traceView.show('abc123');
  receive({
    type: 'trace',
    trace: { traceId: 'abc123', durationMs: 0, services: [], errors: 0, omitted: 0, hotspots: [], spans: [], logs: [] },
  });
  assert.equal(get('traceHotspots').hidden, true);
  assert.match(get('traceStatus').textContent, /Start the OpenTelemetry receiver/);
  get('traceFilter').listeners.get('click')!();
  assert.equal(get('inspector').hidden, true, 'leaving the Traces tab closes the waterfall');
  assert.equal(app.views.active(), 'logs');
  assert.equal(app.search.query(), 'traceId:abc123');
  assert.equal(messages.at(-1)?.type, 'snapshot');
});

test('the Traces list shows recent requests and opens a waterfall in the inspector beside it', () => {
  const { get, app, dom, receive, messages } = viewer();
  get('traces').listeners.get('click')!();
  assert.equal(app.views.active(), 'traces');
  assert.equal(get('tracesView').hidden, false);
  assert.equal(get('logsView').hidden, true, 'the list replaces the table');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'traces' });
  receive({
    type: 'traces',
    traces: [
      {
        traceId: 'f1',
        name: 'POST /checkout',
        service: 'api',
        services: ['api', 'payments'],
        startMs: 1000,
        durationMs: 120,
        spans: 3,
        logs: 4,
        errors: 1,
      },
      {
        traceId: 'f2',
        name: 'GET /health',
        service: 'api',
        services: ['api'],
        startMs: 900,
        durationMs: 4,
        spans: 1,
        logs: 0,
        errors: 0,
      },
      {
        traceId: 'f3',
        name: 'job started',
        service: 'worker',
        services: ['worker'],
        startMs: 800,
        durationMs: 30,
        spans: 0,
        logs: 2,
        errors: 0,
      },
    ],
  });
  assert.match(get('tracesStatus').textContent, /^3 recent traces · 1 with errors · 1 from logs only/);
  assert.equal(get('tracesStartReceiver').hidden, true);
  assert.deepEqual(
    get('tracesRows').children.map((row) => row.dataset.traceId),
    ['f1', 'f2', 'f3'],
  );
  assert.equal(get('tracesRows').children[0].className, 'traces-row trace-error');
  // The rail lists each service with its traces, and the filters.
  const railButton = (key: string) =>
    get('tabRailList')
      .children.map((child) => child.children[0])
      .find((button) => button?.dataset.railKey === key)!;
  assert.equal(get('tabRailTitle').textContent, 'Services');
  assert.equal(railButton('service:api').attributes['aria-pressed'], 'true');
  railButton('service:api').listeners.get('click')!();
  assert.deepEqual(
    get('tracesRows').children.map((row) => row.dataset.traceId),
    ['f1', 'f3'],
    'a trace through another service stays',
  );
  railButton('service:api').listeners.get('click')!();
  railButton('errors').listeners.get('click')!();
  assert.deepEqual(
    get('tracesRows').children.map((row) => row.dataset.traceId),
    ['f1'],
  );
  const row = get('tracesRows').children[0];
  get('tracesRows').listeners.get('click')!({ target: { closest: () => row } });
  assert.equal(get('tracesView').hidden, false, 'the list stays beside the waterfall');
  assert.equal(dom.body.dataset.inspector, 'trace');
  assert.equal(get('inspector').hidden, false);
  assert.equal(get('traces').attributes['aria-selected'], 'true', 'a trace belongs to the Traces tab');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'trace', traceId: 'f1' });
  get('inspectorClose').listeners.get('click')!();
  assert.equal(get('tracesView').hidden, false);
  assert.equal(get('inspector').hidden, true);
  railButton('errors').listeners.get('click')!();
  app.traceView.show('abc');
  assert.equal(get('inspector').hidden, false, 'a trace opened from elsewhere also opens in the Traces tab');
  get('inspectorClose').listeners.get('click')!();
  receive({ type: 'traces', traces: [] });
  assert.match(get('tracesStatus').textContent, /No traces yet. Start the OpenTelemetry receiver/);
  assert.equal(get('tracesStartReceiver').hidden, false);
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 100,
    status: 'Running',
    command: '',
    running: false,
    total: 0,
    retained: 0,
    discarded: 0,
    bytes: 0,
    maxBytes: 1,
    truncated: 0,
    events: [],
    columns: [],
    page: 0,
    pages: 1,
    matched: 0,
    otlp: { running: true, endpoint: 'http://127.0.0.1:4318' },
  });
  assert.equal(get('tracesStartReceiver').hidden, true, 'a running receiver is not offered again');
  assert.match(get('tracesStatus').textContent, /listening on http:\/\/127\.0\.0\.1:4318/);
});

test('snapshots apply editor requests once and reflect the OpenTelemetry receiver', () => {
  const { get, app, receive, messages } = viewer();
  const snapshot = (extra: Record<string, unknown>) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 100,
      status: 'Running',
      command: '',
      running: false,
      total: 0,
      retained: 0,
      discarded: 0,
      bytes: 0,
      maxBytes: 1,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      ...extra,
    });
  snapshot({
    applyQuery: 'message:/user.*logged\\s+in/',
    otlp: { running: true, endpoint: 'http://127.0.0.1:4318' },
    traceCount: 12,
    status: 'OpenTelemetry receiver on http://127.0.0.1:4318',
  });
  assert.equal(app.search.query(), 'message:/user.*logged\\s+in/');
  assert.equal(get('otlpStatus').hidden, false, 'the chip shows while the receiver runs');
  assert.equal(get('otlpStatus').textContent, 'OpenTelemetry 127.0.0.1:4318');
  assert.equal(get('otlpStatus').attributes['aria-pressed'], 'true');
  assert.equal(get('status').textContent, 'Ready', 'the chip replaces the receiver status text');
  assert.equal(get('status').hidden, true, 'a steady state is not news');
  assert.match(get('traces').title, /12 traces/);
  get('otlpStatus').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'toggleOtlp', enabled: false });
  snapshot({ openTrace: 'abc123', otlp: { running: false } });
  assert.equal(app.views.active(), 'traces');
  assert.equal(get('inspectorTitle').textContent, 'Trace abc123');
  assert.equal(get('inspector').hidden, false);
  assert.equal(get('otlpStatus').textContent, 'OpenTelemetry off');
  assert.equal(get('otlpStatus').attributes['aria-pressed'], 'false');
  assert.equal(get('otlpStatus').hidden, true, 'the chip hides once the receiver stops without an error');
  get('otlpStatus').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'toggleOtlp', enabled: true });
});

test('the AI calls tab lists calls with totals and opens a conversation with its tool results', () => {
  const { get, app, dom, receive, messages } = viewer();
  const snapshot = (extra: Record<string, unknown>) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 100,
      status: 'Running',
      command: '',
      running: false,
      total: 0,
      retained: 0,
      discarded: 0,
      bytes: 0,
      maxBytes: 1,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      ...extra,
    });
  snapshot({});
  assert.equal(get('aiCalls').hidden, true, 'no tab before any GenAI span arrives');
  // While the receiver runs, the tab is there to be found, and says how to send calls.
  snapshot({ otlp: { running: true, endpoint: 'http://127.0.0.1:4318' } });
  assert.equal(get('aiCalls').hidden, false);
  assert.equal(get('metrics').hidden, false, 'Metrics too');
  get('aiCalls').listeners.get('click')!();
  receive({
    type: 'aiCalls',
    aiCalls: {
      calls: [],
      total: 0,
      modelCalls: 0,
      toolCalls: 0,
      agentRuns: 0,
      errors: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      models: [],
      tools: [],
    },
  });
  assert.match(get('aiCallsStatus').textContent, /^No AI calls yet\. .* to http:\/\/127\.0\.0\.1:4318\.$/);
  assert.equal(get('aiCallsControls').hidden, true, 'filters wait for calls to filter');
  assert.equal(get('aiCallsTable').hidden, true);
  snapshot({});
  assert.equal(app.views.active(), 'logs', 'stopping the receiver with no calls leaves the tab');
  snapshot({ aiCalls: { calls: 3, revision: 1 } });
  assert.equal(get('aiCalls').hidden, false);
  assert.match(get('aiCalls').title, /3/);
  get('aiCalls').listeners.get('click')!();
  assert.equal(app.views.active(), 'aiCalls');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'aiCalls' });
  const call = (extra: Record<string, unknown>) => ({
    traceId: 't1',
    kind: 'model',
    operation: 'chat',
    name: 'chat gpt-4o',
    service: 'agent',
    startMs: 0,
    durationMs: 1200,
    error: false,
    hasContent: true,
    ...extra,
  });
  receive({
    type: 'aiCalls',
    aiCalls: {
      calls: [
        call({ spanId: 's3', model: 'gpt-4o', inputTokens: 40, outputTokens: 4096, finishReasons: ['length'] }),
        call({ spanId: 's2', kind: 'tool', operation: 'execute_tool', tool: 'get_weather', durationMs: 180 }),
        call({ spanId: 's1', model: 'gpt-4o', inputTokens: 1204, outputTokens: 86, error: true, errorMessage: '429' }),
      ],
      total: 3,
      modelCalls: 2,
      toolCalls: 1,
      agentRuns: 0,
      errors: 1,
      inputTokens: 1244,
      outputTokens: 4182,
      cachedTokens: 622,
      p50Ms: 1200,
      p95Ms: 1200,
      models: [
        {
          model: 'gpt-4o',
          provider: 'openai',
          calls: 2,
          errors: 1,
          inputTokens: 1244,
          outputTokens: 4182,
          cachedTokens: 622,
          p50Ms: 1200,
          p95Ms: 1200,
        },
      ],
      tools: [{ tool: 'get_weather', calls: 1, errors: 0, p95Ms: 180 }],
    },
  });
  assert.match(get('aiCallsStatus').textContent, /^3 AI calls · 1 failed/);
  assert.deepEqual(
    get('aiCallsTiles').children.map((tile) => tile.children.map((part) => part.textContent)),
    [
      ['Model calls', '2', '1 failed'],
      ['Tokens', '1,244 → 4,182', '50% of input cached'],
      ['Latency', 'p50 1.20 s', 'p95 1.20 s'],
      ['Tool calls', '1'],
    ],
  );
  const rows = () => get('aiCallRows').children;
  assert.deepEqual(
    rows().map((row) => row.children[1].textContent),
    ['◆ chat gpt-4o', '⚙ tool get_weather', '◆ chat gpt-4o'],
  );
  assert.equal(rows()[0].children[3].textContent, '40 → 4,096');
  assert.match(rows()[0].children[5].className, /ai-cut-short/, 'a response cut off by its limit stands out');
  assert.match(rows()[2].className, /trace-error/);
  const railButton = (key: string) =>
    get('tabRailList')
      .children.map((child) => child.children[0])
      .find((button) => button?.dataset.railKey === key)!;
  railButton('kind:tool').listeners.get('click')!();
  assert.equal(rows().length, 1);
  railButton('kind:tool').listeners.get('click')!();
  railButton('errors').listeners.get('click')!();
  assert.deepEqual(
    rows().map((row) => row.dataset.spanId),
    ['s1'],
  );
  railButton('errors').listeners.get('click')!();
  railButton('model:gpt-4o').listeners.get('click')!();
  assert.deepEqual(
    rows().map((row) => row.dataset.spanId),
    ['s3', 's1'],
    'a model narrows the list to exactly its calls',
  );
  assert.equal(railButton('model:gpt-4o').attributes['aria-current'], 'true');
  assert.match(get('aiCallsStatus').textContent, /gpt-4o only/);
  railButton('model:gpt-4o').listeners.get('click')!();
  assert.equal(rows().length, 3, 'choosing the model again shows every call');

  get('aiCallRows').listeners.get('click')!({ target: rows()[0] });
  assert.equal(app.views.active(), 'aiCalls', 'the list stays beside the conversation');
  assert.equal(dom.body.dataset.inspector, 'aiCall');
  assert.equal(get('inspectorTitle').textContent, 'AI call', 'until the reply names the call');
  assert.equal(get('aiCalls').attributes['aria-selected'], 'true', 'a call belongs to the AI calls tab');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'aiCall', traceId: 't1', spanId: 's3' });
  receive({ type: 'aiCall', traceId: 't1', spanId: 'other', detail: undefined });
  assert.equal(get('aiCallStatus').textContent, 'Loading…', 'a reply for another call is ignored');
  receive({
    type: 'aiCall',
    traceId: 't1',
    spanId: 's3',
    detail: {
      call: call({ spanId: 's3', model: 'gpt-4o', provider: 'openai', inputTokens: 40, outputTokens: 4096 }),
      messages: [
        { role: 'system', parts: [{ kind: 'text', text: 'Be brief.\nUse tools.' }] },
        { role: 'user', parts: [{ kind: 'text', text: 'Weather in Paris?' }] },
        {
          role: 'assistant',
          output: true,
          parts: [{ kind: 'tool_call', name: 'get_weather', id: 'c1', value: '{ "city": "Paris" }' }],
        },
      ],
      toolRuns: { c1: { spanId: 's2', tool: 'get_weather', durationMs: 180, error: false, result: '{ "high": 14 }' } },
      conversation: [
        { traceId: 't1', spanId: 's1' },
        { traceId: 't1', spanId: 's3' },
      ],
      position: 1,
    },
  });
  assert.equal(get('inspectorTitle').textContent, '◆ chat gpt-4o');
  assert.equal(get('inspectorTitle').title, 'chat gpt-4o\nTrace t1\nSpan s3');
  assert.equal(get('inspectorNav').children[0], get('aiCallNavigation'));
  assert.equal(get('inspectorBody').children[0], get('aiCallView'));
  assert.equal(get('aiCallStatus').textContent, 'openai · 1.20 s · 40 in → 4,096 out');
  assert.equal(get('aiCallNavigation').hidden, false);
  assert.equal(get('aiCallPosition').textContent, '2 of 2');
  assert.equal(get('aiCallNext').disabled, true);
  const [system, user, response] = get('aiCallTranscript').children;
  assert.equal(system.children[0].children[0].textContent, 'System instructions (2 lines)');
  assert.equal(system.children[0].open, false, 'instructions start collapsed');
  assert.deepEqual(
    user.children.map((part) => part.textContent),
    ['User', 'Weather in Paris?'],
  );
  const tool = response.children[1];
  assert.equal(response.children[0].textContent, 'Response');
  assert.equal(tool.children[0].textContent, 'Tool call get_weather · ok · 180 ms');
  assert.deepEqual(
    tool.children.slice(1).map((part) => part.textContent),
    ['{ "city": "Paris" }', 'Result', '{ "high": 14 }'],
  );
  get('aiCallCopy').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'copyAiCall', traceId: 't1', spanId: 's3' });
  get('aiCallPrevious').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'aiCall', traceId: 't1', spanId: 's1' });
  receive({
    type: 'aiCall',
    traceId: 't1',
    spanId: 's1',
    detail: {
      call: call({ spanId: 's1', hasContent: false }),
      messages: [],
      toolRuns: {},
      conversation: [{ traceId: 't1', spanId: 's1' }],
      position: 0,
    },
  });
  assert.match(get('aiCallTranscript').children[0].textContent, /no message content.*content capture/);
  assert.equal(get('aiCallNavigation').hidden, true, 'a lone call has nothing to step through');
  get('aiCallTrace').listeners.get('click')!();
  assert.equal(app.views.active(), 'traces');
  assert.equal(dom.body.dataset.inspector, 'trace', 'the trace replaces the call in the inspector');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'trace', traceId: 't1' });
  // The waterfall's chip on a GenAI span opens that call.
  receive({
    type: 'trace',
    trace: {
      traceId: 't1',
      durationMs: 1200,
      services: ['agent'],
      errors: 0,
      omitted: 0,
      hotspots: [],
      logs: [],
      spans: [
        {
          spanId: 's3',
          name: 'chat gpt-4o',
          service: 'agent',
          kind: 'client',
          offsetMs: 0,
          durationMs: 1200,
          selfMs: 1200,
          depth: 0,
          error: false,
          critical: true,
          attributes: {},
          events: [],
          genAi: { kind: 'model', label: 'gpt-4o', inputTokens: 40, outputTokens: 4096 },
        },
        {
          spanId: 's2',
          name: 'execute_tool get_weather',
          service: 'agent',
          kind: 'internal',
          offsetMs: 0,
          durationMs: 180,
          selfMs: 180,
          depth: 1,
          error: false,
          critical: false,
          attributes: {},
          events: [],
          genAi: { kind: 'tool', label: 'tool · get_weather' },
        },
        {
          spanId: 's0',
          name: 'invoke_agent planner',
          service: 'agent',
          kind: 'internal',
          offsetMs: 0,
          durationMs: 3000,
          selfMs: 10,
          depth: 0,
          error: false,
          critical: false,
          attributes: {},
          events: [],
          genAi: { kind: 'agent', label: 'planner', modelCalls: { calls: 2, inputTokens: 1240, outputTokens: 98 } },
        },
      ],
    },
  });
  const chipOf = (index: number) => get('traceRows').children[index].children[0].children[0].children[1];
  const chip = chipOf(0);
  assert.equal(chip.children[1].textContent, '40 → 4.1K tok', 'the model is already in the name');
  assert.match(chipOf(1).className, /icon-only/, 'a tool run adds nothing its name does not say');
  assert.equal(chipOf(1).attributes['aria-label'], 'Open tool · get_weather in AI calls');
  assert.equal(chipOf(2).children[1].textContent, '2 calls · 1.2K → 98 tok', 'an agent run totals its calls');
  get('traceRows').listeners.get('click')!({ target: chip });
  assert.equal(app.views.active(), 'aiCalls');
  assert.equal(dom.body.dataset.inspector, 'aiCall', 'the call replaces the trace in the inspector');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'aiCall', traceId: 't1', spanId: 's3' });
  get('inspectorClose').listeners.get('click')!();
  assert.equal(app.views.active(), 'aiCalls', 'closing the conversation leaves the list');
  snapshot({});
  assert.equal(app.views.active(), 'logs', 'the tab leaves once its calls are gone');
});

test('the Metrics tab appears once metrics arrive and lists series with their latest values', () => {
  const { get, app, receive, messages, timers } = viewer();
  const snapshot = (extra: Record<string, unknown>) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 100,
      status: 'Running',
      command: '',
      running: false,
      total: 0,
      retained: 0,
      discarded: 0,
      bytes: 0,
      maxBytes: 1,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      ...extra,
    });
  snapshot({});
  assert.equal(get('metrics').hidden, true, 'no tab before any metric arrives');
  snapshot({ metrics: { series: 2, revision: 5 } });
  assert.equal(get('metrics').hidden, false);
  assert.match(get('metrics').title, /2/);
  get('metrics').listeners.get('click')!();
  assert.equal(get('metricsView').hidden, false);
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'metrics' });
  const series = (extra: Record<string, unknown>) => ({
    key: String(extra.name),
    kind: 'gauge',
    measure: 'value',
    service: 'api',
    attributes: [],
    timeMs: 0,
    points: [
      { timeMs: 0, value: 1 },
      { timeMs: 5000, value: 3 },
    ],
    ...extra,
  });
  receive({
    type: 'metrics',
    metrics: [
      series({
        name: 'http.server.duration',
        kind: 'histogram',
        measure: 'p95',
        unit: 's',
        latest: 0.18,
        attributes: [['http.route', '/orders']],
      }),
      series({
        name: 'orders.placed',
        kind: 'sum',
        measure: 'rate',
        unit: '{order}',
        latest: 2.5,
        total: 120,
        service: 'checkout',
      }),
    ],
  });
  assert.match(get('metricsStatus').textContent, /2 series from 2 services/);
  const cards = () => get('metricsCards').children.map((item) => item.children[0]);
  const latest = (card: Element) => card.querySelector('.metric-latest')!.textContent;
  assert.deepEqual(cards().map(latest), ['p95 180 ms', 'rate 2.5 order/s']);
  receive({
    type: 'metrics',
    metrics: [series({ name: 'coarse', kind: 'histogram', measure: 'p95', unit: 's', latest: 0.9, bound: true })],
  });
  assert.equal(latest(cards()[0]), 'p95 ≤ 900 ms');
  assert.match(cards()[0].title, /buckets are too wide/);
  receive({
    type: 'metrics',
    metrics: [
      series({
        name: 'http.server.duration',
        kind: 'histogram',
        measure: 'p95',
        unit: 's',
        latest: 0.18,
        attributes: [['http.route', '/orders']],
      }),
      series({
        name: 'orders.placed',
        kind: 'sum',
        measure: 'rate',
        unit: '{order}',
        latest: 2.5,
        total: 120,
        service: 'checkout',
      }),
    ],
  });
  assert.equal(cards()[0].querySelector('.metric-attributes')!.textContent, 'http.route=/orders');
  assert.match(cards()[1].title, /Total 120 order/);
  // The rail filters by service; a card opens its series' chart above the rest.
  const railButton = (key: string) =>
    get('tabRailList')
      .children.map((child) => child.children[0])
      .find((button) => button?.dataset.railKey === key)!;
  assert.equal(get('tabRailTitle').textContent, 'Metrics from');
  railButton('service:checkout').listeners.get('click')!();
  assert.equal(cards().length, 1);
  railButton('all').listeners.get('click')!();
  assert.equal(cards().length, 2);
  cards()[0].listeners.get('click')!();
  assert.equal(get('metricDetail').hidden, false);
  assert.equal(get('metricDetail').querySelector('.metric-detail-value')!.textContent, 'p95 180 ms');
  cards()[0].listeners.get('click')!();
  assert.equal(get('metricDetail').hidden, true);
  get('metricsFilter').value = 'checkout';
  get('metricsFilter').listeners.get('input')!();
  assert.equal(cards().length, 1);
  assert.match(get('metricsStatus').textContent, /1 match/);
  const before = messages.length;
  const refreshes = () => messages.slice(before).filter((message) => message.type === 'metrics').length;
  const pending = new Set(timers.keys());
  snapshot({ metrics: { series: 2, revision: 6 } });
  snapshot({ metrics: { series: 2, revision: 7 } });
  assert.equal(refreshes(), 0, 'new points do not reload the list at once');
  const scheduled = [...timers].filter(([id]) => !pending.has(id));
  assert.equal(scheduled.length, 1, 'one refresh is scheduled for both');
  for (const [id, callback] of scheduled) {
    timers.delete(id);
    callback();
  }
  assert.equal(refreshes(), 1, 'an open list refreshes once per export interval, however many points arrived');
  snapshot({});
  assert.equal(get('metrics').hidden, true);
  assert.equal(app.views.active(), 'logs', 'a view whose tab went away returns to the logs');
});

test('My changes appears in a git repository and adds or removes changed:true', () => {
  const { get, app, receive } = viewer();
  const snapshot = (extra: Record<string, unknown>) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 100,
      status: 'Running',
      command: '',
      running: false,
      total: 0,
      retained: 0,
      discarded: 0,
      bytes: 0,
      maxBytes: 1,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      ...extra,
    });
  snapshot({});
  assert.equal(get('changedOnly').hidden, true, 'outside a git repository there is nothing to compare with');
  snapshot({ changes: { files: 3 } });
  assert.equal(get('changedOnly').hidden, false);
  assert.equal(get('changedOnly').attributes['aria-pressed'], 'false');
  assert.match(get('changedOnly').title, /3 files/);
  app.search.setQuery('level:error OR timeout', true);
  get('changedOnly').listeners.get('click')!();
  assert.equal(app.search.query(), 'level:error changed:true OR timeout changed:true');
  assert.equal(get('changedOnly').attributes['aria-pressed'], 'true');
  // The term shows as chips in the search box, so it can be seen, edited, and removed there too.
  assert.deepEqual(
    get('searchChips')
      .children.map((chip) => chip.title)
      .filter(Boolean),
    ['level:error', 'changed:true', 'timeout', 'changed:true'],
  );
  get('changedOnly').listeners.get('click')!();
  assert.equal(app.search.query(), 'level:error OR timeout');
  assert.equal(get('changedOnly').attributes['aria-pressed'], 'false');
  // A filter that already uses it keeps the button, so it can be turned off.
  app.search.setQuery('changed:true', true);
  snapshot({});
  assert.equal(get('changedOnly').hidden, false);
  assert.equal(get('changedOnly').attributes['aria-pressed'], 'true');
});

test('a saved range the panel does not offer falls back to the last hour', () => {
  assert.equal(viewer({ range: '2h' }).app.state.connectionRange, '1h');
  assert.equal(viewer({ range: '7d' }).app.state.connectionRange, '7d');
});

test('a selected connection shows its range, Run, Tail and Run SQL, with the SQL a filter becomes', () => {
  const { get, app, receive, messages, timers, savedStates } = viewer({ server: '' });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const connection = {
    id: 'app',
    sourceId: 'conn:app',
    label: 'SQLite · app',
    type: 'sqlite',
    mapped: true,
    sql: true,
    tailing: false,
  };
  const snapshot = (extra: Record<string, unknown>) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 100,
      status: 'Ready',
      command: '',
      running: false,
      total: 0,
      retained: 0,
      discarded: 0,
      bytes: 0,
      maxBytes: 1,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      servers: [
        { id: 'api', label: 'API', status: 'idle', activeSessions: 0 },
        { id: 'conn:app', label: 'SQLite · app', status: 'idle', activeSessions: 0 },
      ],
      sessions: [],
      connections: [connection],
      ...extra,
    });
  snapshot({});
  assert.equal(get('connectionBar').hidden, true, 'hidden until a connection is the source');
  // A connection just added is selected from the editor. The snapshot that asks for it was built for the previous
  // source, so it is not rendered: the next one, for the connection, is.
  const before = messages.length;
  snapshot({ applySource: 'conn:app', events: [{ id: 7, level: 'info', message: 'from the previous source' }] });
  assert.equal(app.state.selectedServer, 'conn:app');
  assert.notEqual(app.table.events[0]?.message, 'from the previous source');
  assert.equal(plain(messages.slice(before).find((message) => message.type === 'snapshot'))?.serverId, 'conn:app');
  snapshot({});
  assert.equal(get('connectionBar').hidden, false);
  assert.equal(get('empty').textContent, 'Choose a range and press Run to fetch rows from SQLite · app.');
  assert.equal(get('connectionResult').textContent, 'Choose a range and press Run. Nothing is fetched until you do.');
  assert.equal(
    messages.some((message) => message.type === 'connectionFetch'),
    false,
    'nothing runs on its own',
  );
  // The preview of the SQL the filter becomes is asked for after a pause.
  [...timers.values()].at(-1)!();
  assert.deepEqual(plain(messages.at(-1)), {
    type: 'connectionPreview',
    connectionId: 'app',
    query: 'timeout',
    range: '1h',
  });
  receive({
    type: 'connectionPreview',
    connectionId: 'app',
    query: 'timeout',
    range: '1h',
    statement: 'SELECT * FROM "app_logs" WHERE …',
    local: ['/time.?out/'],
  });
  assert.equal(
    get('connectionPreview').textContent,
    'Runs as: SELECT * FROM "app_logs" WHERE … · Filtered locally: /time.?out/',
  );
  // A preview for an older filter is ignored.
  receive({ type: 'connectionPreview', connectionId: 'app', query: 'old', range: '1h', statement: 'stale', local: [] });
  assert.match(get('connectionPreview').textContent, /^Runs as: SELECT/);
  get('connectionRange').value = '24h';
  get('connectionRange').listeners.get('change')!();
  assert.equal(app.state.connectionRange, '24h');
  assert.equal(savedStates.at(-1)?.range, '24h');
  get('connectionRun').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), {
    type: 'connectionFetch',
    connectionId: 'app',
    query: 'timeout',
    range: '24h',
  });
  get('connectionTail').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), {
    type: 'connectionTail',
    connectionId: 'app',
    query: 'timeout',
    enabled: true,
  });
  // A filter typed without pressing Enter is applied before Run searches, not left out.
  get('search').value = 'level:error';
  get('connectionRun').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), {
    type: 'connectionFetch',
    connectionId: 'app',
    query: 'timeout level:error',
    range: '24h',
  });
  assert.equal(get('search').value, '', 'and becomes a chip');
  // One that is not finished stops Run and says why.
  const sent = messages.length;
  get('search').value = 'service:"api';
  get('connectionRun').listeners.get('click')!();
  get('connectionTail').listeners.get('click')!();
  assert.equal(messages.length, sent, 'nothing is searched');
  assert.equal(get('searchError').hidden, false);
  get('search').value = '';
  app.search.setQuery('timeout', true);
  get('connectionSql').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'connectionSql', connectionId: 'app' });
  const last = {
    sessionId: 's',
    kind: 'fetch',
    running: false,
    fetched: 500,
    kept: 12,
    total: 4800,
    elapsedMs: 38,
    local: [],
    at: 0,
  };
  snapshot({ connections: [{ ...connection, last }] });
  assert.equal(
    get('connectionResult').textContent,
    'Fetched 500 of 4,800 rows · 12 match the filter · database 38 ms · read-only',
  );
  snapshot({ connections: [{ ...connection, last: { ...last, running: true } }] });
  assert.equal(get('connectionResult').textContent, 'Fetching…');
  assert.equal(get('connectionRun').disabled, false, 'Run replaces a search that is running');
  assert.match(get('connectionRun').title, /^Stop the search that is running/);
  snapshot({ connections: [{ ...connection, last: { ...last, running: true, firstMs: 300, kept: 200 } }] });
  assert.equal(get('connectionResult').textContent, 'Showing the newest 200 rows · reading the rest…');
  snapshot({ connections: [{ ...connection, last: { ...last, processMs: 9, firstMs: 300 } }] });
  assert.equal(
    get('connectionResult').textContent,
    'Fetched 500 of 4,800 rows · 12 match the filter · database 38 ms · shown in 9 ms · first rows after 300 ms · read-only',
  );
  snapshot({ connections: [{ ...connection, last: { ...last, error: 'no such table: app_logs' } }] });
  assert.equal(get('connectionResult').textContent, 'Failed: no such table: app_logs');
  assert.equal(get('connectionResult').classList.contains('connection-error'), true);
  snapshot({
    connections: [
      {
        ...connection,
        tailing: true,
        tail: { query: 'timeout', native: false },
        last: { ...last, kind: 'tail', running: true, kept: 3, query: 'timeout' },
      },
    ],
  });
  assert.equal(get('connectionTail').textContent, 'Stop tail');
  assert.equal(get('connectionTail').attributes['aria-pressed'], 'true');
  assert.equal(get('connectionResult').textContent, 'Tailing timeout · 3 rows');
  assert.equal(get('connectionRun').disabled, false, 'a tail does not block a search');
  get('connectionTail').listeners.get('click')!();
  assert.equal(plain(messages.at(-1)).enabled, false, 'a tail of this filter stops');
  // A tail of another filter is followed by one of the filter typed now.
  snapshot({
    connections: [
      {
        ...connection,
        tailing: true,
        tail: { query: '', native: false },
        last: { ...last, kind: 'tail', running: true, kept: 3, query: '' },
      },
    ],
  });
  assert.equal(get('connectionTail').textContent, 'Tail this filter');
  assert.equal(get('connectionResult').textContent, 'Tailing all logs · 3 rows');
  get('connectionTail').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), {
    type: 'connectionTail',
    connectionId: 'app',
    query: 'timeout',
    enabled: true,
  });
  // A search run while tailing becomes the latest result; the tail still follows what it followed.
  snapshot({ connections: [{ ...connection, tailing: true, tail: { query: '', native: false }, last }] });
  assert.equal(get('connectionTail').textContent, 'Tail this filter');
  snapshot({ connections: [{ ...connection, last: { ...last, kind: 'tail', running: false, kept: 3 } }] });
  assert.equal(get('connectionResult').textContent, 'Tail of all logs stopped · 3 rows');
  // The filter was what Run searched, so the rows it kept match it: something else hides them.
  assert.equal(get('empty').textContent, 'No matching rows. Change the filter or the range and press Run.');
  // A search just run is selected with its source, so earlier runs' rows do not mix in.
  const run = {
    id: 'run-2',
    serverId: 'conn:app',
    server: 'SQLite · app',
    command: 'level:error · last 1h',
    status: 'exited',
    startedAt: 1,
    sourceKind: 'remote',
  };
  snapshot({ applySource: 'conn:app', applyRun: 'run-2', sessions: [run] });
  assert.equal(app.state.selectedSession, 'run-2');
  snapshot({ sessions: [run] });
  assert.equal(app.state.selectedSession, 'run-2');
  assert.ok(
    rail(get)
      .runs()
      .some((button) => button.querySelector('.rail-name')?.textContent === 'level:error · last 1h'),
  );
  // Without a mapped table, Run asks for SQL.
  snapshot({ connections: [{ ...connection, mapped: false }] });
  assert.equal(get('connectionResult').textContent, 'No log table is mapped. Use Run SQL to query it.');
  assert.equal(get('connectionPreview').textContent, '');
  get('connectionRun').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'connectionSql', connectionId: 'app' });
  // Any other source hides the bar again.
  rail(get).select('api')!.listeners.get('click')!();
  assert.equal(app.state.selectedServer, 'api');
  assert.equal(get('connectionBar').hidden, true);
});

test('the Compare tab lines up production errors with local runs and shows both sides of one', () => {
  const { get, app, receive, messages } = viewer({ server: '' });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const snapshot = (extra: Record<string, unknown>) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 100,
      status: 'Ready',
      command: '',
      running: false,
      total: 0,
      retained: 0,
      discarded: 0,
      bytes: 0,
      maxBytes: 1,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      servers: [
        { id: 'npm-test', label: 'npm test', status: 'exited', activeSessions: 0 },
        { id: 'conn:prod', label: 'SQLite · prod', status: 'exited', activeSessions: 0 },
      ],
      ...extra,
    });
  const local = {
    id: 'r1',
    serverId: 'npm-test',
    server: 'npm test',
    command: 'npm test',
    status: 'exited',
    startedAt: 5,
    sourceKind: 'process',
  };
  snapshot({ sessions: [local] });
  assert.equal(get('compare').hidden, true, 'nothing to compare against yet');
  const prod = {
    id: 'p1',
    serverId: 'conn:prod',
    server: 'SQLite · prod',
    command: 'level:error · last 1h',
    status: 'exited',
    startedAt: 9,
    sourceKind: 'remote',
  };
  snapshot({ sessions: [local, prod] });
  assert.equal(get('compare').hidden, false);
  get('compare').listeners.get('click')!();
  assert.equal(app.views.active(), 'compare');
  assert.deepEqual(plain(messages.at(-1)), {
    type: 'compare',
    baselineServerId: 'conn:prod',
    baselineSessionId: 'p1',
    localServerId: 'npm-test',
  });
  assert.equal(get('compareStatus').textContent, 'Comparing…');
  const sample = (id: number, region: string) => ({
    id,
    level: 'error',
    message: 'timed out',
    fields: { region },
    differs: ['region'],
  });
  receive({
    type: 'compare',
    view: {
      baseline: { serverId: 'conn:prod', sessionId: 'p1', label: 'SQLite · prod · level:error · last 1h', events: 40 },
      local: { serverId: 'npm-test', label: 'npm test' },
      runs: [
        { id: 'r0', label: 'npm test', startedAt: 1 },
        { id: 'r1', label: 'npm test', startedAt: 5 },
      ],
      rows: [
        {
          signature: 'timed out after <n> ms',
          message: 'timed out after 5000 ms',
          pattern: 'timed out after * ms',
          baseline: 312,
          runs: [4, 0],
          status: 'fixed',
          samples: { baseline: sample(7, 'eu'), local: { ...sample(9, 'local'), sessionId: 'r0' } },
        },
        {
          signature: 'negative quantity <n>',
          message: 'negative quantity 2',
          pattern: 'negative quantity *',
          location: 'cart.ts:42',
          baseline: 0,
          runs: [0, 2],
          status: 'new',
          changed: true,
          samples: { local: sample(11, 'local') },
        },
      ],
      summary: '1 production error fixed locally · 1 new local error from your changes',
    },
  });
  assert.equal(
    get('compareStatus').textContent,
    '1 production error fixed locally · 1 new local error from your changes · SQLite · prod · level:error · last 1h vs npm test',
  );
  assert.deepEqual(
    get('compareHead')
      .children.map((th) => th.textContent)
      .slice(-2),
    ['Latest', 'Status'],
  );
  const rows = get('compareRows').children;
  assert.deepEqual(
    rows[0].children.map((td) => td.textContent),
    ['timed out after * ms', '312', '4', '–', 'Fixed locally'],
  );
  assert.equal(rows[1].children.at(-1)!.textContent, 'New');
  const changed = rows[1].children[0].children[0];
  assert.equal(changed.textContent, 'changed');
  assert.match(changed.title, /at cart\.ts:42/);
  // Choosing a row shows an event from each side, with the differing field marked.
  rows[0].listeners.get('click')!();
  assert.equal(get('compareDetail').hidden, false);
  const sides = get('compareDetail').children[0].children;
  assert.equal(sides.length, 2);
  assert.match(sides[1].children[0].textContent, /^Local · npm test · /, 'the local side names the run of its event');
  const list = sides[0].children[1];
  const region = list.children.findIndex((child) => child.textContent === 'region');
  assert.equal(list.children[region].className, 'compare-diff');
  sides[0].children[2].listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'context', id: 7 });
  receive({ type: 'compare', error: 'boom' });
  assert.equal(get('compareStatus').textContent, 'Could not compare: boom');
  // A connection's run opens the comparison from the connection bar.
  snapshot({
    sessions: [local, prod],
    connections: [
      {
        id: 'prod',
        sourceId: 'conn:prod',
        label: 'SQLite · prod',
        type: 'sqlite',
        mapped: true,
        sql: true,
        tailing: false,
        last: { sessionId: 'p1', kind: 'fetch', running: false, fetched: 1, kept: 1, local: [], at: 0 },
      },
    ],
    applySource: 'conn:prod',
  });
  snapshot({ sessions: [local, prod], connections: [] });
  app.views.show('logs');
  snapshot({
    sessions: [local, prod],
    connections: [
      {
        id: 'prod',
        sourceId: 'conn:prod',
        label: 'SQLite · prod',
        type: 'sqlite',
        mapped: true,
        sql: true,
        tailing: false,
        last: { sessionId: 'p1', kind: 'fetch', running: false, fetched: 1, kept: 1, local: [], at: 0 },
      },
    ],
  });
  assert.equal(get('connectionCompare').hidden, false);
  get('connectionCompare').listeners.get('click')!();
  assert.equal(app.views.active(), 'compare');
  assert.equal(plain(messages.at(-1)).baselineSessionId, 'p1');
});

test('a Datadog connection offers Open link instead of Run SQL, and speaks of logs', () => {
  const { get, receive, messages, timers } = viewer({ server: 'conn:prod', query: 'level:error' });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const connection = {
    id: 'prod',
    sourceId: 'conn:prod',
    label: 'Datadog · prod',
    type: 'datadog',
    mapped: true,
    sql: false,
    tailing: false,
  };
  const snapshot = (extra: Record<string, unknown>) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 100,
      status: 'Ready',
      command: '',
      running: false,
      total: 0,
      retained: 0,
      discarded: 0,
      bytes: 0,
      maxBytes: 1,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      servers: [{ id: 'conn:prod', label: 'Datadog · prod', status: 'idle', activeSessions: 0 }],
      sessions: [],
      ...extra,
    });
  snapshot({ connections: [connection] });
  assert.equal(get('connectionBar').hidden, false);
  assert.equal(get('connectionSql').hidden, true);
  assert.equal(get('connectionLink').hidden, false);
  assert.equal(get('empty').textContent, 'Choose a range and press Run to fetch logs from Datadog · prod.');
  [...timers.values()].at(-1)!();
  receive({
    type: 'connectionPreview',
    connectionId: 'prod',
    query: 'level:error',
    range: '1h',
    statement: 'status:(error)',
    local: [],
  });
  assert.equal(get('connectionPreview').textContent, 'Datadog search: status:(error)');
  get('connectionLink').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'connectionLink', connectionId: 'prod' });
  const last = { sessionId: 's', kind: 'fetch', running: false, fetched: 1, kept: 1, local: [], at: 0, elapsedMs: 80 };
  snapshot({ connections: [{ ...connection, last }] });
  assert.equal(get('connectionResult').textContent, 'Fetched 1 log · Datadog 80 ms · read-only');
});

test('a metric query is charted, and a window dragged across it shows the logs from then', () => {
  const { get, app, receive, messages, timers } = viewer({ server: '' });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const connection = {
    id: 'prod',
    sourceId: 'conn:prod',
    label: 'Datadog · prod',
    type: 'datadog',
    mapped: true,
    sql: false,
    watching: [],
    tailing: false,
  };
  const snapshot = (extra: Record<string, unknown>) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 100,
      status: 'Ready',
      command: '',
      running: false,
      total: 0,
      retained: 0,
      discarded: 0,
      bytes: 0,
      maxBytes: 1,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      servers: [{ id: 'conn:prod', label: 'Datadog · prod', status: 'idle', activeSessions: 0 }],
      sessions: [],
      ...extra,
    });
  snapshot({});
  assert.equal(get('metricQuery').hidden, true);
  assert.equal(get('metrics').hidden, true, 'no Metrics tab without metrics or a connection');
  snapshot({ connections: [connection] });
  assert.equal(get('metrics').hidden, false, 'a connection can be queried for metrics');
  assert.equal(get('metricQuery').hidden, false);
  assert.equal(get('metricConnection').value, 'prod');
  assert.match((get('metricInput') as unknown as { placeholder: string }).placeholder, /^avg:/);
  // Metric names are suggested while the first word is typed, after an aggregation too.
  const metric = get('metricInput');
  const names = get('metricSuggestions');
  metric.focus();
  metric.value = 'avg:trace';
  metric.listeners.get('input')!();
  [...timers.values()].at(-1)!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'metricNames', connectionId: 'prod', search: 'trace' });
  receive({
    type: 'metricNames',
    connectionId: 'prod',
    search: 'trace',
    names: ['trace.http.request.duration', 'trace.http.request.hits'],
  });
  assert.deepEqual(suggested(names), ['trace.http.request.duration', 'trace.http.request.hits']);
  // Typing narrows them; Enter on a highlighted name picks it, keeping the aggregation, and runs nothing.
  metric.value = 'avg:trace.http.request.h';
  metric.listeners.get('input')!();
  assert.deepEqual(suggested(names), ['trace.http.request.hits']);
  const sent = messages.length;
  metric.listeners.get('keydown')!({ key: 'ArrowDown', preventDefault() {} });
  metric.listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  assert.equal(metric.value, 'avg:trace.http.request.hits');
  assert.equal(names.hidden, true);
  assert.equal(
    messages.slice(sent).some((message) => message.type === 'metricQuery'),
    false,
  );
  metric.value = 'avg:trace.http.request.hits{*}';
  metric.listeners.get('input')!();
  assert.equal(names.hidden, true, 'no names once the first word is done');
  get('metricInput').value = 'avg:trace.http.request.duration{*} by {env}';
  get('metricInput').listeners.get('input')!();
  get('metricRun').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), {
    type: 'metricQuery',
    connectionId: 'prod',
    query: 'avg:trace.http.request.duration{*} by {env}',
    range: '1h',
  });
  assert.equal(get('metricQueryStatus').textContent, 'Querying…');
  const fromMs = Date.parse('2026-10-23T09:00:00Z');
  const toMs = fromMs + 3600000;
  receive({
    type: 'metricQuery',
    connectionId: 'prod',
    query: 'avg:trace.http.request.duration{*} by {env}',
    range: '1h',
    result: {
      series: [
        {
          name: 'trace.http.request.duration',
          scope: 'env:prod',
          unit: 'ms',
          points: [
            [fromMs, 100],
            [fromMs + 720000, 880],
            [toMs, 120],
          ],
        },
        {
          name: 'trace.http.request.duration',
          scope: 'env:staging',
          unit: 'ms',
          points: [
            [fromMs, 90],
            [toMs, 95],
          ],
        },
      ],
      statement: 'avg:trace.http.request.duration{*} by {env}',
      elapsedMs: 29,
      fromMs,
      toMs,
    },
  });
  assert.match(get('metricQueryStatus').textContent, /^2 series · 5 points · 29 ms\./);
  const chart = get('metricChart');
  assert.equal(chart.hidden, false);
  const [svg, tooltip, legend] = chart.children;
  const lines = svg.children.filter((child) => (child.attributes.class ?? '').startsWith('metric-line'));
  assert.equal(lines.length, 2);
  // The axis reaches above the highest point, so a spike stays inside the chart.
  const grid = svg.children.filter((child) => child.attributes.class === 'metric-grid');
  const top = Math.min(...grid.map((line) => Number(line.attributes.y1)));
  const highest = Math.min(
    ...lines.flatMap((line) =>
      String(line.attributes.points)
        .split(' ')
        .map((point) => Number(point.split(',')[1])),
    ),
  );
  assert.ok(highest >= top, `the spike at y=${highest} is inside the axis that ends at y=${top}`);
  const times = svg.children.filter((child) => child.attributes.class === 'metric-axis' && /:/.test(child.textContent));
  assert.ok(times.length && times.every((label) => !/\./.test(label.textContent)), 'axis times leave out milliseconds');
  assert.deepEqual(
    legend.children.map((item) => item.children[1].textContent),
    ['env:prod · 120 ms', 'env:staging · 95 ms'],
  );
  // Hovering shows each series' value at that time.
  svg.listeners.get('pointermove')!({ clientX: 70 });
  assert.equal(tooltip.hidden, false);
  assert.match(tooltip.textContent, /env:prod: /);
  // Dragging selects a window, and the chart keeps the pointer so a release past its edge ends the drag.
  const captured: number[] = [];
  Object.assign(svg, { setPointerCapture: (id: number) => captured.push(id) });
  svg.listeners.get('pointerdown')!({ clientX: 20, pointerId: 7 });
  assert.deepEqual(captured, [7]);
  svg.listeners.get('pointermove')!({ clientX: 60 });
  svg.listeners.get('pointerup')!({ clientX: 60 });
  assert.equal(get('metricSelection').hidden, false);
  assert.equal(get('metricShowLogs').textContent, 'Show logs from Datadog · prod');
  get('metricShowLogs').listeners.get('click')!();
  const fetch = plain(messages.at(-1));
  assert.equal(fetch.type, 'connectionFetch');
  assert.equal(fetch.connectionId, 'prod');
  assert.ok(fetch.fromMs >= fromMs && fetch.toMs <= toMs && fetch.fromMs < fetch.toMs);
  get('metricShowLocal').listeners.get('click')!();
  assert.equal(app.views.active(), 'logs');
  assert.match(
    app.search.query(),
    /^timestamp:\[2026-10-23T09:\d\d:\d\d\.\d{3}Z to 2026-10-23T\d\d:\d\d:\d\d\.\d{3}Z\]$/,
  );
  // A click without a drag clears the selection.
  svg.listeners.get('pointerdown')!({ clientX: 30 });
  svg.listeners.get('pointerup')!({ clientX: 30 });
  assert.equal(get('metricSelection').hidden, true);
  // Watch keeps reading the query into the Metrics list.
  get('metricWatch').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), {
    type: 'metricWatch',
    connectionId: 'prod',
    query: 'avg:trace.http.request.duration{*} by {env}',
    enabled: true,
  });
  snapshot({ connections: [{ ...connection, watching: ['avg:trace.http.request.duration{*} by {env}'] }] });
  assert.equal(get('metricWatch').textContent, 'Stop watching');
  receive({
    type: 'metricQuery',
    connectionId: 'prod',
    query: 'avg:trace.http.request.duration{*} by {env}',
    range: '1h',
    error: 'boom',
  });
  assert.equal(get('metricQueryStatus').textContent, 'Could not query: boom');
  assert.equal(chart.hidden, true);
});

test('a connection says whether agents may query it, and the button asks to change that', () => {
  const { get, receive, messages } = viewer({ server: 'conn:prod', query: '' });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const connection = {
    id: 'prod',
    sourceId: 'conn:prod',
    label: 'Datadog · prod',
    type: 'datadog',
    mapped: true,
    sql: false,
    watching: [],
    agents: false,
    tailing: false,
  };
  const snapshot = (agents: boolean) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 100,
      status: 'Ready',
      command: '',
      running: false,
      total: 0,
      retained: 0,
      discarded: 0,
      bytes: 0,
      maxBytes: 1,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      servers: [{ id: 'conn:prod', label: 'Datadog · prod', status: 'idle', activeSessions: 0 }],
      sessions: [],
      connections: [{ ...connection, agents }],
    });
  snapshot(false);
  assert.equal(get('connectionAgents').textContent, 'Allow agents');
  assert.equal(get('connectionAgents').attributes['aria-pressed'], 'false');
  get('connectionAgents').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'connectionAgents', connectionId: 'prod', enabled: true });
  snapshot(true);
  assert.equal(get('connectionAgents').textContent, 'Agents allowed');
  get('connectionAgents').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'connectionAgents', connectionId: 'prod', enabled: false });
});

test('a Datadog connection lists its services to choose one, and can send a query in Datadog syntax', () => {
  const { get, receive, messages, timers, savedStates, runtime, app } = viewer({
    server: 'conn:dd',
    query: 'level:error',
  });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const connection = {
    id: 'dd',
    sourceId: 'conn:dd',
    label: 'Datadog · prod',
    type: 'datadog',
    mapped: true,
    sql: false,
    tailing: false,
  };
  const snapshot = (extra: Record<string, unknown> = {}) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 100,
      status: 'Ready',
      command: '',
      running: false,
      total: 0,
      retained: 0,
      discarded: 0,
      bytes: 0,
      maxBytes: 1,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      servers: [{ id: 'conn:dd', label: 'Datadog · prod', status: 'idle', activeSessions: 0 }],
      sessions: [],
      connections: [connection],
      ...extra,
    });
  snapshot();
  assert.equal(get('connectionServiceLabel').hidden, false);
  assert.equal(get('connectionSyntax').hidden, false);
  const asked = messages.filter((message) => message.type === 'connectionServices');
  assert.deepEqual(plain(asked), [{ type: 'connectionServices', connectionId: 'dd', range: '1h' }]);
  snapshot();
  assert.equal(
    messages.filter((message) => message.type === 'connectionServices').length,
    1,
    'the list is not asked for again while it is fresh',
  );
  // A failed list is asked for again after a short wait, not the five minutes a list stands.
  receive({ type: 'connectionServices', connectionId: 'dd', range: '1h', services: [], error: 'rate limit' });
  assert.match(get('connectionService').title, /^Could not list services: rate limit/);
  // The panel's own clock moves on 31 s.
  runInContext('Date.now = ((now) => () => now() + 31000)(Date.now)', runtime);
  snapshot();
  assert.equal(messages.filter((message) => message.type === 'connectionServices').length, 2);
  receive({
    type: 'connectionServices',
    connectionId: 'dd',
    range: '1h',
    services: [
      { name: 'checkout', count: 1200 },
      { name: 'payments api', count: 4 },
    ],
  });
  const service = get('connectionService');
  const list = get('connectionServices');
  const key = (name: string) => service.listeners.get('keydown')!({ key: name, preventDefault() {} });
  const items = () => list.children.map((item) => item.children.map((part) => part.textContent).join(' · '));
  const type = (value: string) => {
    service.value = value;
    service.listeners.get('input')!({ inputType: 'insertText' });
  };
  assert.equal(list.hidden, true, 'the list opens only while the box has focus');
  // Focus empties the box and opens the whole list, by how many logs; typing narrows it.
  service.listeners.get('focus')!();
  assert.equal(service.value, '');
  assert.equal(service.placeholder, 'Any service');
  assert.equal(list.hidden, false);
  assert.equal(service.attributes['aria-expanded'], 'true');
  assert.deepEqual(items(), ['checkout · 1,200 logs', 'payments api · 4 logs']);
  type('API');
  assert.deepEqual(items(), ['payments api · 4 logs']);
  type('nothing like it');
  assert.equal(list.hidden, true);
  assert.equal(service.attributes['aria-expanded'], 'false');
  // The arrow keys move through the list, and Up from the first service goes back to what was typed.
  type('');
  key('ArrowDown');
  assert.equal(service.attributes['aria-activedescendant'], 'connectionService-0');
  assert.equal(list.children[0].attributes['aria-selected'], 'true');
  key('ArrowDown');
  key('ArrowDown');
  assert.equal(service.attributes['aria-activedescendant'], 'connectionService-0', 'Down from the last wraps');
  key('ArrowUp');
  assert.equal(service.attributes['aria-activedescendant'], undefined);
  key('ArrowUp');
  assert.equal(service.attributes['aria-activedescendant'], 'connectionService-1', 'Up from the text wraps');
  // Enter picks the highlighted service, not the text typed, and closes the list.
  type('pay');
  key('ArrowDown');
  key('Enter');
  assert.equal(get('search').value, 'level:error service:"payments api"');
  assert.equal(list.hidden, true);
  // A click picks a service; pressing it keeps focus in the box.
  type('c');
  let kept = false;
  list.listeners.get('mousedown')!({ preventDefault: () => (kept = true) });
  assert.equal(kept, true);
  list.listeners.get('click')!({ target: list.children[0] });
  assert.equal(get('search').value, 'level:error service:checkout');
  service.listeners.get('blur')!();
  assert.equal(list.hidden, true);
  service.listeners.get('focus')!();
  // Choosing a service puts it in the filter, in place of any other; a name typed in any case finds it.
  service.value = 'payments api';
  service.listeners.get('change')!();
  assert.equal(get('search').value, 'level:error service:"payments api"');
  service.listeners.get('blur')!();
  assert.equal(service.value, 'payments api', 'the box shows the service chosen');
  service.listeners.get('focus')!();
  assert.equal(service.placeholder, 'payments api', 'the service chosen stays visible while searching');
  service.value = 'CHECKOUT';
  key('Enter');
  assert.equal(get('search').value, 'level:error service:checkout');
  // Leaving the box without choosing keeps the service.
  service.listeners.get('focus')!();
  service.value = 'chec';
  key('Escape');
  // Leaving the box fires a change for what it holds before blur.
  service.listeners.get('change')!();
  service.listeners.get('blur')!();
  assert.equal(service.value, 'checkout');
  assert.equal(get('search').value, 'level:error service:checkout');
  // Part of a name, left as Run is clicked, chooses nothing.
  service.listeners.get('focus')!();
  service.value = 'pay';
  service.listeners.get('change')!();
  service.listeners.get('blur')!();
  assert.equal(get('search').value, 'level:error service:checkout');
  // A service chosen with Enter keeps the box for more typing, which a refresh leaves alone.
  service.listeners.get('focus')!();
  service.value = 'payments api';
  key('Enter');
  assert.equal(get('search').value, 'level:error service:"payments api"');
  service.value = 'che';
  snapshot();
  assert.equal(service.value, 'che', 'typing after a choice is not overwritten');
  service.value = 'checkout';
  key('Enter');
  service.listeners.get('blur')!();
  assert.equal(get('search').value, 'level:error service:checkout');
  // Escape puts back a service whose case differs from the listed name, and the change that follows keeps it.
  app.search.setQuery('level:error service:Checkout', true);
  service.listeners.get('focus')!();
  service.value = 'pay';
  service.listeners.get('input')!({ inputType: 'insertText' });
  key('Escape');
  service.listeners.get('change')!();
  service.listeners.get('blur')!();
  assert.equal(get('search').value, 'level:error service:Checkout');
  // Focus that comes back with the window leaves what is typed alone.
  service.listeners.get('focus')!();
  service.value = 'paym';
  service.listeners.get('input')!({ inputType: 'insertText' });
  service.listeners.get('focus')!();
  assert.equal(service.value, 'paym');
  // Enter that ends an input method's composition chooses nothing.
  service.listeners.get('keydown')!({ key: 'Enter', isComposing: true, preventDefault() {} });
  assert.equal(get('search').value, 'level:error service:Checkout');
  key('Enter');
  assert.equal(get('search').value, 'level:error service:paym');
  service.value = 'payments api';
  key('Enter');
  assert.equal(get('search').value, 'level:error service:"payments api"');
  service.listeners.get('blur')!();
  // Enter in a box only emptied by focus keeps the service.
  service.listeners.get('focus')!();
  key('Enter');
  service.listeners.get('blur')!();
  assert.equal(get('search').value, 'level:error service:"payments api"');
  // A box cleared by hand and left chooses any service, as does its clear button.
  service.listeners.get('focus')!();
  service.value = 'x';
  service.listeners.get('input')!({ inputType: 'insertText' });
  service.value = '';
  service.listeners.get('input')!({ inputType: 'deleteContentBackward' });
  // Chromium fires no change here: the box was empty when focused.
  service.listeners.get('blur')!();
  assert.equal(get('search').value, 'level:error');
  assert.equal(service.value, '');
  app.search.setQuery('level:error service:checkout', true);
  service.listeners.get('focus')!();
  service.listeners.get('input')!({ inputType: 'deleteContent' });
  service.listeners.get('search')!();
  service.listeners.get('blur')!();
  assert.equal(get('search').value, 'level:error');
  // Enter in a box cleared by hand chooses any service.
  app.search.setQuery('level:error service:checkout', true);
  service.listeners.get('focus')!();
  service.value = 'c';
  service.listeners.get('input')!({ inputType: 'insertText' });
  service.value = '';
  service.listeners.get('input')!({ inputType: 'deleteContentBackward' });
  key('Enter');
  service.listeners.get('blur')!();
  assert.equal(get('search').value, 'level:error');
  assert.equal(service.value, '');
  // A filter typed but not entered is kept when a service is chosen.
  get('search').value = 'level:warn';
  service.listeners.get('focus')!();
  service.value = 'checkout';
  key('Enter');
  service.listeners.get('blur')!();
  assert.equal(get('search').value, 'level:error level:warn service:checkout');
  app.search.setQuery('level:error', true);
  // Datadog syntax starts from what the filter became, and Run and Tail send it as typed.
  [...timers.values()].at(-1)!();
  const preview = plain(messages.filter((message) => message.type === 'connectionPreview').at(-1));
  receive({ ...preview, statement: 'status:(error)', local: [] });
  get('connectionSyntax').listeners.get('click')!();
  assert.equal(get('connectionSyntax').attributes['aria-pressed'], 'true');
  assert.equal(get('connectionNative').hidden, false);
  assert.equal(get('connectionNative').value, 'status:(error)');
  get('connectionNative').value = 'service:checkout @http.status_code:>=500';
  get('connectionNative').listeners.get('input')!();
  assert.deepEqual(plain(savedStates.at(-1)?.native), {
    datadog: { query: 'service:checkout @http.status_code:>=500', on: true },
  });
  assert.equal(get('connectionService').value, 'checkout', 'the list shows the service the Datadog query names');
  // A service left in the filter would hide every row of the one the Datadog query asks for, so Run drops it.
  get('search').value = 'service:billing';
  get('search').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  get('connectionRun').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), {
    type: 'connectionFetch',
    connectionId: 'dd',
    query: 'level:error',
    native: 'service:checkout @http.status_code:>=500',
    range: '1h',
  });
  get('connectionTail').listeners.get('click')!();
  assert.equal(plain(messages.at(-1)).native, 'service:checkout @http.status_code:>=500');
  // A tail of the filter is followed by one of the Datadog query.
  snapshot({
    connections: [
      {
        ...connection,
        tailing: true,
        tail: { query: 'level:error', native: false },
        last: {
          sessionId: 's',
          kind: 'tail',
          running: true,
          fetched: 0,
          kept: 0,
          local: [],
          at: 0,
          query: 'level:error',
        },
      },
    ],
  });
  assert.equal(get('connectionTail').textContent, 'Tail this filter');
  get('connectionSyntax').listeners.get('click')!();
  assert.equal(get('connectionNative').hidden, true);
  assert.equal(get('connectionTail').textContent, 'Stop tail');
});

test('with Datadog syntax on, an empty table counts the logs a run fetched that the filter hides', () => {
  const { get, receive, messages, app } = viewer({ server: 'conn:dd', query: 'level:error' });
  const connection = {
    id: 'dd',
    sourceId: 'conn:dd',
    type: 'datadog',
    label: 'Datadog · prod',
    mapped: true,
    sql: false,
    agents: false,
    tailing: false,
  };
  const snapshot = (extra: Record<string, unknown> = {}) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 100,
      status: 'Ready',
      command: '',
      running: false,
      total: 0,
      retained: 0,
      discarded: 0,
      bytes: 0,
      maxBytes: 1,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      servers: [{ id: 'conn:dd', label: 'Datadog · prod', status: 'idle', activeSessions: 0 }],
      sessions: [],
      connections: [connection],
      ...extra,
    });
  const last = { sessionId: 's', kind: 'fetch', running: false, fetched: 5, kept: 5, local: [], at: 0, native: false };
  snapshot({ connections: [{ ...connection, last }] });
  // The filter was what Run searched, so the rows it kept match it: something else hides them.
  assert.equal(get('empty').textContent, 'No matching rows. Change the filter or the range and press Run.');
  // That stays so once Datadog syntax is on: the run on show still sent the filter.
  get('connectionSyntax').listeners.get('click')!();
  snapshot({ connections: [{ ...connection, last }] });
  assert.equal(get('empty').textContent, 'No matching rows. Change the filter or the range and press Run.');
  snapshot({ connections: [{ ...connection, last: { ...last, native: true } }] });
  assert.equal(
    get('empty').textContent,
    '5 logs fetched, but none match the filter level:error. Clear or change the filter to see them.',
  );
  // A wildcard may match the service the Datadog query names, so Run keeps it.
  get('connectionNative').value = 'service:checkout';
  get('connectionNative').listeners.get('input')!();
  get('search').value = 'service:check*';
  get('search').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  get('connectionRun').listeners.get('click')!();
  assert.equal(JSON.parse(JSON.stringify(messages.at(-1))).query, 'level:error service:check*');
  const sent = (filter: string, datadog: string) => {
    get('connectionNative').value = datadog;
    get('connectionNative').listeners.get('input')!();
    app.search.setQuery(filter, true);
    get('connectionRun').listeners.get('click')!();
    return JSON.parse(JSON.stringify(messages.at(-1))).query as string;
  };
  // A quoted name with a space is one name, so a filter for another service is dropped.
  assert.equal(sent('service:"payments api"', 'service:checkout'), '');
  assert.equal(sent('service:billing', 'service:"payments api"'), '');
  // With OR or NOT on either side the filter may still match, so it is kept whole.
  assert.equal(sent('service:billing OR service:checkout', 'service:checkout'), 'service:billing OR service:checkout');
  assert.equal(sent('level:error OR service:billing', 'service:checkout'), 'level:error OR service:billing');
  assert.equal(sent('service:payments', 'service:checkout OR service:payments'), 'service:payments');
  assert.equal(sent('service:billing', 'NOT service:checkout'), 'service:billing');
  // The filter matches part of a value, ignoring case, so a name the sent one contains is kept.
  assert.equal(sent('service:Checkout', 'service:checkout-api'), 'service:Checkout');
});

test('About Logline is a dialog in the panel with the version, links, and a copy of the details', () => {
  const { get, receive, messages, timers, flushFrames } = viewer();
  const info = { version: '1.20.0', editor: 'Visual Studio Code 1.99.0', system: 'Darwin arm64 25.0.0' };
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 0,
    total: 0,
    retained: 0,
    discarded: 0,
    bytes: 0,
    maxBytes: 1,
    truncated: 0,
    events: [],
    columns: [],
    page: 0,
    pages: 1,
    matched: 0,
    openAbout: info,
  });
  flushFrames();
  assert.equal(get('aboutDialog').open, true, 'the Command Palette or More actions opens it');
  assert.equal(get('aboutVersion').textContent, 'v1.20.0');
  assert.equal(get('aboutEditor').textContent, 'Visual Studio Code 1.99.0');
  assert.equal(get('aboutSystem').textContent, 'Darwin arm64 25.0.0');
  for (const [id, action] of [
    ['aboutWhatsNew', 'whatsNew'],
    ['aboutSponsor', 'sponsor'],
    ['aboutAuthor', 'author'],
    ['aboutGithub', 'github'],
    ['aboutIssue', 'issue'],
  ]) {
    get(id).listeners.get('click')!();
    assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'aboutAction', action });
  }
  const pending = new Set(timers.keys());
  const copyTimers = () => [...timers.keys()].filter((id) => !pending.has(id));
  get('aboutCopy').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'aboutAction', action: 'copy' });
  assert.equal(get('aboutCopy').textContent, 'Copied');
  // Copying again restarts the moment Copied shows, instead of a second timer cutting it short.
  const first = copyTimers();
  get('aboutCopy').listeners.get('click')!();
  assert.equal(copyTimers().length, 1);
  assert.notDeepEqual(copyTimers(), first);
  timers.get(copyTimers()[0])!();
  assert.equal(get('aboutCopy').textContent, 'Copy');
  get('aboutClose').listeners.get('click')!();
  assert.equal(get('aboutDialog').open, false);
});

test('a pending Copied reset is cancelled when the panel is disposed', () => {
  const { get, receive, app, timers, flushFrames } = viewer();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 0,
    total: 0,
    retained: 0,
    discarded: 0,
    bytes: 0,
    maxBytes: 1,
    truncated: 0,
    events: [],
    columns: [],
    page: 0,
    pages: 1,
    matched: 0,
    openAbout: { version: '1.20.0', editor: 'Visual Studio Code 1.99.0', system: 'Darwin' },
  });
  flushFrames();
  const pending = new Set(timers.keys());
  get('aboutCopy').listeners.get('click')!();
  assert.equal([...timers.keys()].filter((id) => !pending.has(id)).length, 1);
  app.dispose();
  assert.deepEqual(
    [...timers.keys()].filter((id) => !pending.has(id)),
    [],
  );
});

test('Suggest a feature and Vote on what’s next are a dialog in the panel that shows what it will send', () => {
  const { get, receive, messages, flushFrames } = viewer();
  const snapshot = (openFeedback: unknown) => ({
    type: 'snapshot',
    generation: 1,
    newest: 0,
    total: 0,
    retained: 0,
    discarded: 0,
    bytes: 0,
    maxBytes: 1,
    truncated: 0,
    events: [],
    columns: [],
    page: 0,
    pages: 1,
    matched: 0,
    openFeedback,
  });
  receive(snapshot({ mode: 'suggest', sendable: true }));
  flushFrames();
  assert.equal(get('feedbackDialog').open, true, 'the Command Palette or More actions opens it');
  assert.equal(get('feedbackSuggest').hidden, false);
  assert.equal(get('feedbackVote').hidden, true);
  assert.equal(get('feedbackArea').children.length, 6);
  assert.equal(get('feedbackChoices').children.length, 5);
  assert.equal(get('feedbackSend').disabled, true, 'nothing to send yet');
  assert.match(get('feedbackNote').textContent, /Sent anonymously/);

  // What it will send, redacted, as it is typed.
  const token = ['ghp', 'Z'.repeat(36)].join('_');
  get('feedbackArea').value = 'Search';
  get('feedbackText').value = `Group errors by route, my token ${token}`;
  get('feedbackText').listeners.get('input')!();
  assert.equal(get('feedbackPreview').hidden, false);
  assert.equal(get('feedbackPreview').textContent, 'Sent as: Group errors by route, my token [REDACTED]');
  assert.equal(get('feedbackSend').disabled, false);
  get('feedbackForm').listeners.get('submit')!({ preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: 'feedbackSend',
    mode: 'suggest',
    area: 'Search',
    text: `Group errors by route, my token ${token}`,
    github: false,
  });
  assert.equal(get('feedbackStatus').textContent, 'Sending…');
  receive({ type: 'feedbackResult', ok: true, via: 'posthog' });
  assert.equal(get('feedbackStatus').textContent, 'Thanks, your suggestion was sent.');
  assert.equal(get('feedbackSend').hidden, true);
  assert.equal(get('feedbackCancel').textContent, 'Close');
  get('feedbackCancel').listeners.get('click')!();
  assert.equal(get('feedbackDialog').open, false);

  // With usage counts off, a vote opens a GitHub issue.
  receive(snapshot({ mode: 'vote', sendable: false }));
  flushFrames();
  assert.equal(get('feedbackVote').hidden, false);
  assert.match(get('feedbackNote').textContent, /Usage counts are off/);
  assert.equal(get('feedbackSend').textContent, 'Open GitHub issue');
  assert.equal(get('feedbackGithub').hidden, true, 'one way to send it, not two');
  const choice = get('feedbackChoices').children[2].children[0];
  choice.checked = true;
  choice.listeners.get('change')!();
  get('feedbackForm').listeners.get('submit')!({ preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: 'feedbackSend',
    mode: 'vote',
    picks: ['Share a captured session with a teammate'],
    github: true,
  });
  receive({ type: 'feedbackResult', ok: true, via: 'github' });
  assert.match(get('feedbackStatus').textContent, /Opened a GitHub issue/);

  // A vote that could not be sent keeps its picks and offers a GitHub issue.
  receive(snapshot({ mode: 'vote', sendable: true }));
  flushFrames();
  assert.equal(get('feedbackStatus').textContent, '', 'a new form starts clean');
  const again = get('feedbackChoices').children[0].children[0];
  again.checked = true;
  again.listeners.get('change')!();
  get('feedbackForm').listeners.get('submit')!({ preventDefault() {} });
  receive({ type: 'feedbackResult', ok: false, via: 'posthog' });
  assert.match(get('feedbackStatus').textContent, /couldn't send it/);
  assert.equal(get('feedbackSend').textContent, 'Open GitHub issue');
  assert.equal(again.checked, true);
});

test('a field named like an object property stays empty on events without it', () => {
  const { get, receive } = viewer();
  receive({
    ...railSnapshot,
    generation: 1,
    events: [
      { id: 1, level: 'info', message: 'with', fields: { constructor: 'kept' } },
      { id: 2, level: 'info', message: 'without', fields: {} },
    ],
    columns: ['constructor'],
    columnFields: ['constructor'],
    matched: 2,
  });
  const text = (id: number) =>
    get('logs')
      .querySelectorAll('.event-row')
      .find((row) => row.dataset.id === String(id))!
      .children.find((cell) => cell.dataset.column === 'field:constructor')!.textContent;
  assert.equal(text(1), 'kept');
  assert.equal(text(2), '');
});

test('run times in the rail follow the display time zone, and an unknown zone falls back', () => {
  const { get, receive } = viewer();
  const startedAt = Date.UTC(2026, 10, 4, 12, 30);
  const clock = (timeZone?: string) =>
    new Date(startedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone });
  const show = (timezone: string) =>
    receive({
      ...railSnapshot,
      generation: 2,
      timezone,
      sessions: railSnapshot.sessions.map((session) => ({ ...session, startedAt })),
    });
  show('Asia/Tokyo');
  // Choosing the source shows its runs; clicking it while it is selected would hide them.
  if (rail(get).select('api')!.attributes['aria-current'] !== 'true')
    rail(get).select('api')!.listeners.get('click')!({});
  show('Asia/Tokyo');
  const text = () => rail(get).runs()[1].querySelector('.rail-meta')!.textContent;
  assert.ok(text().includes(clock('Asia/Tokyo')), text());
  show('America/New_York');
  assert.ok(text().includes(clock('America/New_York')), text());
  show('Not/AZone');
  assert.ok(text().includes(clock()), text());
});

test('disposing the viewer stops a pending Metrics refresh', () => {
  const { get, app, receive, timers } = viewer();
  receive({ ...railSnapshot, generation: 2, metrics: { series: 1, revision: 1 } });
  get('metrics').listeners.get('click')!();
  receive({ type: 'metrics', metrics: [] });
  const earlier = new Set(timers.keys());
  receive({ ...railSnapshot, generation: 3, metrics: { series: 1, revision: 2 } });
  const refresh = [...timers.keys()].filter((id) => !earlier.has(id));
  assert.ok(refresh.length, 'a changed revision schedules a refresh');
  app.dispose();
  assert.deepEqual(
    refresh.filter((id) => timers.has(id)),
    [],
  );
});

test('Copy filtered results follows the source and run chosen in the rail', () => {
  const { get, receive } = viewer({ server: '', query: '', levels: undefined });
  receive({ ...railSnapshot });
  assert.equal(get('copyResults').hidden, true);
  rail(get).select('api')!.listeners.get('click')!({});
  assert.equal(get('copyResults').hidden, false);
  rail(get).select('')!.listeners.get('click')!({});
  assert.equal(get('copyResults').hidden, true);
});

test('choosing a connection in the Metrics rail updates the query bar for it', () => {
  const { get, receive } = viewer({ server: '' });
  const connection = { mapped: true, watching: [], tailing: false };
  receive({
    ...railSnapshot,
    connections: [
      { ...connection, id: 'prod', sourceId: 'conn:prod', label: 'Datadog', type: 'datadog', sql: false },
      { ...connection, id: 'app', sourceId: 'conn:app', label: 'SQLite', type: 'sqlite', sql: true },
    ],
  });
  get('metrics').listeners.get('click')!();
  receive({ type: 'metrics', metrics: [] });
  const placeholder = () => (get('metricInput') as unknown as { placeholder: string }).placeholder;
  assert.match(placeholder(), /^avg:/);
  get('tabRailList')
    .querySelectorAll('.rail-select')
    .find((row) => row.dataset.railKey === 'connection:app')!
    .listeners.get('click')!({});
  assert.equal(get('metricConnection').value, 'app');
  assert.match(placeholder(), /^SELECT/);
});

test('a metric keeps its size when it rounds to a round number, and a tiny one its exponent', () => {
  const { get, receive } = viewer();
  receive({ ...railSnapshot, metrics: { series: 1, revision: 1 } });
  get('metrics').listeners.get('click')!();
  const series = (latest: number) => ({
    key: String(latest),
    name: 'value',
    service: 'api',
    attributes: [],
    kind: 'gauge',
    measure: 'value',
    points: [],
    latest,
  });
  const shown = [99.96, -99.97, 9.999, 2e-10, 3.2e-20, 1.2, 0.5, 0.00001, 42];
  receive({ type: 'metrics', metrics: shown.map(series) });
  assert.deepEqual(
    get('metricsCards')
      .querySelectorAll('.metric-latest')
      .map((value) => value.textContent),
    ['100', '-100', '10', '2e-10', '3.2e-20', '1.2', '0.5', '0.00001', '42'],
  );
});

test('opening a popover does not close it first', () => {
  const { get } = viewer();
  get('levelMenu').hidden = true;
  const button = get('levelButton');
  const expanded: string[] = [];
  const setAttribute = button.setAttribute.bind(button);
  button.setAttribute = (name: string, value: string) => {
    if (name === 'aria-expanded') expanded.push(value);
    setAttribute(name, value);
  };
  button.listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(expanded, ['true']);
});

test('Tab stays inside the tour card', () => {
  const { get, dom } = viewer({}, { firstRun: true });
  get('welcomeTour').listeners.get('click')!();
  const card = dom.body.children.at(-1)!.children.at(-1)!;
  const skip = card.querySelectorAll('.tour-skip')[0];
  const next = card.querySelectorAll('.tour-primary')[0];
  const press = (shiftKey: boolean) => {
    let prevented = false;
    dom.listeners.get('keydown')!({ key: 'Tab', shiftKey, preventDefault: () => (prevented = true) });
    assert.equal(prevented, true);
  };
  assert.equal(dom.activeElement, next);
  press(false);
  assert.equal(dom.activeElement, skip, 'past the last button comes the first');
  press(true);
  assert.equal(dom.activeElement, next, 'before the first button comes the last');
});

test('a tool call id named like an object property has no run', () => {
  const { get, receive } = viewer();
  const target = { closest: () => ({ dataset: { traceId: 't', spanId: 's' } }) };
  get('aiCallRows').listeners.get('click')!({ target });
  receive({
    type: 'aiCall',
    traceId: 't',
    spanId: 's',
    detail: {
      call: { kind: 'model', name: 'chat', operation: 'chat', traceId: 't', spanId: 's', durationMs: 1, startMs: 0 },
      messages: [{ role: 'assistant', parts: [{ kind: 'tool_call', name: 'lookup', id: 'constructor', value: '{}' }] }],
      toolRuns: {},
      conversation: [{ traceId: 't', spanId: 's' }],
      position: 0,
    },
  });
  const block = get('aiCallTranscript').children[0].children.at(-1)!;
  assert.equal(block.children[0].textContent, 'Tool call lookup');
});

test('a filter that cannot be translated leaves no earlier statement to start a native query from', () => {
  const { app, get, receive } = viewer({ server: 'conn:dd', query: '', levels: undefined });
  const connection = {
    id: 'dd',
    sourceId: 'conn:dd',
    label: 'Datadog · prod',
    type: 'datadog',
    mapped: true,
    sql: false,
    watching: [],
    tailing: false,
  };
  const servers = [{ id: 'conn:dd', label: 'Datadog · prod', status: 'idle', activeSessions: 0 }];
  receive({ ...railSnapshot, servers, sessions: [], connections: [connection] });
  const preview = { type: 'connectionPreview', connectionId: 'dd', range: '1h' };
  receive({ ...preview, query: '', statement: 'status:(error)', local: [] });
  app.search.setQuery('level:error', true);
  receive({ ...preview, query: 'level:error', local: [], error: 'That filter cannot be sent.' });
  assert.equal(get('connectionPreview').textContent, 'That filter cannot be sent.');
  get('connectionSyntax').listeners.get('click')!();
  assert.equal(get('connectionNative').value, '');
});

test('the Update button shows only while there is an update, and follows it to Reload', () => {
  const { get, messages, receive } = viewer({}, { hidden: ['updateButton'] });
  const button = get('updateButton');
  assert.equal(button.hidden, true);
  receive({ type: 'snapshot', update: { version: '1.20.0', state: 'available' } });
  assert.equal(button.hidden, false);
  assert.equal(button.textContent, 'Update');
  assert.match(button.title, /Update Logline to 1\.20\.0/);
  button.listeners.get('click')!();
  assert.equal(messages.at(-1)?.type, 'installUpdate');
  receive({ type: 'snapshot', update: { version: '1.20.0', state: 'installing' } });
  assert.equal(button.disabled, true);
  assert.equal(button.textContent, 'Updating…');
  receive({ type: 'snapshot', update: { version: '1.20.0', state: 'ready' } });
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, 'Reload');
  receive({ type: 'snapshot' });
  assert.equal(button.hidden, true);
});

test('an empty panel offers the ways to get logs in, until something is captured', () => {
  const { get, receive, messages } = viewer();
  const snapshot = (total: number, captureTerminals: boolean) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: total,
      total,
      retained: total,
      discarded: 0,
      bytes: 0,
      maxBytes: 10000,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      captureTerminals,
      captureStatus: { state: captureTerminals ? 'waiting' : 'off', detail: '', active: 0, failed: 0 },
    });
  snapshot(0, false);
  assert.equal(get('emptyActions').hidden, false);
  assert.equal(get('emptyCapture').hidden, false);
  assert.match(get('empty').textContent, /Nothing captured yet/);
  for (const [button, action] of [
    ['emptyCapture', 'capture'],
    ['emptyOpenFile', 'openFile'],
    ['emptyBrowser', 'browser'],
    ['emptyAgent', 'agent'],
  ]) {
    get(button).listeners.get('click')!();
    assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'emptyAction', action });
  }
  // More actions opens the browser too, once there are logs and the empty panel is gone.
  get('openBrowser').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'openBrowser' });
  // With capture on, that button has nothing left to do.
  snapshot(0, true);
  assert.equal(get('emptyCapture').hidden, true);
  assert.match(get('empty').textContent, /Capture is on/);
  // A search that finds nothing among captured logs is not an empty panel.
  snapshot(100, true);
  assert.equal(get('emptyActions').hidden, true);
  assert.equal(get('empty').textContent, 'No matching events in retained history.');
});

const quietSnapshot = {
  type: 'snapshot',
  generation: 1,
  newest: 100,
  status: 'Ready',
  command: '',
  running: false,
  total: 0,
  retained: 0,
  discarded: 0,
  bytes: 0,
  maxBytes: 10000,
  truncated: 0,
  events: [],
  columns: [],
  page: 0,
  pages: 1,
  matched: 0,
};

test('the status icon opens a status panel showing capture, receiver and agents, with a switch for each', () => {
  const { get, receive, messages } = viewer();
  receive({
    ...quietSnapshot,
    captureTerminals: true,
    otlp: { running: true, endpoint: 'http://127.0.0.1:4318' },
    agentSharing: { active: true, scope: 'all', revision: 1, sources: [] },
  });
  get('statusPanel').hidden = true;
  get('statusIcon').listeners.get('click')!({ stopPropagation() {} });
  assert.equal(get('statusPanel').hidden, false);
  assert.equal(get('statusIcon').attributes['aria-expanded'], 'true');
  assert.equal(get('statusCaptureText').textContent, 'On');
  assert.equal(get('statusCapture').textContent, 'Turn off');
  assert.equal(get('statusOtlpText').textContent, 'On · 127.0.0.1:4318');
  assert.equal(get('statusOtlp').textContent, 'Stop');
  assert.equal(get('statusAgentsText').textContent, get('shareScope').textContent);
  assert.notEqual(get('statusAgentsText').textContent, 'Not sharing');
  get('statusCapture').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'toggleTerminalCapture', enabled: false });
  get('statusOtlp').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'toggleOtlp', enabled: false });

  receive({ ...quietSnapshot, captureTerminals: false, otlp: { running: false } });
  assert.equal(get('statusCaptureText').textContent, 'Off');
  assert.equal(get('statusCapture').textContent, 'Turn on');
  assert.equal(get('statusOtlpText').textContent, 'Off');
  assert.equal(get('statusOtlp').textContent, 'Start');
  assert.equal(get('statusAgentsText').textContent, 'Not sharing');
  get('statusCapture').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'toggleTerminalCapture', enabled: true });
  get('statusOtlp').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'toggleOtlp', enabled: true });

  get('statusTroubleshoot').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'showStatus' });
  assert.equal(get('statusPanel').hidden, true, 'troubleshooting closes the panel');
});

test('the Issues chip shows a count, opens the Issues view with its tab, and the tab goes when the view is left', () => {
  const { get, receive, app } = viewer();
  const finding = { siteId: 'a\u00001', code: 'secret', severity: 'warning', message: 'm', file: 'a.ts', line: 1 };
  assert.equal(get('issuesChip').hidden, true, 'hidden while log doctor is off');
  receive({ ...quietSnapshot, doctor: { revision: 1, total: 0, findings: [] } });
  assert.equal(get('issuesChip').hidden, true, 'hidden with nothing found');
  assert.equal(get('statusIssuesRow').hidden, false);
  assert.equal(get('statusIssuesText').textContent, 'No problems found so far');
  receive({ ...quietSnapshot, doctor: { revision: 2, total: 4, findings: [finding] } });
  assert.equal(get('issuesChip').hidden, false);
  assert.equal(get('doctorCount').textContent, '4 issues');
  assert.equal(get('statusIssuesText').textContent, '4 problems with log statements');
  assert.equal(get('doctor').hidden, true);
  get('issuesChip').listeners.get('click')!();
  assert.equal(app.views.active(), 'doctor');
  assert.equal(get('doctor').hidden, false);
  assert.equal(get('doctorView').hidden, false);
  get('logsTab').listeners.get('click')!();
  assert.equal(app.views.active(), 'logs');
  assert.equal(get('doctor').hidden, true);
  get('statusIssues').listeners.get('click')!();
  assert.equal(app.views.active(), 'doctor', 'the status panel opens the view too');
  receive({ ...quietSnapshot, doctor: { revision: 3, total: 1, findings: [finding] } });
  assert.equal(get('doctorCount').textContent, '1 issue');
  receive(quietSnapshot);
  assert.equal(get('issuesChip').hidden, true);
  assert.equal(get('statusIssuesRow').hidden, true, 'no row when log doctor is off');
  assert.equal(get('doctor').hidden, true);
});

test('the Add logs menu offers each way to bring logs in, and hides the receiver item while it runs', () => {
  const { get, receive, messages } = viewer();
  get('railAddMenu').hidden = true;
  const expected: [string, Record<string, unknown>][] = [
    ['railAddRun', { type: 'run' }],
    ['railAddFile', { type: 'followFile' }],
    ['openBrowser', { type: 'openBrowser' }],
    ['import', { type: 'import' }],
    ['railAddConnectionItem', { type: 'addConnection' }],
    ['railAddOtlp', { type: 'toggleOtlp', enabled: true }],
  ];
  for (const [id, message] of expected) {
    get('railAdd').listeners.get('click')!({ stopPropagation() {} });
    assert.equal(get('railAddMenu').hidden, false);
    get(id).listeners.get('click')!();
    assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), message, id);
    assert.equal(get('railAddMenu').hidden, true, `${id} closes the menu`);
  }
  assert.equal(get('railAddOtlp').hidden, false);
  receive({ ...quietSnapshot, otlp: { running: true, endpoint: 'http://127.0.0.1:4318' } });
  assert.equal(get('railAddOtlp').hidden, true);
  receive({ ...quietSnapshot, otlp: { running: false } });
  assert.equal(get('railAddOtlp').hidden, false);
});

test('the Add logs menu offers agent sessions while they are off or an agent was removed', () => {
  const { get, receive, messages } = viewer();
  receive({ ...quietSnapshot });
  assert.equal(get('railAddAgents').hidden, true);
  receive({ ...quietSnapshot, agentSessionsOffer: true });
  assert.equal(get('railAddAgents').hidden, false);
  get('railAddAgents').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'showAgentSessions' });
});

test('the Add logs menu moves between its shown items with the arrow, Home, and End keys', () => {
  const { get, dom, receive } = viewer();
  receive({ ...quietSnapshot, otlp: { running: true, endpoint: 'http://127.0.0.1:4318' } });
  get('railAddMenu').hidden = true;
  get('railAdd').listeners.get('click')!({ stopPropagation() {} });
  assert.equal(dom.activeElement, get('railAddRun'));
  const key = (value: string) => get('railAddMenu').listeners.get('keydown')!({ key: value, preventDefault() {} });
  key('End');
  assert.equal(dom.activeElement, get('railAddConnectionItem'), 'the hidden receiver item is skipped');
  key('ArrowDown');
  assert.equal(dom.activeElement, get('railAddRun'));
  key('ArrowUp');
  assert.equal(dom.activeElement, get('railAddConnectionItem'));
  key('Home');
  assert.equal(dom.activeElement, get('railAddRun'));
  key('Tab');
  assert.equal(get('railAddMenu').hidden, true);
});

test('the receiver chip shows only while it runs or has failed, and the memory chip only near the limit', () => {
  const { get, receive } = viewer();
  receive({ ...quietSnapshot, otlp: { running: false } });
  assert.equal(get('otlpStatus').hidden, true);
  receive({ ...quietSnapshot, otlp: { running: false, error: 'port in use' } });
  assert.equal(get('otlpStatus').hidden, false);
  receive({ ...quietSnapshot, otlp: { running: true, endpoint: 'http://127.0.0.1:4318' } });
  assert.equal(get('otlpStatus').hidden, false);

  receive({ ...quietSnapshot, total: 5, retained: 5, bytes: 79, maxBytes: 100 * 1048576 });
  assert.equal(get('counts').hidden, true);
  receive({ ...quietSnapshot, total: 5, retained: 5, bytes: 85 * 1048576, maxBytes: 100 * 1048576 });
  assert.equal(get('counts').hidden, false);
  assert.equal(get('memoryText').textContent, '85 / 100 MiB');
  get('statusPanel').hidden = true;
  get('counts').listeners.get('click')!({ stopPropagation() {} });
  assert.equal(get('statusPanel').hidden, false, 'the memory chip opens the status panel');
});

test('the pager hides with one page, and an empty panel says there are no logs yet', () => {
  const { get, receive } = viewer();
  const pager = new Element();
  get('pageNumber').parent = pager;
  receive({ ...quietSnapshot, total: 10, retained: 10, matched: 10, pages: 3 });
  assert.equal(pager.hidden, false);
  assert.equal(get('page').textContent, '10 matches');
  receive({ ...quietSnapshot, total: 10, retained: 10, matched: 10, pages: 1 });
  assert.equal(pager.hidden, true);
  receive({ ...quietSnapshot, total: 10, retained: 10, matched: 0 });
  assert.equal(get('page').textContent, 'No matches');
  assert.equal(get('page').textContent === 'No logs yet', false);
  receive(quietSnapshot);
  assert.equal(get('page').textContent, 'No logs yet');
});

const LONG_TRACE = 'abcdef0123456789';
const tracesReply = (...ids: string[]) => ({
  type: 'traces',
  traces: ids.map((traceId, index) => ({
    traceId,
    name: `GET /${traceId}`,
    service: 'api',
    services: ['api'],
    startMs: 1000 - index,
    durationMs: 20,
    spans: 2,
    logs: 1,
    errors: 0,
  })),
});
const traceReply = (traceId: string) => ({
  type: 'trace',
  trace: {
    traceId,
    durationMs: 20,
    services: ['api'],
    errors: 0,
    omitted: 0,
    hotspots: [],
    logs: [],
    spans: [
      {
        spanId: 'a',
        name: 'GET /x',
        service: 'api',
        kind: 'server',
        offsetMs: 0,
        durationMs: 20,
        selfMs: 20,
        depth: 0,
        error: false,
        critical: true,
        attributes: {},
        events: [],
      },
    ],
  },
});
const aiCallSummary = (spanId: string, extra: Record<string, unknown> = {}) => ({
  traceId: 't1',
  spanId,
  kind: 'model',
  operation: 'chat',
  name: 'chat gpt-4o',
  service: 'agent',
  startMs: 0,
  durationMs: 1200,
  error: false,
  hasContent: true,
  model: 'gpt-4o',
  inputTokens: 100,
  outputTokens: 20,
  ...extra,
});
const aiCallsReply = () => ({
  type: 'aiCalls',
  aiCalls: {
    calls: [
      aiCallSummary('s3'),
      aiCallSummary('s2', { kind: 'tool', operation: 'execute_tool', tool: 'get_weather', model: undefined }),
      aiCallSummary('s1', { error: true, errorMessage: '429', model: 'claude-sonnet' }),
    ],
    total: 3,
    modelCalls: 2,
    toolCalls: 1,
    agentRuns: 0,
    errors: 1,
    inputTokens: 200,
    outputTokens: 40,
    cachedTokens: 50,
    p50Ms: 1200,
    p95Ms: 1200,
    models: [
      {
        model: 'gpt-4o',
        provider: 'openai',
        calls: 1,
        errors: 0,
        inputTokens: 100,
        outputTokens: 20,
        cachedTokens: 50,
        p50Ms: 900,
        p95Ms: 1100,
      },
      {
        model: 'claude-sonnet',
        provider: 'anthropic',
        calls: 1,
        errors: 1,
        inputTokens: 100,
        outputTokens: 20,
        cachedTokens: 0,
        p50Ms: 1300,
        p95Ms: 1500,
      },
    ],
    tools: [{ tool: 'get_weather', calls: 1, errors: 0, p95Ms: 180 }],
  },
});
const aiCallReply = (spanId: string, conversation: string[], extra: Record<string, unknown> = {}) => ({
  type: 'aiCall',
  traceId: 't1',
  spanId,
  detail: {
    call: aiCallSummary(spanId, { provider: 'openai', ...extra }),
    messages: [],
    toolRuns: {},
    conversation: conversation.map((id) => ({ traceId: 't1', spanId: id })),
    position: conversation.indexOf(spanId),
  },
});
/** A viewer whose AI calls tab shows, already on that tab with its list loaded. */
function aiCallsViewer() {
  const t = viewer({}, { snapshot: { aiCalls: { calls: 3, revision: 1 } } });
  t.get('aiCalls').listeners.get('click')!();
  t.receive(aiCallsReply());
  return t;
}
const railButtonOf = (get: (id: string) => Element, key: string) =>
  get('tabRailList')
    .children.map((child) => child.children[0])
    .find((button) => button?.dataset.railKey === key)!;
const sent = (messages: Record<string, any>[]) => messages.map((message) => JSON.parse(JSON.stringify(message)));

test('the views are one per tab: a trace or a conversation is not a view of its own', () => {
  const { app, dom, get } = viewer({}, { snapshot: { aiCalls: { calls: 3, revision: 1 } } });
  for (const name of ['trace', 'aiCall']) assert.equal(isTabName(name), false, `${name} is not a view`);
  assert.equal(tabOf('aiCalls'), 'aiCalls', 'a view is its own tab');
  assert.equal(app.views.active(), 'logs');
  get('traces').listeners.get('click')!();
  app.traceView.show('abc');
  assert.equal(app.views.active(), 'traces', 'a waterfall belongs to the Traces tab');
  assert.equal(dom.body.dataset.view, 'traces');
  assert.equal(dom.body.dataset.subview, undefined);
  get('aiCalls').listeners.get('click')!();
  assert.equal(app.views.active(), 'aiCalls');
  assert.equal(dom.body.dataset.subview, undefined);
});

test('a trace opens beside the Traces list from every place that names one', () => {
  const entries: [string, (t: ReturnType<typeof viewer>) => void][] = [
    [
      'a trace row',
      ({ get }) => {
        get('traces').listeners.get('click')!();
      },
    ],
    [
      'a log row',
      ({ get }) =>
        get('logs').listeners.get('click')!(
          clickOn('.row-trace-button', { dataset: { traceId: LONG_TRACE } } as unknown as Element),
        ),
    ],
    [
      'the Trace action of an event',
      ({ get, receive }) => {
        get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
        receive({ type: 'details', id: 42, text: 'raw', exceptions: [], traceId: LONG_TRACE });
        const trace = get('inspectorBody').querySelector('.trace-button')!;
        get('inspectorBody').listeners.get('click')!(clickOn('.trace-button', trace));
      },
    ],
    [
      'the surrounding logs',
      ({ get, app, receive }) => {
        app.inspection.showContext(42);
        receive({
          type: 'context',
          id: 42,
          missing: false,
          events: [{ id: 42, message: 'timeout', level: 'error', timestamp: '12:00', stream: 'stderr' }],
        });
        receive({ type: 'details', target: 'context', id: 42, text: 'raw', exceptions: [], traceId: LONG_TRACE });
        const trace = get('contextDetails').querySelector('.trace-button')!;
        get('contextDetails').listeners.get('click')!(clickOn('.trace-button', trace));
      },
    ],
    [
      'a snapshot that opens one',
      ({ receive }) =>
        receive({
          type: 'snapshot',
          generation: 1,
          newest: 100,
          status: 'Running',
          command: '',
          running: true,
          total: 0,
          retained: 0,
          discarded: 0,
          bytes: 0,
          maxBytes: 1,
          truncated: 0,
          events: [],
          columns: [],
          page: 0,
          pages: 1,
          matched: 0,
          openTrace: LONG_TRACE.toUpperCase(),
        }),
    ],
  ];
  for (const [name, choose] of entries) {
    const t = viewer();
    const { get, app, dom, receive, messages } = t;
    choose(t);
    if (name === 'a trace row') {
      receive(tracesReply(LONG_TRACE, 'other'));
      const row = get('tracesRows').children[0];
      get('tracesRows').listeners.get('click')!({ target: { closest: () => row } });
      assert.equal(row.classList.contains('selected'), true, 'the chosen row is marked');
      assert.equal(get('tracesRows').children[1].classList.contains('selected'), false, name);
    }
    assert.equal(app.views.active(), 'traces', name);
    assert.equal(get('tracesView').hidden, false, `${name}: the list stays shown`);
    assert.equal(get('logsView').hidden, true, name);
    assert.equal(dom.body.dataset.inspector, 'trace', name);
    assert.equal(get('inspector').hidden, false, name);
    assert.equal(get('inspectorTitle').textContent, 'Trace abcdef01…6789', name);
    assert.equal(get('inspectorTitle').title, LONG_TRACE, `${name}: the tooltip has the whole id`);
    assert.equal(get('inspectorBody').children[0], get('traceView'), name);
    assert.deepEqual(
      sent(messages)
        .filter((message) => message.type === 'traces' || message.type === 'trace')
        .map((message) => message.type),
      ['traces', 'trace'],
      `${name}: the list loads, then the waterfall`,
    );
    assert.deepEqual(sent(messages).at(-1), { type: 'trace', traceId: LONG_TRACE }, name);
    receive(traceReply(LONG_TRACE));
    assert.equal(get('traceRows').children.length, 1, name);
  }
});

test('a short trace id shows whole in the inspector title, and Enter on a list row opens it', () => {
  const { get, app, receive, messages } = viewer();
  get('traces').listeners.get('click')!();
  receive(tracesReply('f1', 'f2'));
  const row = get('tracesRows').children[1];
  let prevented = false;
  get('tracesRows').listeners.get('keydown')!({
    key: 'Enter',
    target: { closest: () => row },
    preventDefault: () => (prevented = true),
  });
  assert.equal(prevented, true);
  assert.equal(get('inspectorTitle').textContent, 'Trace f2');
  assert.equal(row.classList.contains('selected'), true);
  assert.deepEqual(sent(messages).at(-1), { type: 'trace', traceId: 'f2' });
  // Choosing another trace replaces it.
  const first = get('tracesRows').children[0];
  get('tracesRows').listeners.get('click')!({ target: { closest: () => first } });
  assert.equal(get('inspectorTitle').textContent, 'Trace f1');
  assert.equal(first.classList.contains('selected'), true);
  assert.equal(row.classList.contains('selected'), false);
  assert.equal(app.views.active(), 'traces');
  receive(traceReply('f2'));
  assert.equal(get('traceRows').children.length, 0, 'the reply for the replaced trace is ignored');
  receive(traceReply('f1'));
  assert.equal(get('traceRows').children.length, 1);
});

test('a trace closes with the inspector, Escape, or leaving the tab, and a late reply is ignored', () => {
  const routes: [string, (t: ReturnType<typeof viewer>) => void][] = [
    ['the close button', ({ get }) => get('inspectorClose').listeners.get('click')!()],
    [
      'Escape in the inspector',
      ({ get }) => get('inspector').listeners.get('keydown')!({ key: 'Escape', stopPropagation() {} }),
    ],
    ['the Logs tab', ({ get }) => get('logsTab').listeners.get('click')!()],
    ['another tab', ({ get }) => get('analyze').listeners.get('click')!()],
    ['Show this trace’s logs', ({ get }) => get('traceFilter').listeners.get('click')!()],
  ];
  for (const [name, close] of routes) {
    const t = viewer();
    const { get, app, dom, receive } = t;
    get('traces').listeners.get('click')!();
    receive(tracesReply('f1', 'f2'));
    const row = get('tracesRows').children[0];
    get('tracesRows').listeners.get('click')!({ target: { closest: () => row } });
    receive(traceReply('f1'));
    assert.equal(get('traceRows').children.length, 1, name);
    close(t);
    assert.equal(get('inspector').hidden, true, name);
    assert.equal(dom.body.dataset.inspector, undefined, name);
    assert.equal(get('traceRows').children.length, 0, `${name}: the waterfall is cleared`);
    assert.equal(row.classList.contains('selected'), false, `${name}: the row is unmarked`);
    receive(traceReply('f1'));
    assert.equal(get('traceRows').children.length, 0, `${name}: a late reply is ignored`);
    if (name === 'the close button' || name.startsWith('Escape'))
      assert.equal(app.views.active(), 'traces', `${name}: the list stays`);
  }
});

test('Show this trace’s logs applies the trace to the search and leaves the Traces tab', () => {
  const { get, app, dom, receive } = viewer();
  app.traceView.show('abc123');
  receive(traceReply('abc123'));
  get('traceFilter').listeners.get('click')!();
  assert.equal(app.search.query(), 'traceId:abc123');
  assert.equal(app.views.active(), 'logs');
  assert.equal(dom.body.dataset.inspector, undefined);
});

test('an AI call opens beside the list, steps with previous and next, and closes with the inspector', () => {
  const { get, app, dom, receive, messages } = aiCallsViewer();
  const rows = () => get('aiCallRows').children;
  get('aiCallRows').listeners.get('click')!({ target: rows()[1] });
  assert.equal(app.views.active(), 'aiCalls');
  assert.equal(get('aiCallsView').hidden, false, 'the list stays shown');
  assert.equal(dom.body.dataset.inspector, 'aiCall');
  assert.equal(get('inspectorTitle').textContent, 'AI call');
  assert.equal(get('inspectorBody').children[0], get('aiCallView'));
  assert.deepEqual(sent(messages).at(-1), { type: 'aiCall', traceId: 't1', spanId: 's2' });
  receive(aiCallReply('s2', ['s1', 's2', 's3'], { kind: 'tool', operation: 'execute_tool', tool: 'get_weather' }));
  assert.equal(get('inspectorTitle').textContent, '⚙ tool get_weather');
  assert.equal(get('inspectorNav').children[0], get('aiCallNavigation'));
  assert.equal(get('aiCallPosition').textContent, '2 of 3');
  get('aiCallNext').listeners.get('click')!();
  assert.deepEqual(sent(messages).at(-1), { type: 'aiCall', traceId: 't1', spanId: 's3' });
  assert.equal(get('inspectorTitle').textContent, 'AI call', 'the call is replaced in place');
  assert.equal(dom.body.dataset.inspector, 'aiCall');
  receive(aiCallReply('s2', ['s1', 's2', 's3']));
  assert.equal(get('inspectorTitle').textContent, 'AI call', 'the reply for the call it replaced is ignored');
  receive(aiCallReply('s3', ['s1', 's2', 's3']));
  assert.equal(get('inspectorTitle').textContent, '◆ chat gpt-4o');
  get('aiCallPrevious').listeners.get('click')!();
  assert.deepEqual(sent(messages).at(-1), { type: 'aiCall', traceId: 't1', spanId: 's2' });
  // Enter on a row opens it too.
  let prevented = false;
  get('aiCallRows').listeners.get('keydown')!({
    key: 'Enter',
    target: rows()[2],
    preventDefault: () => (prevented = true),
  });
  assert.equal(prevented, true);
  assert.deepEqual(sent(messages).at(-1), { type: 'aiCall', traceId: 't1', spanId: 's1' });
  get('inspectorClose').listeners.get('click')!();
  assert.equal(get('inspector').hidden, true);
  assert.equal(dom.body.dataset.inspector, undefined);
  assert.equal(app.views.active(), 'aiCalls', 'closing leaves the list');
  receive(aiCallReply('s1', ['s1']));
  assert.equal(get('aiCallTranscript').children.length, 0, 'a late reply is ignored');
  assert.equal(get('inspector').hidden, true);
});

test('an AI call closes with Escape or when its tab is left', () => {
  for (const close of [
    ({ get }: ReturnType<typeof viewer>) =>
      get('inspector').listeners.get('keydown')!({ key: 'Escape', stopPropagation() {} }),
    ({ get }: ReturnType<typeof viewer>) => get('logsTab').listeners.get('click')!(),
  ]) {
    const t = aiCallsViewer();
    t.get('aiCallRows').listeners.get('click')!({ target: t.get('aiCallRows').children[0] });
    assert.equal(t.dom.body.dataset.inspector, 'aiCall');
    close(t);
    assert.equal(t.get('inspector').hidden, true);
    t.receive(aiCallReply('s3', ['s3']));
    assert.equal(t.get('aiCallTranscript').children.length, 0);
  }
});

test('the AI calls rail narrows the list by model and kind, shows only errors, and All calls resets it', () => {
  const { get, receive } = aiCallsViewer();
  const rows = () => get('aiCallRows').children.map((row) => row.dataset.spanId);
  assert.equal(get('tabRailTitle').textContent, 'AI calls');
  const items = get('tabRailList').children.map(
    (child) => child.children[0]?.dataset.railKey ?? child.children[0]?.textContent,
  );
  assert.deepEqual(
    items.filter((key) => key !== undefined && !displayText(key).includes(':')),
    ['all', 'Models', 'Kind', 'Show', 'errors'],
    'the items and their headings, with kinds that have no calls left out',
  );
  assert.deepEqual(
    items.filter((key) => displayText(key).includes(':')),
    ['model:gpt-4o', 'model:claude-sonnet', 'kind:model', 'kind:tool'],
  );
  const parts = (key: string) =>
    ['.rail-name', '.rail-status', '.rail-meta'].map((name) => railButtonOf(get, key).querySelector(name)?.textContent);
  assert.deepEqual(parts('model:claude-sonnet'), ['claude-sonnet', 'anthropic', '1 failed · 1']);
  assert.deepEqual(parts('model:gpt-4o'), ['gpt-4o', 'openai', '1']);
  assert.equal(railButtonOf(get, 'all').attributes['aria-current'], 'true');
  assert.deepEqual(rows(), ['s3', 's2', 's1']);
  // A model.
  railButtonOf(get, 'model:gpt-4o').listeners.get('click')!();
  assert.deepEqual(rows(), ['s3']);
  assert.equal(railButtonOf(get, 'all').attributes['aria-current'], 'false');
  assert.match(get('aiCallsStatus').textContent, / · gpt-4o only/);
  railButtonOf(get, 'model:gpt-4o').listeners.get('click')!();
  assert.deepEqual(rows(), ['s3', 's2', 's1'], 'choosing it again clears it');
  // A kind.
  railButtonOf(get, 'kind:tool').listeners.get('click')!();
  assert.deepEqual(rows(), ['s2']);
  assert.equal(railButtonOf(get, 'kind:tool').attributes['aria-current'], 'true');
  railButtonOf(get, 'kind:tool').listeners.get('click')!();
  assert.deepEqual(rows(), ['s3', 's2', 's1']);
  railButtonOf(get, 'kind:model').listeners.get('click')!();
  assert.deepEqual(rows(), ['s3', 's1']);
  railButtonOf(get, 'kind:model').listeners.get('click')!();
  // Errors only is a check that turns on and off.
  railButtonOf(get, 'errors').listeners.get('click')!();
  assert.deepEqual(rows(), ['s1']);
  assert.equal(railButtonOf(get, 'errors').attributes['aria-pressed'], 'true');
  railButtonOf(get, 'errors').listeners.get('click')!();
  assert.deepEqual(rows(), ['s3', 's2', 's1']);
  assert.equal(railButtonOf(get, 'errors').attributes['aria-pressed'], 'false');
  // All calls clears the model and the kind.
  railButtonOf(get, 'model:claude-sonnet').listeners.get('click')!();
  railButtonOf(get, 'all').listeners.get('click')!();
  assert.deepEqual(rows(), ['s3', 's2', 's1']);
  railButtonOf(get, 'kind:tool').listeners.get('click')!();
  railButtonOf(get, 'all').listeners.get('click')!();
  assert.deepEqual(rows(), ['s3', 's2', 's1']);
  assert.equal(railButtonOf(get, 'all').attributes['aria-current'], 'true');
  // A model and a kind replace each other, since a model's calls are never tool calls.
  railButtonOf(get, 'model:gpt-4o').listeners.get('click')!();
  railButtonOf(get, 'kind:tool').listeners.get('click')!();
  assert.deepEqual(rows(), ['s2']);
  assert.equal(railButtonOf(get, 'model:gpt-4o').attributes['aria-current'], 'false');
  assert.doesNotMatch(get('aiCallsStatus').textContent, /gpt-4o only/);
  railButtonOf(get, 'model:gpt-4o').listeners.get('click')!();
  assert.deepEqual(rows(), ['s3']);
  assert.equal(railButtonOf(get, 'kind:tool').attributes['aria-current'], 'false');
  railButtonOf(get, 'all').listeners.get('click')!();
  // A kind whose calls are no longer retained leaves the rail and stops narrowing the list.
  railButtonOf(get, 'kind:tool').listeners.get('click')!();
  const reply = aiCallsReply();
  reply.aiCalls.calls = reply.aiCalls.calls.filter((call) => call.kind !== 'tool');
  reply.aiCalls.total = 2;
  reply.aiCalls.toolCalls = 0;
  receive(reply);
  assert.deepEqual(rows(), ['s3', 's1']);
  assert.equal(railButtonOf(get, 'all').attributes['aria-current'], 'true');
  receive(aiCallsReply());
  // The text filter still works beside the rail.
  get('aiCallsFilter').value = 'get_weather';
  get('aiCallsFilter').listeners.get('input')!();
  assert.deepEqual(rows(), ['s2']);
  get('aiCallsFilter').value = '';
  get('aiCallsFilter').listeners.get('input')!();
  // With no calls there is nothing in the rail.
  receive({
    type: 'aiCalls',
    aiCalls: {
      calls: [],
      total: 0,
      modelCalls: 0,
      toolCalls: 0,
      agentRuns: 0,
      errors: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      models: [],
      tools: [],
    },
  });
  assert.equal(get('tabRailList').children.length, 0);
});

test('choosing a model in the AI calls rail replaces the totals with that model’s', () => {
  const { get } = aiCallsViewer();
  const tiles = () => get('aiCallsTiles').children.map((tile) => tile.children.map((part) => part.textContent));
  assert.deepEqual(
    tiles().map((tile) => tile[0]),
    ['Model calls', 'Tokens', 'Latency', 'Tool calls'],
  );
  railButtonOf(get, 'model:gpt-4o').listeners.get('click')!();
  assert.deepEqual(tiles(), [
    ['gpt-4o', '1', 'calls'],
    ['Tokens', '100 → 20', '50% of input cached'],
    ['Latency', 'p50 900 ms', 'p95 1.10 s'],
  ]);
  railButtonOf(get, 'model:claude-sonnet').listeners.get('click')!();
  assert.deepEqual(tiles()[0], ['claude-sonnet', '1', '1 failed']);
  assert.deepEqual(tiles()[1], ['Tokens', '100 → 20', 'input → output']);
  railButtonOf(get, 'model:claude-sonnet').listeners.get('click')!();
  assert.equal(tiles().length, 4, 'clearing the model brings the totals back');
});

test('the inspector shows one thing: leaving a tab closes its selection, and another kind replaces it', () => {
  const t = viewer({}, { snapshot: { aiCalls: { calls: 3, revision: 1 } } });
  const { get, app, dom, receive, messages } = t;
  const kind = () => dom.body.dataset.inspector;
  // Leaving Logs closes an open event.
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  assert.equal(kind(), 'event');
  get('traces').listeners.get('click')!();
  assert.equal(kind(), undefined);
  assert.equal(app.state.selected, undefined);
  // Leaving Traces closes an open trace.
  app.traceView.show('abc');
  assert.equal(kind(), 'trace');
  get('aiCalls').listeners.get('click')!();
  assert.equal(kind(), undefined);
  receive(aiCallsReply());
  // Leaving AI calls closes an open call.
  get('aiCallRows').listeners.get('click')!({ target: get('aiCallRows').children[0] });
  assert.equal(kind(), 'aiCall');
  get('logsTab').listeners.get('click')!();
  assert.equal(kind(), undefined);
  // A trace opened from an open call replaces it, and the reverse.
  get('aiCalls').listeners.get('click')!();
  get('aiCallRows').listeners.get('click')!({ target: get('aiCallRows').children[0] });
  receive(aiCallReply('s3', ['s3']));
  get('aiCallTrace').listeners.get('click')!();
  assert.equal(kind(), 'trace');
  assert.equal(app.views.active(), 'traces');
  assert.equal(get('inspectorBody').children[0], get('traceView'));
  assert.equal(get('aiCallTranscript').children.length, 0, 'the call is forgotten');
  receive({
    type: 'trace',
    trace: {
      ...traceReply('t1').trace,
      spans: [
        {
          ...traceReply('t1').trace.spans[0],
          spanId: 's3',
          genAi: { kind: 'model', label: 'gpt-4o', inputTokens: 1, outputTokens: 1 },
        },
      ],
    },
  });
  const chip = get('traceRows').children[0].children[0].children[0].children[1];
  get('traceRows').listeners.get('click')!({ target: chip });
  assert.equal(kind(), 'aiCall');
  assert.equal(app.views.active(), 'aiCalls');
  assert.equal(get('inspectorBody').children[0], get('aiCallView'));
  assert.equal(get('traceRows').children.length, 0, 'the trace is forgotten');
  assert.deepEqual(sent(messages).at(-1), { type: 'aiCall', traceId: 't1', spanId: 's3' });
});

/** The panel's clock and timers, for views that refresh at most once per interval. */
function clock(runtime: ReturnType<typeof viewer>['runtime'], timers: Map<number, () => void>) {
  const scope = runtime as Record<string, any>;
  let now = 1_000_000;
  scope.fakeNow = () => now;
  runInContext('Date.now = () => globalThis.fakeNow()', runtime);
  const delays: number[] = [];
  const schedule = scope.setTimeout as (callback: () => void, delay?: number) => number;
  scope.setTimeout = (callback: () => void, delay?: number) => {
    delays.push(delay ?? 0);
    return schedule(callback, delay);
  };
  return {
    delays,
    advance: (ms: number) => {
      now += ms;
    },
    /** Timers started by `act`, run at once. */
    fireNew(act: () => void) {
      const before = new Set(timers.keys());
      act();
      const started = [...timers.keys()].filter((id) => !before.has(id));
      for (const id of started) {
        const callback = timers.get(id);
        timers.delete(id);
        callback?.();
      }
      return started.length;
    },
  };
}

const emptyAnalysis = {
  rate: [],
  errors: [],
  latency: [],
  statusCodes: [],
  patterns: [],
  errorGroups: [],
  range: {},
  summary: { events: 1, errors: 0, sources: 1, outside: 0 },
};
const analysisRequests = (messages: Record<string, any>[]) => messages.filter((message) => message.type === 'analysis');

test('Analyze shows only the answer to its latest request', () => {
  const { get, app, receive, messages } = viewer();
  get('analyze').listeners.get('click')!();
  app.search.setQuery('status:500', true);
  const [first, second] = analysisRequests(messages).slice(-2);
  assert.equal(second.requestId, first.requestId + 1);
  assert.equal(second.query, 'status:500');
  receive({ type: 'analysis', requestId: first.requestId, analysis: emptyAnalysis });
  assert.equal(get('analysisStatus').textContent, 'Loading analysis…', 'the answer to the older filter is ignored');
  receive({ type: 'analysis', requestId: second.requestId, analysis: emptyAnalysis });
  assert.match(get('analysisStatus').textContent, /^Logs matching status:500/);
});

test('Analyze asks again as logs arrive, at most every five seconds, and only while it is shown', () => {
  const { get, app, receive, messages, runtime, timers } = viewer({ server: '', query: '', levels: undefined });
  const time = clock(runtime, timers);
  const snapshot = (newest: number) => () => receive({ ...railSnapshot, newest });
  get('analyze').listeners.get('click')!();
  const requests = () => analysisRequests(messages);
  const first = requests().at(-1)!;
  receive({ type: 'analysis', requestId: first.requestId, analysis: emptyAnalysis });
  const status = get('analysisStatus').textContent;
  assert.equal(time.fireNew(snapshot(100)), 0, 'the same logs, nothing to ask');
  assert.equal(requests().length, 1);

  assert.equal(time.fireNew(snapshot(101)), 1);
  assert.equal(time.delays.at(-1), 5000, 'asked for just now, so it waits the interval out');
  assert.equal(requests().length, 2);
  assert.equal(requests().at(-1)!.requestId, first.requestId + 1);
  assert.equal(get('analysisStatus').textContent, status, 'a background request leaves the status alone');

  // An answer still on its way is not interrupted; the next snapshot asks again, even with no newer logs.
  assert.equal(time.fireNew(snapshot(102)), 1);
  assert.equal(requests().length, 2);
  receive({ type: 'analysis', requestId: requests().at(-1)!.requestId, analysis: emptyAnalysis });
  assert.equal(time.fireNew(snapshot(102)), 1);
  assert.equal(requests().length, 3);

  // Once the interval has passed, it asks at once.
  receive({ type: 'analysis', requestId: requests().at(-1)!.requestId, analysis: emptyAnalysis });
  time.advance(6000);
  time.fireNew(snapshot(103));
  assert.equal(time.delays.at(-1), 0);
  assert.equal(requests().length, 4);
  receive({ type: 'analysis', requestId: requests().at(-1)!.requestId, analysis: emptyAnalysis });

  // Another view does not refresh Analyze, and leaving it cancels what was waiting.
  const count = requests().length;
  get('logsTab').listeners.get('click')!();
  assert.equal(time.fireNew(snapshot(104)), 0);
  get('analyze').listeners.get('click')!();
  receive({ type: 'analysis', requestId: requests().at(-1)!.requestId, analysis: emptyAnalysis });
  const waiting = requests().length;
  assert.equal(waiting, count + 1);
  time.advance(6000);
  const before = new Set(timers.keys());
  receive({ ...railSnapshot, newest: 105 });
  get('logsTab').listeners.get('click')!();
  for (const id of [...timers.keys()].filter((id) => !before.has(id))) timers.get(id)!();
  assert.equal(requests().length, waiting, 'a refresh that comes due after leaving Analyze asks nothing');
  assert.equal(app.views.active(), 'logs');
});

test('Analyze does not refresh while a time window is being chosen on its chart', () => {
  const { get, receive, messages, runtime, timers } = viewer();
  const time = clock(runtime, timers);
  const from = Date.parse('2026-10-04T12:00:00Z');
  get('analyze').listeners.get('click')!();
  receive({
    type: 'analysis',
    requestId: analysisRequests(messages).at(-1)!.requestId,
    analysis: {
      ...emptyAnalysis,
      rate: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: 10, anomalous: false })),
      errors: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: 0, anomalous: false })),
      warnings: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: 1 })),
      range: { from, to: from + 4 * 60000 },
      summary: { events: 40, errors: 0, sources: 1, outside: 0 },
    },
  });
  const count = () => analysisRequests(messages).length;
  const svg = get('analysisContent').querySelectorAll('.volume-chart')[0];
  svg.listeners.get('pointerdown')!({ button: 0, clientX: 40 });
  time.advance(6000);
  time.fireNew(() => receive({ ...railSnapshot, newest: 101 }));
  assert.equal(count(), 1, 'a window being dragged is not redrawn under the pointer');
  svg.listeners.get('pointermove')!({ clientX: 110 });
  svg.listeners.get('pointerup')!({ clientX: 110 });
  time.fireNew(() => receive({ ...railSnapshot, newest: 102 }));
  assert.equal(count(), 1, 'nor is a window that is chosen');
});

test('a failed analysis says so, and neither a snapshot nor an old failure replaces that', () => {
  const { get, receive, messages } = viewer();
  get('analyze').listeners.get('click')!();
  const request = analysisRequests(messages).at(-1)!.requestId;
  receive({ ...railSnapshot });
  assert.equal(get('analysisStatus').textContent, 'Loading analysis…', 'a snapshot leaves the loading note');
  receive({ type: 'viewError', view: 'analysis', requestId: request - 1, message: 'old' });
  assert.equal(get('analysisStatus').textContent, 'Loading analysis…', 'a failure of an older request is ignored');
  receive({ type: 'viewError', view: 'analysis', requestId: request, message: 'out of memory' });
  assert.equal(get('analysisStatus').textContent, 'Could not analyze these logs: out of memory');
  receive({ ...railSnapshot, generation: 2 });
  assert.equal(get('analysisStatus').textContent, 'Could not analyze these logs: out of memory');
  receive({ type: 'analysis', requestId: request, analysis: emptyAnalysis });
  assert.match(get('analysisStatus').textContent, /^Logs matching timeout/, 'the next answer replaces the error');
});

test('the Traces list loads again when spans arrive, keeps its rows when nothing changed, and reports a failure', () => {
  const { get, receive, messages, runtime, timers } = viewer();
  const time = clock(runtime, timers);
  const trace = (traceId: string, errors = 0) => ({
    traceId,
    name: `GET /${traceId}`,
    service: 'api',
    services: ['api'],
    startMs: 1000,
    durationMs: 10,
    spans: 1,
    logs: 0,
    errors,
  });
  const requests = () => messages.filter((message) => message.type === 'traces').length;
  get('traces').listeners.get('click')!();
  receive({ type: 'traces', traces: [trace('f1'), trace('f2')] });
  const rows = get('tracesRows').children;
  const spans = (tracesRevision: number) => () => receive({ ...railSnapshot, tracesRevision });
  assert.equal(time.fireNew(spans(0)), 0, 'nothing changed');
  assert.equal(time.fireNew(spans(1)), 1);
  assert.equal(time.delays.at(-1), 5000);
  assert.equal(requests(), 2, 'a changed revision asks for the list again');
  receive({ type: 'traces', traces: [trace('f1'), trace('f2')] });
  assert.equal(get('tracesRows').children, rows, 'an unchanged list is not drawn again');

  // The row holding focus keeps it through a redraw.
  get('tracesRows').children[1].focus();
  time.fireNew(spans(2));
  receive({ type: 'traces', traces: [trace('f1'), trace('f2', 1)] });
  assert.notEqual(get('tracesRows').children, rows);
  assert.equal(get('tracesRows').children[1].dataset.traceId, 'f2');
  assert.equal(get('tracesRows').children[1].focusCalls.length, 1);

  time.fireNew(spans(3));
  receive({ type: 'viewError', view: 'traces', message: 'store unavailable' });
  assert.equal(get('tracesStatus').textContent, 'Could not load traces: store unavailable');
  receive({ type: 'traces', traces: [trace('f1'), trace('f2', 1)] });
  assert.match(get('tracesStatus').textContent, /^2 recent traces/, 'the next answer replaces the failure');

  // Another view does not refresh the list.
  get('logsTab').listeners.get('click')!();
  assert.equal(time.fireNew(spans(4)), 0);
});

const waterfallSpan = (spanId: string, depth: number, extra: Record<string, unknown> = {}) => ({
  spanId,
  name: `op ${spanId}`,
  service: 'api',
  kind: 'server',
  offsetMs: depth * 10,
  durationMs: 40,
  selfMs: 30,
  depth,
  error: false,
  critical: depth === 0,
  attributes: {},
  events: [],
  ...extra,
});
const waterfall = (extra: Record<string, unknown> = {}) => ({
  traceId: 'abc123',
  durationMs: 50,
  services: ['api'],
  errors: 0,
  omitted: 0,
  hotspots: [],
  spans: [waterfallSpan('a', 0), waterfallSpan('b', 1), waterfallSpan('c', 1)],
  logs: [],
  ...extra,
});
const spanTarget = (row: Element) => ({
  target: { closest: (selector: string) => (selector === '.trace-span' ? row : undefined) },
});
const spanKey = (key: string, row: Element) => {
  const event = { key, target: row, prevented: false, preventDefault: () => (event.prevented = true) };
  return event;
};
const spanReply = (spanId: string, extra: Record<string, unknown> = {}) => ({
  type: 'span',
  traceId: 'abc123',
  spanId,
  detail: {
    traceId: 'abc123',
    spanId,
    parentSpanId: 'a',
    name: `op ${spanId}`,
    service: 'api',
    kind: 'server',
    scope: 'http-lib',
    startMs: 0,
    durationMs: 40,
    selfMs: 30,
    error: false,
    attributes: { 'http.route': '/x', retries: 2, 'db.statement': 'x'.repeat(200) },
    events: [
      { offsetMs: 25, name: 'retry', attributes: { attempt: 2 } },
      { offsetMs: 30, name: 'done', attributes: {} },
    ],
    ...extra,
  },
});
const detailOf = (get: (id: string) => Element) =>
  get('traceRows').children.find((row) => row.className === 'trace-detail')!;

test('a span row opens its details on a click, with every attribute and event from the host', () => {
  const { get, app, receive, messages } = viewer();
  app.traceView.show('abc123');
  receive({ type: 'trace', trace: waterfall() });
  const rows = () => get('traceRows').children;
  assert.deepEqual(
    rows().map((row) => [row.dataset.spanId, row.tabIndex, row.attributes['aria-expanded']]),
    [
      ['a', 0, 'false'],
      ['b', -1, 'false'],
      ['c', -1, 'false'],
    ],
    'the first span is the one tab stop',
  );
  get('traceRows').listeners.get('click')!(spanTarget(rows()[1]));
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'span', traceId: 'abc123', spanId: 'b' });
  assert.deepEqual(
    rows().map((row) => [row.dataset.spanId ?? row.className, row.tabIndex, row.attributes['aria-expanded']]),
    [
      ['a', -1, 'false'],
      ['b', 0, 'true'],
      ['trace-detail', -1, undefined],
      ['c', -1, 'false'],
    ],
    'the open span is the tab stop, with its details directly under it',
  );
  assert.equal(rows()[1].focusCalls.length, 1, 'focus stays on the row that was opened');
  assert.equal(detailOf(get).querySelector('.trace-detail-note')!.textContent, 'Loading…');
  assert.deepEqual(
    detailOf(get)
      .querySelector('.trace-detail-actions')!
      .children.map((button) => [button.dataset.spanAction, button.textContent]),
    [
      ['logs', 'Show this span’s logs'],
      ['copyId', 'Copy span ID'],
      ['copy', 'Copy span'],
    ],
  );

  // Replies for another span or trace are not for this one.
  receive(spanReply('c'));
  receive({ ...spanReply('b'), traceId: 'other' });
  assert.equal(detailOf(get).querySelector('.trace-detail-note')!.textContent, 'Loading…');
  receive(spanReply('b'));
  const content = detailOf(get).children[0];
  assert.match(
    content.querySelector('.trace-detail-facts')!.textContent,
    /^api · server · 40 ms, 30 ms of it its own · starts at \+10 ms · http-lib$/,
  );
  assert.deepEqual(
    content.children.map((child) => child.textContent || child.className),
    [
      content.children[0].textContent,
      'trace-detail-actions',
      'Attributes',
      '',
      'Events · 2',
      '+25 ms · retry',
      '',
      '+30 ms · done',
    ].map((text, index) => (index === 3 || index === 6 ? content.children[index].className : text)),
  );
  const names = (list: Element) => list.querySelectorAll('.event-field-name').map((name) => name.textContent);
  const lists = content.querySelectorAll('.event-fields');
  assert.deepEqual(names(lists[0]), ['span id', 'parent span id', 'http.route', 'retries', 'db.statement']);
  assert.equal(lists[0].attributes['aria-label'], 'Span attributes');
  assert.equal(
    lists[0].querySelectorAll('.event-field-value')[4].textContent,
    'x'.repeat(200),
    'a long value is kept whole',
  );
  assert.equal(lists[1].attributes['aria-label'], 'Attributes of retry');
  assert.equal(lists.length, 2, 'an event with no attributes has no list');
  assert.equal(content.querySelectorAll('.field-filter').length, 0, 'span details offer no log filters');

  // Selecting text inside the details does not close them.
  get('traceRows').listeners.get('click')!({
    target: { closest: (selector: string) => (selector === '.trace-detail' ? content : undefined) },
  });
  assert.ok(detailOf(get));
});

test('a span that is gone or fails to load says so in its details', () => {
  const { get, app, receive } = viewer();
  app.traceView.show('abc123');
  receive({ type: 'trace', trace: waterfall() });
  get('traceRows').listeners.get('click')!(spanTarget(get('traceRows').children[1]));
  receive({ type: 'span', traceId: 'abc123', spanId: 'b' });
  assert.equal(detailOf(get).querySelector('.trace-detail-note')!.textContent, 'This span is no longer retained.');
  assert.equal(detailOf(get).querySelectorAll('.event-fields').length, 0);
  assert.equal(detailOf(get).querySelector('.trace-detail-actions')!.children.length, 3, 'its actions stay');
  get('traceRows').listeners.get('click')!(spanTarget(get('traceRows').children[3]));
  receive({ type: 'viewError', view: 'span', traceId: 'abc123', spanId: 'b', message: 'old' });
  assert.equal(detailOf(get).querySelector('.trace-detail-note')!.textContent, 'Loading…', 'for another span');
  receive({ type: 'viewError', view: 'span', traceId: 'abc123', spanId: 'c', message: 'store closed' });
  assert.equal(
    detailOf(get).querySelector('.trace-detail-note')!.textContent,
    'Could not load this span: store closed',
  );
  assert.equal(get('traceRows').children.filter((row) => row.className === 'trace-detail').length, 1);
});

test('span rows work from the keyboard: arrows move the tab stop, Enter and Space open and close', () => {
  const { get, app, receive, messages } = viewer();
  app.traceView.show('abc123');
  receive({ type: 'trace', trace: waterfall() });
  const rows = () => get('traceRows').children;
  const press = (key: string, row: Element) => {
    const event = spanKey(key, row);
    get('traceRows').listeners.get('keydown')!(event);
    return event;
  };
  const [a, b, c] = rows();
  assert.equal(press('ArrowUp', a).prevented, false, 'nothing above the first');
  assert.equal(press('ArrowDown', a).prevented, true);
  assert.deepEqual([a.tabIndex, b.tabIndex, c.tabIndex], [-1, 0, -1]);
  assert.equal(b.focusCalls.length, 1);
  press('End', b);
  assert.deepEqual([a.tabIndex, b.tabIndex, c.tabIndex], [-1, -1, 0]);
  assert.equal(press('ArrowDown', c).prevented, false, 'nothing below the last');
  press('ArrowUp', c);
  assert.equal(b.focusCalls.length, 2);
  press('Home', b);
  assert.equal(a.focusCalls.length, 1);
  assert.equal(press('x', a).prevented, false);

  const open = press('Enter', a);
  assert.equal(open.prevented, true);
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'span', traceId: 'abc123', spanId: 'a' });
  assert.equal(rows()[0].attributes['aria-expanded'], 'true');
  assert.equal(rows()[0].focusCalls.length, 1, 'the redrawn row keeps focus');
  assert.equal(rows()[1].className, 'trace-detail');
  const messageCount = messages.length;
  press('Enter', rows()[0]);
  assert.equal(rows()[0].attributes['aria-expanded'], 'false');
  assert.equal(
    rows().some((row) => row.className === 'trace-detail'),
    false,
  );
  assert.ok(rows()[0].focusCalls.length >= 1, 'closing returns focus to the row');
  assert.equal(messages.length, messageCount, 'closing asks the host for nothing');
  press(' ', rows()[1]);
  assert.equal(rows()[1].attributes['aria-expanded'], 'true');
  // A key pressed on a button inside the details is not a row's.
  const inner = spanKey('Enter', { classList: { contains: () => false } } as unknown as Element);
  get('traceRows').listeners.get('keydown')!(inner);
  assert.equal(inner.prevented, false);
});

test('a span’s buttons show its logs or copy its ids and JSON, and the trace has Copy trace ID', () => {
  const { get, app, receive, messages } = viewer();
  app.traceView.show('ABC123');
  receive({ type: 'trace', trace: waterfall() });
  get('traceRows').listeners.get('click')!(spanTarget(get('traceRows').children[1]));
  receive(spanReply('b'));
  const button = (action: string) =>
    detailOf(get)
      .querySelector('.trace-detail-actions')!
      .children.find((child) => child.dataset.spanAction === action)!;
  const press = (action: string) =>
    get('traceRows').listeners.get('click')!({
      target: { closest: (selector: string) => (selector === '[data-span-action]' ? button(action) : undefined) },
    });
  press('copyId');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: 'copySpan',
    traceId: 'abc123',
    spanId: 'b',
    whole: false,
  });
  press('copy');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: 'copySpan',
    traceId: 'abc123',
    spanId: 'b',
    whole: true,
  });
  assert.ok(detailOf(get), 'copying leaves the details open');
  get('traceCopyId').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'copySpan', traceId: 'abc123' });
  press('logs');
  assert.equal(app.views.active(), 'logs');
  assert.equal(app.search.query(), 'traceId:abc123 spanId:b');
});

test('an open waterfall loads again as spans arrive, keeps the open span, and reports a failure', () => {
  const { get, app, receive, messages, runtime, timers } = viewer();
  const time = clock(runtime, timers);
  const requests = () => messages.filter((message) => message.type === 'trace').length;
  app.traceView.show('abc123');
  receive({ type: 'trace', trace: waterfall() });
  get('traceRows').listeners.get('click')!(spanTarget(get('traceRows').children[1]));
  receive(spanReply('b'));
  const rows = get('traceRows').children;
  const revision = (tracesRevision: number) => () => receive({ ...railSnapshot, tracesRevision });
  assert.equal(time.fireNew(revision(0)), 0);
  assert.equal(requests(), 1);
  assert.ok(time.fireNew(revision(1)) >= 1, 'the open list and the waterfall both follow');
  assert.equal(requests(), 2, 'a changed revision asks for the trace again');
  receive({ type: 'trace', trace: waterfall() });
  assert.equal(get('traceRows').children, rows, 'an unchanged trace is not drawn again');
  assert.ok(detailOf(get).querySelector('.event-fields'), 'its open span keeps what it showed');

  time.fireNew(revision(2));
  receive({
    type: 'trace',
    trace: waterfall({ spans: [...waterfall().spans, waterfallSpan('d', 2)], durationMs: 60 }),
  });
  assert.deepEqual(
    get('traceRows').children.map((row) => row.dataset.spanId ?? row.className),
    ['a', 'b', 'trace-detail', 'c', 'd'],
  );
  assert.equal(get('traceRows').children[1].attributes['aria-expanded'], 'true');
  // A span that has left the store takes its details with it.
  time.fireNew(revision(3));
  receive({ type: 'trace', trace: waterfall({ spans: [waterfallSpan('a', 0), waterfallSpan('c', 1)], omitted: 1 }) });
  assert.deepEqual(
    get('traceRows').children.map((row) => row.dataset.spanId ?? row.className),
    ['a', 'c'],
  );
  receive({ type: 'viewError', view: 'trace', traceId: 'other', message: 'not this one' });
  assert.match(get('traceStatus').textContent, /spans/);
  receive({ type: 'viewError', view: 'trace', traceId: 'abc123', message: 'store closed' });
  assert.equal(get('traceStatus').textContent, 'Could not load this trace: store closed');
});

const errorGroupsOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    key: `g${index}`,
    message: `failure ${index}`,
    count: count - index,
    sampleIds: [],
    trend: [],
    query: `message:"failure ${index}"`,
  }));

test('the inspector hands the open error to an agent with Investigate', () => {
  const { get, messages, receive } = viewer();
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  receive({ type: 'details', id: 42, text: 'raw', exceptions: [] });
  const notError = get('inspectorBody').querySelector('.event-details')!.querySelector('.investigate-button')!;
  assert.equal(
    notError.getAttribute('aria-disabled'),
    'true',
    'an event that is not an error has nothing to watch for',
  );
  assert.match(notError.title, /not an error/);
  receive({ type: 'details', id: 42, text: 'raw', exceptions: [], error: true });
  const button = get('inspectorBody').querySelector('.event-details')!.querySelector('.investigate-button')!;
  assert.equal(button.querySelector('.event-action-label')?.textContent, 'Investigate');
  assert.equal(button.getAttribute('aria-disabled'), null);
  get('inspectorBody').listeners.get('click')!(clickOn('.investigate-button', button));
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'investigate', id: 42, from: 'inspector' });
});

test('Analyze lists Investigate beside an error group and hands its newest event and search to an agent', () => {
  const { get, receive, messages } = viewer();
  get('analyze').listeners.get('click')!();
  receive({
    type: 'analysis',
    requestId: analysisRequests(messages).at(-1)!.requestId,
    analysis: {
      ...emptyAnalysis,
      errorGroups: [
        { ...errorGroupsOf(1)[0], sampleIds: [4, 9] },
        { ...errorGroupsOf(2)[1], sampleIds: [] },
      ],
    },
  });
  const buttons = get('analysisContent').querySelectorAll('.group-investigate');
  assert.equal(buttons.length, 1, 'a group with no event to start from has nothing to investigate');
  assert.equal(buttons[0].textContent, 'Investigate');
  get('analysisContent').listeners.get('click')!({ target: buttons[0] });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: 'investigate',
    id: 9,
    from: 'analyze',
    query: 'message:"failure 0"',
  });
});

test('a status code that is not three digits is a plain row, not a button that does nothing', () => {
  const { get, receive, messages } = viewer();
  get('analyze').listeners.get('click')!();
  receive({
    type: 'analysis',
    requestId: analysisRequests(messages).at(-1)!.requestId,
    analysis: {
      ...emptyAnalysis,
      statusCodes: [
        { code: '404', count: 3 },
        { code: 'ERR', count: 2 },
      ],
    },
  });
  const [coded, other] = get('analysisContent').querySelectorAll('.bar-row');
  assert.equal(coded.className, 'bar-row');
  assert.equal(coded.dataset.term, 'status:404');
  assert.match(coded.title, /Click to show/);
  assert.equal(other.className, 'bar-row static');
  assert.equal(other.dataset.term, undefined);
  assert.doesNotMatch(other.title, /Click/);
});

test('Analyze lists 20 error groups with Show all N, and keeps showing all as it refreshes', () => {
  const { get, receive, messages } = viewer();
  get('analyze').listeners.get('click')!();
  const answer = (groups: number) =>
    receive({
      type: 'analysis',
      requestId: analysisRequests(messages).at(-1)!.requestId,
      analysis: { ...emptyAnalysis, errorGroups: errorGroupsOf(groups) },
    });
  const groupRows = () => get('analysisContent').querySelectorAll('.group-row');
  const showAll = () => get('analysisContent').querySelectorAll('.show-more')[0];
  answer(25);
  assert.equal(groupRows().length, 20);
  assert.equal(showAll().textContent, 'Show all 25');
  assert.equal(showAll().dataset.term, undefined, 'it is not a way into the logs');
  assert.equal(showAll().dataset.source, undefined);
  showAll().listeners.get('click')!();
  assert.equal(groupRows().length, 25);
  assert.equal(showAll(), undefined, 'the button removes itself');
  // A later answer keeps showing all of them.
  answer(26);
  assert.equal(groupRows().length, 26);
  assert.equal(showAll(), undefined);
  // Once 20 or fewer remain, the choice is forgotten.
  answer(5);
  assert.equal(groupRows().length, 5);
  answer(30);
  assert.equal(groupRows().length, 20);
  assert.equal(showAll().textContent, 'Show all 30');
});

test('a waterfall lists logs of spans it leaves out under their own heading', () => {
  const { get, app, receive } = viewer();
  app.traceView.show('abc123');
  receive({
    type: 'trace',
    trace: waterfall({
      omitted: 1,
      logs: [
        { id: 1, level: 'info', message: 'from a span left out', offsetMs: 5, spanId: 'zz', spanOmitted: true },
        { id: 2, level: 'info', message: 'no span', offsetMs: 6 },
        { id: 3, level: 'info', message: 'from a span shown', offsetMs: 7, spanId: 'b' },
      ],
    }),
  });
  const rows = get('traceRows').children;
  assert.deepEqual(
    rows.map((row) => row.dataset.spanId ?? row.className),
    ['a', 'b', 'trace-log', 'c', 'trace-section', 'trace-log', 'trace-section', 'trace-log'],
  );
  assert.equal(rows[4].children[0].textContent, 'Logs of spans not shown');
  assert.equal(rows[6].children[0].textContent, 'Logs not linked to a received span');
});

test('a waterfall says when it read only the newest logs of its trace', () => {
  const { get, app, receive } = viewer();
  app.traceView.show('abc123');
  const logs = [{ id: 1, level: 'info', message: 'one', offsetMs: 1 }];
  receive({ type: 'trace', trace: waterfall({ logs, omitted: 1 }) });
  assert.doesNotMatch(get('traceStatus').textContent, /logs shown/);
  receive({ type: 'trace', trace: waterfall({ logs, omitted: 1, logsLimited: true }) });
  assert.match(get('traceStatus').textContent, /spans shown · Newest 1 logs shown$/);
  receive({ type: 'trace', trace: waterfall({ spans: [], logs, logsLimited: true }) });
  assert.match(get('traceStatus').textContent, /No spans were received for it\. Newest 1 logs shown\.$/);
});

test('the Traces list says when it holds the newest 200 of more traces', () => {
  const { get, receive } = viewer();
  const trace = (index: number) => ({
    traceId: `t${index}`,
    name: `GET /${index}`,
    service: 'api',
    services: ['api'],
    startMs: 1000,
    durationMs: 10,
    spans: 1,
    logs: 0,
    errors: 0,
  });
  get('traces').listeners.get('click')!();
  const list = Array.from({ length: 200 }, (_, index) => trace(index));
  receive({ type: 'traces', traces: list, total: 300 });
  assert.match(get('tracesStatus').textContent, /^Newest 200 of 300 traces · 0 with errors/);
  receive({ type: 'traces', traces: list, total: 350 });
  assert.match(get('tracesStatus').textContent, /^Newest 200 of 350 traces/, 'the count follows');
  receive({ type: 'traces', traces: list, total: 200 });
  assert.match(get('tracesStatus').textContent, /^200 recent traces/, 'nothing is cut once the count matches');
  receive({ type: 'traces', traces: [trace(1), trace(2)] });
  assert.match(get('tracesStatus').textContent, /^2 recent traces/, 'a short list is not cut');
});

test('an agent session shows what it did on its second line, under the agent icon', () => {
  const { get, receive } = viewer({ server: 'agent:claude-code' });
  receive({
    ...railSnapshot,
    servers: [
      ...railSnapshot.servers,
      { id: 'agent:claude-code', label: 'Claude Code', status: 'running', activeSessions: 1, kind: 'agent' },
    ],
    sessions: [
      {
        id: 'c1',
        serverId: 'agent:claude-code',
        server: 'Claude Code',
        command: 'Fix the checkout 500',
        status: 'running',
        startedAt: 1,
        sourceKind: 'agent',
        cwd: '/work/shop',
        detail: '2h 14m · 3 tools · 1 failed',
        tooltip: 'Tokens\t1.0k in · 100 out · 41.1M cached\nModel\tclaude-opus-5-5',
      },
    ],
  });
  const view = rail(get);
  assert.ok(view.row('agent:claude-code'), 'listed as a source');
  const run = view.runs().find((button) => button.dataset.runId === 'c1')!;
  assert.ok(run.classList.contains('stacked'));
  assert.equal(run.querySelector('.rail-name')!.textContent, 'Fix the checkout 500');
  assert.match(run.querySelector('.rail-status')!.textContent!, /2h 14m · 3 tools · 1 failed$/);
  assert.equal(
    run.title,
    'Status\trunning\nTokens\t1.0k in · 100 out · 41.1M cached\nModel\tclaude-opus-5-5\nFolder\t/work/shop',
    'the tooltip says only what the row does not',
  );
});

test('an agent session read again from its start shows its tokens once they are read', () => {
  const { get, receive } = viewer({ server: 'agent:claude-code' });
  const snapshot = (detail?: string, tooltip?: string) => ({
    ...railSnapshot,
    servers: [
      ...railSnapshot.servers,
      { id: 'agent:claude-code', label: 'Claude Code', status: 'exited', activeSessions: 0, kind: 'agent' },
    ],
    sessions: [
      {
        id: 'c1',
        serverId: 'agent:claude-code',
        server: 'Claude Code',
        command: 'Fix the checkout 500',
        status: 'exited',
        startedAt: 1,
        sourceKind: 'agent',
        ...(detail ? { detail } : {}),
        ...(tooltip ? { tooltip } : {}),
      },
    ],
  });
  // Its first lines are read before the replies that count its tokens.
  receive(snapshot('1s', 'Model\tclaude-opus-5-5'));
  receive(snapshot('3s · 1 tool', 'Tokens\t10 in · 20 out\nModel\tclaude-opus-5-5'));
  const run = rail(get)
    .runs()
    .find((button) => button.dataset.runId === 'c1')!;
  assert.match(run.querySelector('.rail-status')!.textContent!, /3s · 1 tool$/);
  assert.equal(run.title, 'Status\texited\nTokens\t10 in · 20 out\nModel\tclaude-opus-5-5');
});

test("an agent's sessions are listed newest first, whatever order they first logged in", () => {
  const { get, receive } = viewer({ server: 'agent:claude-code' });
  const session = (id: string, startedAt: number) => ({
    id,
    serverId: 'agent:claude-code',
    server: 'Claude Code',
    command: id,
    status: 'exited',
    startedAt,
    sourceKind: 'agent',
  });
  receive({
    ...railSnapshot,
    servers: [
      ...railSnapshot.servers,
      { id: 'agent:claude-code', label: 'Claude Code', status: 'exited', activeSessions: 0, kind: 'agent' },
    ],
    sessions: [session('middle', 2), session('oldest', 1), session('newest', 3)],
  });
  assert.deepEqual(
    rail(get)
      .runs()
      .map((button) => button.dataset.runId)
      .filter(Boolean),
    ['newest', 'middle', 'oldest'],
  );
});

test('an agent session, and its agent, can be read again from the start', () => {
  const { get, messages, receive } = viewer({ server: 'agent:codex' });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  receive({
    ...railSnapshot,
    servers: [
      ...railSnapshot.servers,
      { id: 'agent:codex', label: 'Codex', status: 'exited', activeSessions: 0, kind: 'agent' },
    ],
    sessions: [
      {
        id: 'x1',
        serverId: 'agent:codex',
        server: 'Codex',
        command: 'Add retries',
        status: 'exited',
        startedAt: 1,
        sourceKind: 'agent',
      },
    ],
  });
  const view = rail(get);
  const source = view.actions('agent:codex');
  assert.deepEqual(
    source.map((button) => button.attributes['aria-label']),
    ["Read Codex's sessions again from their start", 'Remove Codex and its logs'],
  );
  source[0].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'reloadAgentSessions', serverId: 'agent:codex' });
  const [row] = view.list.querySelectorAll('.run-option-row');
  row.querySelector('.run-reload')!.listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'reloadAgentSessions', sessionId: 'x1' });
  assert.ok(row.querySelector('.run-remove'), 'a finished session can still be removed');
});
