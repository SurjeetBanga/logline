import type { RequestEntry, RequestList } from '../../core/request-list';
import { operationCells, operationHead, sortOperations, type OperationSort } from '../analysis/operations';
import type { Elements } from '../dom';
import { create, cell } from '../dom';
import type { EventScope } from '../event-scope';
import type { WebviewApi } from '../types';
import type { TabRailItem } from '../tab-rail';
import { serviceColor } from './service-color';
import { formatDuration } from './trace';

/** Slower than this is a slow request, for the rail's filter. */
const SLOW_MS = 1000;
const REFRESH_MS = 5000;

const EMPTY: RequestList = { operations: [], operationTotal: 0, requests: [], total: 0, withSpans: 0 };

/** What names a request in the list and in the inspector: its trace, its request id, or its log. */
export function requestKey(request: RequestEntry): string {
  if (request.traceId) return request.traceId;
  return request.requestId ? `request:${request.requestId}` : `event:${request.eventId ?? ''}`;
}

const failed = (request: RequestEntry) => request.errors > 0 || (request.status ?? 0) >= 500;

/**
 * The Requests tab: the operations an app served, such as `GET /orders/*`, with their latency and errors, and
 * below them the newest requests of the operation chosen, or of every operation. Requests come from logs that
 * name a method and path, share a request id, or carry a trace id, and from OpenTelemetry spans. Choosing one
 * opens its waterfall, or its log timeline when it has no spans, in the inspector beside the list.
 */
