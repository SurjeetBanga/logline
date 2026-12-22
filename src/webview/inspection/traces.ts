import { plural } from '../../core/counts';
import type { MapPart } from '../../core/otel/service-map';
import type { RequestEntry, RequestList } from '../../core/request-list';
import type { Filter } from '../../protocol/messages';
import { operationCells, operationHead, sortOperations, type OperationSort } from '../analysis/operations';
import type { Elements } from '../dom';
import { cardButton, cell, create, infoCard, setStatus, showCard } from '../dom';
import type { EventScope } from '../event-scope';
import type { WebviewApi } from '../types';
import type { TabRailItem } from '../tab-rail';
import { serviceColor } from './service-color';
import { formatDuration } from './trace';

/** Slower than this is a slow request, for the rail's filter. */
const SLOW_MS = 1000;
const REFRESH_MS = 5000;

/** What names a request in the list and in the inspector: its trace, its request id, or its log. */
export function requestKey(request: RequestEntry): string {
  return request.traceId ?? (request.requestId ? `request:${request.requestId}` : `event:${request.eventId}`);
}

const failed = (request: RequestEntry) => request.errors > 0 || (request.status ?? 0) >= 500;
const slow = (request: RequestEntry) => (request.durationMs ?? 0) >= SLOW_MS;

/** Focuses the element of `selector` whose `data-<key>` is `value`, after a redraw replaced the one with focus. */
function refocus(container: HTMLElement, selector: string, key: string, value: string | undefined) {
  if (value !== undefined)
    [...container.querySelectorAll<HTMLElement>(selector)].find((element) => element.dataset[key] === value)?.focus();
}

