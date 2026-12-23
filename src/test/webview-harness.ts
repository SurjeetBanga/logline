import * as path from 'node:path';
import assert from 'node:assert/strict';
import { setMaxListeners } from 'node:events';
import { afterEach } from 'node:test';
import { type Context, createContext, runInContext } from 'node:vm';
import { reflectAria } from './aria-reflection';
import type { buildEventDetails } from '../webview/inspection/details';
import type { createViewer } from '../webview/viewer';

// What the Logs panel's tests share: a fake DOM, `viewer()`, which starts the panel against it, and
// replies and snapshots that tests of several parts of the panel use.

// A minimal DOM adapter checks the real webview's message/state transitions.
// It does not simulate layout; visual verification still needs a browser.
export class Element {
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
  /** Its own text, without its children's; setting it takes the children away, as in a page. */
  private ownText = '';
  get textContent(): string {
    return this.ownText;
  }
  set textContent(text: string) {
    this.ownText = text;
    if (this.children.length) this.children = [];
  }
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
  append(...nodes: (Element | string)[]) {
    const children = nodes.map((node) =>
      typeof node === 'string' ? Object.assign(new Element(), { textContent: node }) : node,
    );
    for (const child of children) child.parent = this;
    this.children.push(...children);
  }
  prepend(...children: Element[]) {
    for (const child of children) child.parent = this;
    this.children.unshift(...children);
  }
  replaceChildren(...children: (Element | string)[]) {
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
  static {
    reflectAria(Element);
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
  remove() {
    this.parent?.removeChild(this);
  }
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
export const suggested = (list: Element) => list.children.map((item) => item.children[0].textContent);

/** A click whose target answers only the one selector that `closest` is asked for. */
export const clickOn = (selector: string, target: Element | undefined) => ({
  target: { closest: (wanted: string) => (wanted === selector ? target : undefined) },
});

export const eventRow = (get: (id: string) => Element, id: number) =>
  get('logs')
    .querySelectorAll('.event-row')
    .find((row) => String(row.dataset.id) === String(id))!;

export const rowButton = (get: (id: string) => Element, id: number) =>
  eventRow(get, id).querySelector('.message-button')!;

/** The browser globals the panel reads, which each viewer's context provides. */
const panelGlobals = [
  'document',
  'window',
  'navigator',
  'acquireVsCodeApi',
  'ResizeObserver',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
] as const;
/** The globals as they were before the first viewer of the current test replaced them. */
let originalGlobals: Map<string, PropertyDescriptor | undefined> | undefined;

/**
 * Points the panel's globals at a viewer's context until the test ends. Its `Date` is the context's,
 * so a test can change `Date.now` there, and a global the test replaces in the context, such as
 * `setTimeout`, is the one the panel calls.
 */
function useGlobals(runtime: Context) {
  const scope = runtime as Record<string, unknown>;
  originalGlobals ??= new Map(
    ['Date', ...panelGlobals].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const),
  );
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
  for (const [name, descriptor] of originalGlobals ?? [])
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  originalGlobals = undefined;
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
export function loadPanel() {
  for (const file of Object.keys(require.cache)) if (isPanelModule(file)) delete require.cache[file];
  return {
    createViewer: (require('../webview/viewer') as { createViewer: typeof createViewer }).createViewer,
    buildEventDetails: (require('../webview/inspection/details') as { buildEventDetails: typeof buildEventDetails })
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
export function viewer(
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
    if (!elements.has(id)) {
      // Elements the panel builds inside a container, such as the Add logs menu's items, are found by id too.
      const built = elements.get('railAddMenu')?.children.find((child) => (child as { id?: string }).id === id);
      elements.set(id, built ?? Object.assign(makeElement(), { id }));
    }
    return elements.get(id)!;
  };
  const messages: Record<string, any>[] = [];
  const clipboard: string[] = [];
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
    createTextNode: (text: string) => Object.assign(makeElement(), { textContent: text }),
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
    navigator: { clipboard: { writeText: (text: string) => Promise.resolve(void clipboard.push(text)) } },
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
  return {
    get,
    messages,
    clipboard,
    savedStates,
    timers,
    app,
    runtime,
    dom: document,
    renderDetails,
    receive,
    flushFrames,
  };
}

/** The rail's rows, and the parts of one, as the Sources rail renders them. */
export function rail(get: (id: string) => Element) {
  const list = get('railList');
  const row = (id: string) =>
    list.children.find((child) => child.dataset.sourceId === id && child.classList.contains('rail-row'));
  const select = (id: string) => row(id)?.children[0];
  const name = (id: string) => select(id)?.querySelector('.rail-name')?.textContent;
  const actions = (id: string) => row(id)?.querySelectorAll('.rail-action') ?? [];
  const runs = () => list.querySelectorAll('.run-select');
  return { list, row, select, name, actions, runs };
}

export const railSnapshot = {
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

export const tracesReply = (...ids: string[]) => ({
  type: 'traces',
  operations: [],
  operationTotal: 0,
  requests: ids.map((traceId, index) => ({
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
  total: ids.length,
  withSpans: ids.length,
});

export const traceReply = (traceId: string) => ({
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

export const aiCallsReply = () => ({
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

export const aiCallReply = (spanId: string, conversation: string[], extra: Record<string, unknown> = {}) => ({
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

export const sent = (messages: Record<string, any>[]) => messages.map((message) => JSON.parse(JSON.stringify(message)));

/** The panel's clock and timers, for views that refresh at most once per interval. */
export function clock(runtime: ReturnType<typeof viewer>['runtime'], timers: Map<number, () => void>) {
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