export function createTraceList(
  elements: Elements,
  api: WebviewApi,
  scope: EventScope,
  actions: {
    showTrace(traceId: string, name?: string): void;
    showRequest(requestId: string, name?: string): void;
    /** Shows the logs around one, for a request with neither id. */
    showContext(id: number): void;
    formatTime(ms: number): string;
    startReceiver(): void;
    receiver(): { running: boolean; endpoint?: string };
    /** Shows the list in place of the table. */
    reveal(): void;
    visible(): boolean;
    /** The rail beside the list: its services and filters. */
    rail?(title: string, items: TabRailItem[]): void;
  },
) {
  let list: RequestList = EMPTY;
  /** The operation whose requests are listed; none lists every request. */
  let operation: string | undefined;
  let sort: OperationSort = ['share', true];
  // Services left out of the list; new services show by default.
  const hidden = new Set<string>();
  let errorsOnly = false;
  let slowOnly = false;
  let opened: string | undefined;
  /** What the retained spans and logs were when the host last described them; a change means the list is behind. */
  let basis: string | undefined;
  let pending = false;
  let failedLoad = false;
  /** Whether what is on screen was drawn from `list`. */
  let drawn = false;
  let loadedAt = -Infinity;
  let refresh: ReturnType<typeof setTimeout> | undefined;

  function load() {
    pending = true;
    loadedAt = Date.now();
    api.postMessage({ type: 'traces', ...(operation ? { operation } : {}) });
  }

  // Spans and logs arrive in bursts, so a shown list refreshes at most once per interval.
  function refreshSoon() {
    if (refresh) return;
    refresh = setTimeout(
      () => {
        refresh = undefined;
        if (actions.visible() && !pending) load();
      },
      Math.max(0, loadedAt + REFRESH_MS - Date.now()),
    );
  }

  function show() {
    drawn = false;
    elements.tracesStatus.textContent = 'Loading…';
    elements.tracesRows.replaceChildren();
    actions.reveal();
    load();
  }

  /** Shows an operation's requests, as Analyze's Requests button does; none shows every request. */
  function select(next: string | undefined) {
    operation = next;
    if (!actions.visible()) {
      show();
      return;
    }
    drawn = false;
    renderOperations();
    elements.tracesRows.replaceChildren();
    elements.requestsTitle.textContent = title();
    load();
  }

  /** Stops refreshing once another view is shown. */
  function hide() {
    clearTimeout(refresh);
    refresh = undefined;
  }

  scope.track(hide);

  /** Follows the retained spans and logs: a shown list loads again once they change. */
  function update(next: string) {
    const changed = basis !== undefined && next !== basis;
    basis = next;
    if (changed && actions.visible()) refreshSoon();
  }

  /** The host could not list the requests: say so in place of a list that would never load. */
  function fail(message: string) {
    pending = false;
    failedLoad = true;
    if (actions.visible()) elements.tracesStatus.textContent = `Could not load requests: ${message}`;
  }

  scope.click(elements.tracesStartReceiver, () => actions.startReceiver());
  scope.click(elements.requestsReceiver, () => actions.startReceiver());
  scope.click(elements.requestsAll, () => select(undefined));
  scope.click(elements.requestOperationTable, (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('.op-row');
    const chosen = row?.dataset.operation;
    if (chosen === undefined) return;
    // The chosen operation again lists every request.
    select(chosen === operation ? undefined : chosen);
    focusOperation(chosen);
  });
  scope.click(elements.tracesRows, (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('[data-key]');
    if (row?.dataset.key) open(row.dataset.key);
  });
  scope.listen(elements.tracesRows, 'keydown', (event) => {
    const key = (event as KeyboardEvent).key;
    if (key !== 'Enter' && key !== ' ') return;
    const row = (event.target as HTMLElement).closest<HTMLElement>('[data-key]');
    if (!row?.dataset.key) return;
    event.preventDefault();
    open(row.dataset.key);
  });

  function open(key: string) {
    const request = list.requests.find((candidate) => requestKey(candidate) === key);
    if (!request) return;
    const name = request.operation ?? request.name;
    if (request.traceId) actions.showTrace(request.traceId, name);
    else if (request.requestId) actions.showRequest(request.requestId, name);
    // The logs around it open in their own dialog, not beside the list.
    else if (request.eventId !== undefined) actions.showContext(request.eventId);
  }

  /** Marks the request open in the inspector, however it was opened; a list still loading marks it once drawn. */
  function mark(key: string) {
    opened = key;
    for (const row of elements.tracesRows.querySelectorAll<HTMLElement>('.traces-row'))
      row.classList[row.dataset.key === key ? 'add' : 'remove']('selected');
  }

  /** The inspector closed: no request is marked in the list. */
  function closed() {
    opened = undefined;
    for (const row of elements.tracesRows.querySelectorAll<HTMLElement>('.traces-row.selected'))
      row.classList.remove('selected');
  }

  /** Services, with how many listed requests each is in, and the filters, for the rail. */
  function railItems(): TabRailItem[] {
    const counts = new Map<string, number>();
    for (const request of list.requests)
      for (const service of request.services) counts.set(service, (counts.get(service) ?? 0) + 1);
    const toggle = (change: () => void) => () => {
      change();
      render();
    };
    return [
      ...[...counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([service, count]): TabRailItem => ({
          kind: 'item',
          key: `service:${service}`,
          label: service,
          meta: count.toLocaleString(),
          color: serviceColor(service),
          checked: !hidden.has(service),
          title: `${hidden.has(service) ? 'Show' : 'Hide'} requests through ${service}`,
          onSelect: toggle(() => (hidden.has(service) ? hidden.delete(service) : hidden.add(service))),
        })),
      { kind: 'group', label: 'Show' },
      {
        kind: 'item',
        key: 'errors',
        label: 'Only requests with errors',
        meta: list.requests.filter(failed).length.toLocaleString(),
        checked: errorsOnly,
        onSelect: toggle(() => (errorsOnly = !errorsOnly)),
      },
      {
        kind: 'item',
        key: 'slow',
        label: 'Slower than 1 s',
        meta: list.requests.filter((request) => (request.durationMs ?? 0) >= SLOW_MS).length.toLocaleString(),
        checked: slowOnly,
        onSelect: toggle(() => (slowOnly = !slowOnly)),
      },
    ];
  }

  // The receiver can start or stop while the list is shown.
  function receiverChanged() {
    if (actions.visible() && !failedLoad && drawn) render();
  }

  function receive(data: RequestList & { operation?: string }) {
    // An answer for an operation no longer chosen is followed by the one asked for since.
    if ((data.operation ?? undefined) !== operation) return;
    pending = false;
    const next: RequestList = {
      operations: data.operations ?? [],
      operationTotal: data.operationTotal ?? 0,
      requests: data.requests ?? [],
      total: data.total ?? 0,
      withSpans: data.withSpans ?? 0,
    };
    // Most refreshes find the list as it was; leaving the rows alone keeps focus and scroll steady.
    const unchanged = !failedLoad && drawn && JSON.stringify(next) === JSON.stringify(list);
    failedLoad = false;
    list = next;
    if (actions.visible() && !unchanged) render();
  }

  const title = () => (operation ? `Recent ${operation} requests` : 'Recent requests');

  /** What the line above the tab says: what is listed, or what makes requests appear. */
  function status(shown: number): string {
    const receiver = actions.receiver();
    const listening = receiver.running && !list.withSpans;
    if (!list.operations.length && !list.total) {
      return (
        'No requests yet. Requests appear from logs that name a method and path, such as GET /orders/1, logs with method and path fields, and logs with a traceId or requestId field.' +
        (listening
          ? ` The OpenTelemetry receiver is listening on ${receiver.endpoint ?? 'localhost'}: run an app with OTEL_EXPORTER_OTLP_ENDPOINT=${receiver.endpoint ?? 'http://127.0.0.1:4318'} to add spans.`
          : ' Instrumented apps can also send spans to the OpenTelemetry receiver.')
      );
    }
    const requests = list.requests.length;
    return [
      `${list.operationTotal.toLocaleString()} ${list.operationTotal === 1 ? 'operation' : 'operations'}`,
      list.total > requests
        ? `Newest ${requests.toLocaleString()} of ${list.total.toLocaleString()} requests`
        : `${requests.toLocaleString()} ${requests === 1 ? 'request' : 'requests'}`,
      `${list.requests.filter(failed).length.toLocaleString()} with errors`,
      ...(shown < requests ? [`${shown.toLocaleString()} shown`] : []),
      ...(listening ? [`OpenTelemetry receiver listening on ${receiver.endpoint ?? 'localhost'}`] : []),
      operation ? 'Choose a request to see its logs' : 'Choose an operation to see only its requests',
    ].join(' · ');
  }

  function render() {
    drawn = true;
    actions.rail?.('Services', railItems());
    const shown = list.requests.filter(
      (request) =>
        (!errorsOnly || failed(request)) &&
        (!slowOnly || (request.durationMs ?? 0) >= SLOW_MS) &&
        // A request through no listed service stays.
        (!request.services.length || request.services.some((service) => !hidden.has(service))),
    );
    const empty = !list.operations.length && !list.total;
    const receiver = actions.receiver();
    elements.tracesStatus.textContent = status(shown.length);
    // Offer the receiver in an empty tab, and as a line under requests that have no spans to draw.
    elements.tracesStartReceiver.hidden = !empty || receiver.running;
    elements.requestsHint.hidden = empty || receiver.running || list.withSpans > 0;
    elements.requestOperations.hidden = empty;
    elements.requestRecent.hidden = empty;
    renderOperations();
    elements.requestsTitle.textContent = title();
    elements.requestsAll.hidden = operation === undefined;
    renderRequests(shown);
  }

  function focusOperation(name: string) {
    [...elements.requestOperationTable.querySelectorAll<HTMLElement>('.op-row')]
      .find((row) => row.dataset.operation === name)
      ?.focus();
  }

  function renderOperations() {
    const focused = (document.activeElement as HTMLElement | null)?.closest?.<HTMLElement>('.op-row');
    const focusedName =
      focused && elements.requestOperationTable.contains(focused) ? focused.dataset.operation : undefined;
    const head = operationHead(sort, (next) => {
      sort = next;
      renderOperations();
      [...elements.requestOperationTable.querySelectorAll<HTMLElement>('.op-sort')]
        .find((button) => button.dataset.sort === `operations|${next[0]}`)
        ?.focus();
    });
    elements.requestOperationTable.replaceChildren(
      head,
      ...sortOperations(list.operations, sort).map((stat) => {
        const item = create('div', 'group-item');
        item.role = 'row';
        const line = create('button', 'op-row op-grid');
        line.dataset.operation = stat.operation;
        line.ariaPressed = String(stat.operation === operation);
        line.title = `${stat.operation}\n${stat.operation === operation ? 'Show every request' : 'Show only these requests'}`;
        line.append(...operationCells(stat));
        const wrap = create('span');
        wrap.role = 'cell';
        wrap.append(line);
        item.append(wrap);
        return item;
      }),
    );
    if (focusedName) focusOperation(focusedName);
  }

  function renderRequests(shown: RequestEntry[]) {
    const longest = Math.max(1, ...shown.map((request) => request.durationMs ?? 0));
    // A refresh replaces the rows, so the one holding focus is found again afterwards.
    const focused = (document.activeElement as HTMLElement | null)?.closest?.<HTMLElement>('.traces-row');
    const focusedKey = focused && elements.tracesRows.contains(focused) ? focused.dataset.key : undefined;
    elements.tracesRows.replaceChildren(...shown.map((request) => requestRow(request, longest)));
    if (focusedKey)
      [...elements.tracesRows.querySelectorAll<HTMLElement>('.traces-row')]
        .find((row) => row.dataset.key === focusedKey)
        ?.focus();
  }

  function requestRow(request: RequestEntry, longest: number): HTMLTableRowElement {
    const key = requestKey(request);
    const row = create('tr', `traces-row${failed(request) ? ' trace-error' : ''}${key === opened ? ' selected' : ''}`);
    row.dataset.key = key;
    row.tabIndex = 0;
    const id = request.requestId ?? request.traceId;
    const label = operation ? (id ?? request.name) : request.name || id || '';
    row.setAttribute(
      'aria-label',
      [
        request.name,
        id,
        request.status,
        request.durationMs === undefined ? undefined : formatDuration(request.durationMs),
        request.errors ? `${request.errors} errors` : undefined,
      ]
        .filter((part) => part !== undefined && part !== '')
        .join(', '),
    );
    const name = cell('', 'trace-name');
    // The operation is often long, such as a full request path: it wraps to two lines, and the tooltip has all of it.
    name.append(create('span', 'trace-name-text', `${failed(request) ? '⚠ ' : ''}${label}`));
    if (!operation && id) name.append(create('span', 'request-id', id));
    name.title = [
      request.name,
      request.traceId ? `Trace ${request.traceId}` : '',
      request.requestId ? `Request ${request.requestId}` : '',
      request.traceId || request.requestId
        ? ''
        : 'One log with no trace id or request id: choose it to see the logs around it',
    ]
      .filter(Boolean)
      .join('\n');
    const status = request.status;
    const statusCell = cell(
      status ?? '',
      `request-status${status !== undefined && status >= 500 ? ' status-error' : status !== undefined && status >= 400 ? ' status-warning' : ''}`,
    );
    const counts = [request.spans ? `${request.spans} spans` : '', request.logs ? `${request.logs} logs` : '']
      .filter(Boolean)
      .join(' · ');
    row.append(
      cell(request.startMs === undefined ? '' : actions.formatTime(request.startMs), 'time'),
      name,
      statusCell,
      durationCell(request.durationMs, longest),
      servicesCell(request.services),
      cell(counts, 'traces-counts'),
    );
    return row;
  }

  return { show, select, hide, update, fail, receive, receiverChanged, mark, closed };
}

function durationCell(ms: number | undefined, longest: number): HTMLTableCellElement {
  const duration = cell('', 'traces-duration');
  // Flex layout goes inside the cell; a flex table cell stops lining up with its row.
  const content = create('div', 'traces-duration-content');
  const track = create('div', 'trace-track');
  if (ms !== undefined) {
    const bar = create('div', 'trace-bar');
    bar.style.left = '0';
    bar.style.width = `${Math.max(1, (ms / longest) * 100)}%`;
    track.append(bar);
  }
  content.append(track, create('span', 'traces-duration-label', ms === undefined ? '–' : formatDuration(ms)));
  duration.append(content);
  return duration;
}

/** The service a request starts in, and how many others it reaches; the title names them all. */
function servicesCell(services: string[]): HTMLTableCellElement {
  const element = cell('', 'traces-services');
  const [first, ...others] = services;
  if (!first) return element;
  const chip = create('span', 'service-chip');
  const dot = create('span', 'service-dot');
  dot.style.background = serviceColor(first);
  chip.append(dot, document.createTextNode(first));
  element.append(chip);
  if (others.length) element.append(create('span', 'traces-more-services', `+${others.length}`));
  element.title = services.join(', ');
  return element;
}