/** What a redraw of `container` should focus again: the `data-<key>` of the `selector` element holding focus. */
function focused(container: HTMLElement, selector: string, key: string): string | undefined {
  const element = (document.activeElement as HTMLElement | null)?.closest?.<HTMLElement>(selector);
  return element && container.contains(element) ? element.dataset[key] : undefined;
}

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
    /** Services left out of the list, which the service map leaves out too; new services show by default. */
    hidden: Set<string>;
  },
) {
  let list: RequestList = { operations: [], operationTotal: 0, requests: [], total: 0, withSpans: 0 };
  /** The operation whose requests are listed; none lists every request. */
  let operation: string | undefined;
  /** The part of the service map whose requests are listed, with the map's filter, and what it is called. */
  let through: { part: MapPart & Filter; title: string } | undefined;
  let sort: OperationSort = ['share', true];
  const { hidden } = actions;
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
    api.postMessage({
      type: 'traces',
      ...(operation ? { operation } : {}),
      ...(through ? { through: through.part } : {}),
    });
  }

  function show() {
    drawn = false;
    elements.tracesStatus.textContent = 'Loading…';
    elements.tracesRows.replaceChildren();
    actions.reveal();
    load();
  }

  /** Shows an operation's requests, as Analyze's Requests button does; none shows every request. */
  function select(next: string | undefined, from?: typeof through) {
    operation = next;
    through = from;
    if (!actions.visible()) return show();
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

  /** Follows the retained spans and logs: a shown list loads again, at most once per interval, once they change. */
  function update(next: string) {
    const changed = basis !== undefined && next !== basis;
    basis = next;
    if (!changed || !actions.visible() || refresh) return;
    refresh = setTimeout(
      () => {
        refresh = undefined;
        if (actions.visible() && !pending) load();
      },
      Math.max(0, loadedAt + REFRESH_MS - Date.now()),
    );
  }

  /** The host could not list the requests: say so in place of a list that would never load. */
  function fail(message: string) {
    pending = false;
    failedLoad = true;
    if (!actions.visible()) return;
    elements.requestsEmpty.hidden = true;
    setStatus(elements.tracesStatus, `Could not load requests: ${message}`);
  }

  scope.click(elements.requestsReceiver, actions.startReceiver);
  // The empty tab's card has one button, the receiver's.
  scope.click(elements.requestsEmpty, (event) => {
    if ((event.target as HTMLElement).closest?.('button')) actions.startReceiver();
  });
  scope.click(elements.requestsAll, () => select(undefined));
  scope.click(elements.requestOperationTable, (event) => {
    const chosen = (event.target as HTMLElement).closest<HTMLElement>('.op-row')?.dataset.operation;
    if (chosen === undefined) return;
    // The chosen operation again lists every request.
    select(chosen === operation ? undefined : chosen);
    refocus(elements.requestOperationTable, '.op-row', 'operation', chosen);
  });
  scope.click(elements.tracesRows, (event) => {
    const key = (event.target as HTMLElement).closest<HTMLElement>('[data-key]')?.dataset.key;
    if (key) open(key);
  });
  scope.listen(elements.tracesRows, 'keydown', (event) => {
    const key = (event.target as HTMLElement).closest<HTMLElement>('[data-key]')?.dataset.key;
    if (!key || ((event as KeyboardEvent).key !== 'Enter' && (event as KeyboardEvent).key !== ' ')) return;
    event.preventDefault();
    open(key);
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

  /** Marks the request open in the inspector, however it was opened, or none once it closes. */
  function mark(key?: string) {
    opened = key;
    for (const row of elements.tracesRows.querySelectorAll<HTMLElement>('.traces-row'))
      row.classList.toggle('selected', row.dataset.key === key);
  }

  /** Services, with how many listed requests each is in, and the filters, for the rail. */
  function railItems(): TabRailItem[] {
    const counts = new Map<string, number>();
    for (const request of list.requests)
      for (const service of request.services) counts.set(service, (counts.get(service) ?? 0) + 1);
    const item = (key: string, label: string, count: number, checked: boolean, change: () => void): TabRailItem => ({
      kind: 'item',
      key,
      label,
      meta: count.toLocaleString(),
      checked,
      onSelect: () => {
        change();
        render();
      },
    });
    return [
      ...[...counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([service, count]) => ({
          ...item(`service:${service}`, service, count, !hidden.has(service), () =>
            hidden.has(service) ? hidden.delete(service) : hidden.add(service),
          ),
          color: serviceColor(service),
        })),
      { kind: 'group', label: 'Show' },
      item('errors', 'Only requests with errors', list.requests.filter(failed).length, errorsOnly, () => {
        errorsOnly = !errorsOnly;
      }),
      item('slow', 'Slower than 1 s', list.requests.filter(slow).length, slowOnly, () => {
        slowOnly = !slowOnly;
      }),
    ];
  }

  // The receiver can start or stop while the list is shown.
  function receiverChanged() {
    if (actions.visible() && !failedLoad && drawn) render();
  }

  function receive({
    type: _type,
    operation: answered,
    through: part,
    ...next
  }: RequestList & { type?: string; operation?: string; through?: MapPart }) {
    // An answer for an operation no longer chosen is followed by the one asked for since.
    if (answered !== operation || part?.from !== through?.part.from || part?.to !== through?.part.to) return;
    pending = false;
    // Most refreshes find the list as it was; leaving the rows alone keeps focus and scroll steady.
    const unchanged = !failedLoad && drawn && JSON.stringify(next) === JSON.stringify(list);
    failedLoad = false;
    list = next;
    if (actions.visible() && !unchanged) render();
  }

  const title = () =>
    through ? `Requests through ${through.title}` : `Recent ${operation ? `${operation} ` : ''}requests`;

  /** What the tab says while it has no requests: what makes them appear, and the receiver while it is stopped. */
  function emptyCard(): HTMLElement {
    const { running, endpoint = 'http://127.0.0.1:4318' } = actions.receiver();
    return infoCard(
      'No requests yet',
      `Requests appear from logs that name a method and path, such as GET /orders/1, or that have method and path fields, or a traceId or requestId.${running ? ` The OpenTelemetry receiver listens on ${endpoint}: run an app with OTEL_EXPORTER_OTLP_ENDPOINT=${endpoint} to add spans.` : ''}`,
      running ? [] : [receiverButton()],
    );
  }

  /** What the line above the tab says: what is listed. */
  function status(shown: number): string {
    const { running, endpoint = 'http://127.0.0.1:4318' } = actions.receiver();
    const listening = running && !list.withSpans ? `OpenTelemetry receiver listening on ${endpoint}` : '';
    const requests = list.requests.length;
    return [
      plural(list.operationTotal, 'operation'),
      list.total > requests
        ? `Newest ${requests.toLocaleString()} of ${list.total.toLocaleString()} requests`
        : plural(requests, 'request'),
      `${list.requests.filter(failed).length.toLocaleString()} with errors`,
      shown < requests && `${shown.toLocaleString()} shown`,
      listening,
      operation || through ? 'Choose a request to see its logs' : 'Choose an operation to see only its requests',
    ]
      .filter(Boolean)
      .join(' · ');
  }

  function render() {
    drawn = true;
    actions.rail?.('Services', railItems());
    const shown = list.requests.filter(
      (request) =>
        (!errorsOnly || failed(request)) &&
        (!slowOnly || slow(request)) &&
        // A request through no listed service stays.
        (!request.services.length || request.services.some((service) => !hidden.has(service))),
    );
    const empty = !list.operations.length && !list.total;
    const { running, endpoint } = actions.receiver();
    // An empty tab says what makes requests appear, offering the receiver; requests with no spans to draw offer it in
    // a line under them.
    setStatus(elements.tracesStatus, empty ? 'No requests yet' : status(shown.length), empty);
    if (empty) showCard(elements.requestsEmpty, `${running} ${endpoint}`, emptyCard);
    else elements.requestsEmpty.hidden = true;
    elements.requestsHint.hidden = empty || running || list.withSpans > 0;
    elements.requestOperations.hidden = elements.requestRecent.hidden = empty;
    renderOperations();
    elements.requestsTitle.textContent = title();
    elements.requestsAll.hidden = operation === undefined && !through;
    elements.requestsAll.textContent = through ? 'All requests' : 'All operations';
    // A refresh replaces the rows, so the one holding focus is found again afterwards.
    const focusedKey = focused(elements.tracesRows, '.traces-row', 'key');
    const longest = Math.max(1, ...shown.map((request) => request.durationMs ?? 0));
    elements.tracesRows.replaceChildren(...shown.map((request) => requestRow(request, longest)));
    refocus(elements.tracesRows, '.traces-row', 'key', focusedKey);
  }

  function renderOperations() {
    const table = elements.requestOperationTable;
    const focusedName = focused(table, '.op-row', 'operation');
    const head = operationHead(sort, (next) => {
      sort = next;
      renderOperations();
      refocus(table, '.op-sort', 'sort', `operations|${next[0]}`);
    });
    table.replaceChildren(
      head,
      ...sortOperations(list.operations, sort).map((stat) => {
        const item = create('div', 'group-item');
        item.role = 'row';
        const line = create('button', 'op-row op-grid');
        line.dataset.operation = stat.operation;
        line.ariaPressed = String(stat.operation === operation);
        line.title = stat.operation;
        line.append(...operationCells(stat));
        const wrap = create('span');
        wrap.role = 'cell';
        wrap.append(line);
        item.append(wrap);
        return item;
      }),
    );
    refocus(table, '.op-row', 'operation', focusedName);
  }

  function requestRow(request: RequestEntry, longest: number): HTMLTableRowElement {
    const key = requestKey(request);
    const error = failed(request);
    const row = create('tr', `traces-row${error ? ' trace-error' : ''}${key === opened ? ' selected' : ''}`);
    row.dataset.key = key;
    row.tabIndex = 0;
    const id = request.requestId ?? request.traceId;
    const { status, durationMs } = request;
    row.ariaLabel = [request.name, id, status, durationMs === undefined ? '' : formatDuration(durationMs)]
      .filter(Boolean)
      .join(', ');
    const name = cell('', 'trace-name');
    // The operation is often long, such as a full request path: it wraps to two lines, and the tooltip has all of it.
    name.append(
      create('span', 'trace-name-text', `${error ? '⚠ ' : ''}${operation ? (id ?? request.name) : request.name}`),
    );
    if (!operation && id) name.append(create('span', 'request-id', id));
    name.title = id ? `${request.name}\n${id}` : request.name;
    const counts = [request.spans && `${request.spans} spans`, request.logs && `${request.logs} logs`]
      .filter(Boolean)
      .join(' · ');
    row.append(
      cell(request.startMs === undefined ? '' : actions.formatTime(request.startMs), 'time'),
      name,
      cell(status ?? '', `request-status${status! >= 500 ? ' status-error' : status! >= 400 ? ' status-warning' : ''}`),
      durationCell(durationMs, longest),
      servicesCell(request.services),
      cell(counts, 'traces-counts'),
    );
    return row;
  }

  return {
    show,
    select,
    /** Lists the requests behind a part of the service map. */
    showThrough: (part: MapPart & Filter, title: string) => select(undefined, { part, title }),
    load,
    requests: (): readonly RequestEntry[] => list.requests,
    hide,
    update,
    fail,
    receive,
    receiverChanged,
    mark,
    closed: () => mark(),
  };
}

/** The button of an empty tab's card, which starts the receiver. */
export const receiverButton = () =>
  cardButton('Receive OpenTelemetry', 'Receive spans from instrumented apps on this machine', true);

function durationCell(ms: number | undefined, longest: number): HTMLTableCellElement {
  const duration = cell('', 'traces-duration');
  // Flex layout goes inside the cell; a flex table cell stops lining up with its row.
  const content = create('div', 'traces-duration-content');
  const track = create('div', 'trace-track');
  if (ms !== undefined) {
    const bar = create('div', 'trace-bar');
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
