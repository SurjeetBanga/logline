import type { OverviewRequest, OverviewView } from '../protocol/overview';
import { createOverview, type OverviewState } from '../webview/overview/render';
import { Element } from './webview-harness';

// What the overview's tests share: a view to draw, and the overview drawn into a fake DOM.

export const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

export const view = (extra: Partial<OverviewView> = {}): OverviewView => ({
  type: 'overview',
  logs: 1234,
  errors: 3,
  errorGroups: [
    {
      key: 'g1',
      message: 'TypeError: cannot read properties of undefined',
      count: 2,
      location: 'src/app.ts:4',
      isNew: true,
    },
    { key: 'g2', message: 'ECONNREFUSED 127.0.0.1:5432', count: 1 },
  ],
  errorGroupCount: 2,
  bytes: 42 * 1024 ** 2,
  maxBytes: 256 * 1024 ** 2,
  status: [
    { area: 'Capture', state: 'ok', summary: 'Terminals on' },
    { area: 'Receiver', state: 'problem', summary: 'Not running', action: 'Start the receiver' },
    { area: 'Agents', state: 'ok', summary: 'Shared' },
  ],
  local: [
    { id: 'a', label: 'npm test', kind: 'process', running: true, events: 1200, canStop: true },
    { id: 'b', label: 'app.log', kind: 'file', running: false, events: 5 },
    { id: 't', label: 'zsh', kind: 'terminal', running: true, events: 48 },
    { id: 'o', label: 'Mystery', running: false, events: 1 },
  ],
  connections: [{ id: 'c', label: 'prod', running: false, events: 9 }],
  run: { runs: [], runnables: [] },
  fixes: [],
  requests: { list: [], total: 0, failed: 0, slow: 0 },
  ai: {
    sessionsEnabled: true,
    sessions: [],
    sharing: { active: true, sources: 2 },
    agents: ['Claude Code'],
  },
  ...extra,
});

export function setup(saved?: Partial<OverviewState>) {
  const clock = { now: NOW };
  const ticks: (() => void)[] = [];
  const posted: OverviewRequest[] = [];
  const saves: OverviewState[] = [];
  const document = Object.assign(new Element(), {
    activeElement: undefined as Element | undefined,
    createElement: () => {
      const element = new Element();
      element.onFocus = () => (document.activeElement = element);
      return element;
    },
    createElementNS: () => new Element(),
    createTextNode: (value: string) => Object.assign(new Element(), { textContent: value }),
    scrollingElement: undefined,
  });
  const root = new Element();
  const overview = createOverview(
    root as never,
    { post: (message) => posted.push(message), save: (state) => saves.push(state) },
    saved,
    document as never,
    () => clock.now,
    (run) => ticks.push(run),
  );
  const all = (node: Element = root): Element[] => [node, ...node.children.flatMap((child) => all(child))];
  const key = (name: string) => all().find((node) => node.dataset.key === name)!;
  const texts = () =>
    all()
      .map((node) => node.textContent)
      .filter(Boolean);
  const click = (name: string) => key(name).listeners.get('click')!();
  const keys = () => all().flatMap((node) => (node.dataset.key ? [node.dataset.key as string] : []));
  const press = (name: string, pressed: string, target = key(name)) => {
    let prevented = false;
    key(name).listeners.get('keydown')!({ key: pressed, target, preventDefault: () => (prevented = true) });
    return prevented;
  };
  const focused = () => (document.activeElement as Element | undefined)?.dataset.key;
  /** Moves the clock on, and fires the timer once. */
  const tick = (ms = 30_000) => {
    clock.now += ms;
    for (const run of ticks) run();
  };
  return { overview, root, posted, saves, key, keys, texts, click, press, focused, all, document, tick };
}
