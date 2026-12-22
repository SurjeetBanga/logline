import { plural } from '../../core/counts';
import type { CallStats, MapPart, ServiceMap, ServiceMapEdge, ServiceMapNode } from '../../core/otel/service-map';
import type { Filter } from '../../protocol/messages';
import type { Elements } from '../dom';
import { cell, create, infoCard, setStatus, showCard } from '../dom';
import type { EventScope } from '../event-scope';
import type { TabRailItem } from '../tab-rail';
import type { WebviewApi } from '../types';
import { mapLayout, nextNode, type MapLayout } from './map-layout';
import { serviceColor } from './service-color';
import { formatDuration } from './span-details';

const REFRESH_MS = 5000;
/** Slower than this at p95 is a slow call, as a request is in the list. */
const SLOW_MS = 1000;
const SVG = 'http://www.w3.org/2000/svg';

/** How the systems spans name are written; one that is not here is shown as it was named. */
const SYSTEMS: Record<string, string> = {
  postgresql: 'PostgreSQL',
  mysql: 'MySQL',
  mariadb: 'MariaDB',
  mssql: 'SQL Server',
  'microsoft.sql_server': 'SQL Server',
  oracle: 'Oracle',
  'oracle.db': 'Oracle',
  sqlite: 'SQLite',
  mongodb: 'MongoDB',
  redis: 'Redis',
  memcached: 'Memcached',
  elasticsearch: 'Elasticsearch',
  opensearch: 'OpenSearch',
  cassandra: 'Cassandra',
  dynamodb: 'DynamoDB',
  'aws.dynamodb': 'DynamoDB',
  clickhouse: 'ClickHouse',
  kafka: 'Kafka',
  rabbitmq: 'RabbitMQ',
  nats: 'NATS',
  aws_sqs: 'SQS',
  'aws.sqs': 'SQS',
  'aws.sns': 'SNS',
  gcp_pubsub: 'Pub/Sub',
  servicebus: 'Service Bus',
  eventhubs: 'Event Hubs',
};

/** What a node is, in the words above its card. */
export function kindOf({ kind, system }: ServiceMapNode): string {
  const name = system && (SYSTEMS[system.toLowerCase()] ?? system);
  if (kind === 'service') return 'Service';
  if (kind === 'external') return 'Outside host';
  if (kind === 'queue') return name ? `${name} queue` : 'Queue';
  return name || 'Database';
}

/** What a node or edge counts: requests a service was the first to take, calls, or messages. */
type Counted = 'request' | 'call' | 'message';

const statsText = ({ count, p95 }: CallStats, counted: Counted) =>
  [plural(count, counted), p95 !== undefined && `p95 ${formatDuration(p95)}`].filter(Boolean).join(', ');
const failedText = ({ errors }: CallStats) => (errors ? `${errors.toLocaleString()} failed` : '');

const keyOf = ({ kind, from, to }: ServiceMapEdge) => `${kind}\0${from}\0${to}`;

/** The nodes and edges to draw: without the services left out in the rail, and with a filter only the calls it keeps. */
export function drawnPart(
  map: ServiceMap,
  hidden: ReadonlySet<string>,
  keeps?: (stats: CallStats) => boolean,
): Pick<ServiceMap, 'nodes' | 'edges'> {
  const shown = new Set(
    map.nodes.filter((node) => node.kind !== 'service' || !hidden.has(node.name)).map((node) => node.id),
  );
  const edges = map.edges.filter((edge) => shown.has(edge.from) && shown.has(edge.to) && (!keeps || keeps(edge)));
  const linked = new Set(edges.flatMap(({ from, to }) => [from, to]));
  // A database or host is on the map for the calls to it, and goes with the service that made them.
  const nodes = map.nodes.filter(
    (node) => shown.has(node.id) && (linked.has(node.id) || (node.kind === 'service' && (!keeps || keeps(node)))),
  );
  return { nodes, edges };
}

/**
 * The Requests tab's service map: the services that sent spans and the databases, queues, and outside hosts they named,
 * with the calls between them. It covers what the panel's search, source, run, and levels select. Choosing a card or a
 * line shows its figures beside the map, and leads to its requests and logs.
 */
export function createServiceMap(
  elements: Elements,
  api: WebviewApi,
  scope: EventScope,
  actions: {
    /** The search, source, run, and levels the panel is filtered by. */
    filter(): Filter;
    visible(): boolean;
    /** Services left out, which the list of requests leaves out too. */
    hidden: Set<string>;
    rail(title: string, items: TabRailItem[]): void;
    receiver(): { running: boolean; endpoint?: string };
    /** The button that starts the receiver, for an empty map. */
    receiverButton(): HTMLElement;
    showSpan(traceId: string, spanId: string): void;
    showRequests(part: MapPart & Filter, title: string): void;
    showLogs(query: string): void;
  },
) {
  let map: ServiceMap | undefined;
  let layout: MapLayout | undefined;
  let part: Pick<ServiceMap, 'nodes' | 'edges'> = { nodes: [], edges: [] };
  /** What the map on screen was asked for with. */
  let filter: Filter = {};
  let requestId = 0;
  let pending = false;
  let shown: string | undefined;
  let loadedAt = -Infinity;
  let basis: string | undefined;
  let refresh: ReturnType<typeof setTimeout> | undefined;
  /** A node's id, or an edge's key. */
  let picked: string | undefined;
  /** The card that takes focus when tabbed to. */
  let current: string | undefined;
  let failedOnly = false;
  let slowOnly = false;

  const canvas = create('div', 'map-canvas');
  canvas.role = 'group';
  canvas.ariaLabel = 'Service map. Arrow keys move between services and what they call.';
  const scroll = create('div', 'map-scroll');
  const text = create('div', 'map-text');
  const note = create('p', 'flame-notes');
  const main = create('div', 'map-main');
  scroll.append(canvas, text);
  main.append(scroll, note);
  const details = create('section', 'map-details');
  details.ariaLabel = 'Chosen part of the map';
  details.hidden = true;
  elements.serviceMap.append(main, details);

  function load() {
    pending = true;
    loadedAt = Date.now();
    filter = actions.filter();
    api.postMessage({ type: 'serviceMap', requestId: ++requestId, ...filter });
  }

  function show() {
    elements.serviceMap.hidden = false;
    // The map as it was stays on screen until the answer comes.
    if (map) render();
    else {
      setStatus(elements.tracesStatus, 'Loading…');
      actions.rail('Services', railItems());
    }
    load();
  }

  function hide() {
    elements.serviceMap.hidden = true;
    clearTimeout(refresh);
    refresh = undefined;
    // An answer still on its way is for a view that is gone.
    requestId++;
    pending = false;
  }
  scope.track(() => clearTimeout(refresh));

  /** Follows the retained spans and logs as the list of requests does: at most once per interval, while shown. */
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

  function receive(message: { requestId?: number; map: ServiceMap }) {
    if (message.requestId !== requestId || !actions.visible()) return;
    pending = false;
    // Most refreshes find the map as it was; leaving it alone keeps focus and scroll steady.
    const signature = JSON.stringify([message.map, filter]);
    if (signature === shown) return;
    shown = signature;
    map = message.map;
    render();
  }

  function fail(id: number | undefined, message: string) {
    if (id !== requestId || !actions.visible()) return;
    pending = false;
    shown = undefined;
    setStatus(elements.tracesStatus, `Could not load the service map: ${message}`);
  }

  const narrowed = () => Object.values(filter).some((value) => value !== undefined && value !== '');
  const node = (id: string) => part.nodes.find((candidate) => candidate.id === id);
  const nameOf = (id: string) => node(id)?.name ?? '';

  /** Whether a service's figures are of requests that began in it, or of calls or messages others made to it. */
  function countedBy({ id, kind }: ServiceMapNode): Counted {
    if (kind === 'queue') return 'message';
    const into = map!.edges.filter((edge) => edge.to === id);
    if (!into.length && kind === 'service') return 'request';
    return into.length && into.every((edge) => edge.kind === 'message') ? 'message' : 'call';
  }

  /** Services with their requests, calls, and messages, and the filters, for the rail. */
  function railItems(): TabRailItem[] {
    const services = (map?.nodes ?? []).filter(({ kind }) => kind === 'service');
    const count = (keeps: (stats: CallStats) => boolean) => (map?.edges ?? []).filter(keeps).length;
    const item = (key: string, label: string, meta: number, checked: boolean, change: () => void): TabRailItem => ({
      kind: 'item',
      key,
      label,
      meta: meta.toLocaleString(),
      checked,
      onSelect: () => {
        change();
        render();
      },
    });
    const { hidden } = actions;
    return [
      ...services.map(({ name, count }) => ({
        ...item(`service:${name}`, name, count, !hidden.has(name), () =>
          hidden.has(name) ? hidden.delete(name) : hidden.add(name),
        ),
        color: serviceColor(name),
      })),
      { kind: 'group', label: 'Show' },
      item('errors', 'Only failed calls', count(hasFailed), failedOnly, () => {
        failedOnly = !failedOnly;
      }),
      item('slow', 'Calls slower than 1 s', count(isSlow), slowOnly, () => {
        slowOnly = !slowOnly;
      }),
    ];
  }

  function emptyCard(): HTMLElement {
    if (narrowed())
      return infoCard(
        'No matching requests with spans',
        'The map covers the requests with a log or a span that the Logs tab’s search, source, run, and levels match. Change them there to map more.',
      );
    const { running, endpoint = 'http://127.0.0.1:4318' } = actions.receiver();
    return infoCard(
      'No spans yet',
      `The service map is drawn from OpenTelemetry spans.${running ? ` The receiver listens on ${endpoint}: run an app with OTEL_EXPORTER_OTLP_ENDPOINT=${endpoint} to send them.` : ''} Spans of a shared session are mapped once you choose one of its sources.`,
      running ? [] : [actions.receiverButton()],
    );
  }

  function render() {
    if (!map) return;
    actions.rail('Services', railItems());
    const empty = !map.nodes.length;
    const matching = narrowed() ? ' that match the Logs tab’s filter' : '';
    setStatus(
      elements.tracesStatus,
      empty ? 'No spans yet' : `${plural(map.traces, 'request')}, ${plural(map.spans, 'span')}${matching}`,
      empty,
    );
    const { running, endpoint } = actions.receiver();
    if (empty) showCard(elements.requestsEmpty, `map ${narrowed()} ${running} ${endpoint}`, emptyCard);
    else elements.requestsEmpty.hidden = true;
    main.hidden = empty;
    const keeps = (stats: CallStats) => (!failedOnly || hasFailed(stats)) && (!slowOnly || isSlow(stats));
    part = drawnPart(map, actions.hidden, failedOnly || slowOnly ? keeps : undefined);
    layout = mapLayout(part.nodes, part.edges);
    const held = document.activeElement as HTMLElement | null;
    const focused = held && canvas.contains(held) ? held.dataset.node : undefined;
    const elsewhere = !current || !node(current);
    if (elsewhere) current = layout.columns[0]?.[0];
    canvas.style.width = `${layout.width}px`;
    canvas.style.height = `${layout.height}px`;
    const labels = part.nodes.filter(({ kind }) => kind !== 'service').map(kindLabel);
    canvas.replaceChildren(lines(), ...labels, ...part.nodes.map(card));
    if (focused !== undefined) cardOf(node(focused) ? focused : current)?.focus();
    text.replaceChildren(
      ...(part.nodes.length
        ? [callTable()]
        : [create('p', 'view-status', empty ? '' : 'No calls match the rail’s filters.')]),
    );
    text.classList.toggle('map-text-only', part.nodes.length > 0);
    note.textContent = leftOut(map);
    note.hidden = !note.textContent;
    pick(picked);
    // A new map starts where requests do, which may be some way down it.
    if (elsewhere) cardOf(current)?.scrollIntoView({ block: 'center', inline: 'start' });
  }

  const cards = () => [...canvas.querySelectorAll<HTMLElement>('.map-node')];
  const cardOf = (id: string | undefined) => cards().find((element) => element.dataset.node === id);

  function placed<T extends HTMLElement>(element: T, id: string): T {
    const { x, y } = layout!.places.get(id)!;
    // Positions are set through the CSSOM, which the webview's style policy allows.
    element.style.left = `${x}px`;
    element.style.top = `${y}px`;
    return element;
  }

  const kindLabel = (item: ServiceMapNode) => {
    const label = placed(create('span', 'map-kind', kindOf(item)), item.id);
    label.ariaHidden = 'true';
    return label;
  };

  function card(item: ServiceMapNode): HTMLElement {
    const element = placed(create('button', `map-node map-${item.kind}`), item.id);
    element.dataset.node = item.id;
    element.tabIndex = item.id === current ? 0 : -1;
    // A service whose spans all ran inside another's request took none of its own.
    const stats = item.count ? statsText(item, countedBy(item)) : plural(item.spans ?? 0, 'span');
    const failed = failedText(item);
    // What the card says, in its order, and then what it is.
    element.ariaLabel = `${[item.name, failed, stats].filter(Boolean).join(' ')}, ${kindOf(item)}`;
    element.dataset.tip = [item.name, item.address, stats, failed].filter(Boolean).join('\n');
    if (item.kind === 'service') {
      const dot = create('span', 'service-dot');
      dot.style.background = serviceColor(item.name);
      element.append(dot);
    }
    const body = create('span', 'map-card');
    const title = create('span', 'map-title');
    title.append(create('span', 'map-name', item.name));
    // The spaces keep the words apart where the card is read as one text.
    if (failed) title.append(create('span', 'map-failed', ` ${failed}`));
    body.append(title, create('span', 'map-stats', ` ${stats}`));
    element.append(body);
    return element;
  }

  function svg(tag: string, attributes: Record<string, string>): SVGElement {
    const element = document.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    return element;
  }

  /** The lines between the cards. They are pointer targets only: a card's details list the same calls for the keyboard. */
  function lines(): SVGElement {
    const { width, height, routes } = layout!;
    const drawing = svg('svg', {
      class: 'map-lines',
      width: String(width),
      height: String(height),
      'aria-hidden': 'true',
    });
    part.edges.forEach((edge, index) => {
      const { path, x, y } = routes[index];
      const line = svg('g', { class: `map-edge ${edge.kind}${edge.errors ? ' failed' : ''}` });
      line.dataset.edge = keyOf(edge);
      line.dataset.tip = [`${nameOf(edge.from)} to ${nameOf(edge.to)}`, statsText(edge, edge.kind), failedText(edge)]
        .filter(Boolean)
        .join('\n');
      line.append(
        svg('path', { class: 'map-line', d: path }),
        svg('path', { class: 'map-arrow', d: `M${x} ${y}l-8 -5v10z` }),
        // Wider than the line, so that it can be pointed at.
        svg('path', { class: 'map-hit', d: path }),
      );
      drawing.append(line);
    });
    return drawing;
  }

  /** The map in words, for screen readers: every call on it, a row each. */
  function callTable(): HTMLElement {
    const table = create('table');
    table.ariaLabel = 'Calls on the service map';
    const head = create('tr');
    for (const title of ['From', 'To', 'What it is', 'Calls', 'Failed', 'p50', 'p95'])
      head.append(create('th', '', title));
    const thead = create('thead');
    thead.append(head);
    const body = create('tbody');
    const ms = (value: number | undefined) => (value === undefined ? '' : formatDuration(value));
    for (const edge of part.edges) {
      const row = create('tr');
      row.append(
        cell(nameOf(edge.from)),
        cell(nameOf(edge.to)),
        cell(kindOf(node(edge.to)!)),
        cell(plural(edge.count, edge.kind)),
        cell(edge.errors),
        cell(ms(edge.p50)),
        cell(ms(edge.p95)),
      );
      body.append(row);
    }
    table.append(thead, body);
    return table;
  }

  /** Chooses a node or an edge, or with nothing closes the details. */
  function pick(next: string | undefined) {
    const item = next === undefined ? undefined : node(next);
    const edge = item ? undefined : part.edges.find((candidate) => keyOf(candidate) === next);
    picked = item || edge ? next : undefined;
    for (const element of cards()) {
      const id = element.dataset.node!;
      element.ariaPressed = String(id === picked);
      element.classList.toggle('linked', !!edge && (id === edge.from || id === edge.to));
    }
    // Among many lines, a card's own are found by standing out with it.
    const own = new Set(part.edges.filter(({ from, to }) => item && (from === next || to === next)).map(keyOf));
    for (const line of canvas.querySelectorAll<HTMLElement>('.map-edge')) {
      line.classList.toggle('picked', line.dataset.edge === picked);
      line.classList.toggle('linked', own.has(line.dataset.edge!));
    }
    details.hidden = !picked;
    if (item) details.replaceChildren(...nodeDetails(item));
    else if (edge) details.replaceChildren(...edgeDetails(edge));
    else details.replaceChildren();
  }

  function heading(title: string, kind: string): HTMLElement[] {
    const row = create('div', 'map-details-head');
    const close = create('button', 'icon-button map-close', '×');
    close.title = close.ariaLabel = 'Close these details';
    scope.click(close, closeDetails);
    const name = create('h3', '', title);
    name.title = title;
    row.append(name, close);
    return kind ? [row, create('p', 'map-stats', kind)] : [row];
  }

  function figures(stats: CallStats, counted: Counted): HTMLElement {
    const list = create('dl', 'map-figures');
    const add = (label: string, value: string, className = '') => {
      const line = create('div', className);
      line.append(create('dt', '', label), create('dd', '', value));
      list.append(line);
    };
    add(`${counted[0].toUpperCase()}${counted.slice(1)}s`, stats.count.toLocaleString());
    if (stats.errors)
      add(
        'Failed',
        `${stats.errors.toLocaleString()} (${Math.round((stats.errors / stats.count) * 100)}%)`,
        'map-failed',
      );
    else add('Failed', '0');
    if (stats.p50 !== undefined) add('p50', formatDuration(stats.p50));
    if (stats.p95 !== undefined) add('p95', formatDuration(stats.p95));
    return list;
  }

  function action(label: string, title: string, run: () => void): HTMLElement {
    const button = create('button', '', label);
    button.title = title;
    scope.click(button, run);
    return button;
  }

  function logsAction(names: string[]): HTMLElement[] {
    if (!names.length) return [];
    const query = names.map((name) => `service:${JSON.stringify(name)}`).join(' OR ');
    return [
      action(`Show logs of ${names.join(' and ')}`, 'Show these services’ retained logs in the Logs tab', () =>
        actions.showLogs(query),
      ),
    ];
  }

  function actionRow(buttons: HTMLElement[]): HTMLElement {
    const row = create('div', 'trace-detail-actions');
    row.append(...buttons);
    return row;
  }

  function example(edge: ServiceMapEdge): HTMLElement {
    const [label, title] = edge.errors
      ? [
          edge.errors > 1 ? 'Open the slowest failed one' : 'Open the failed one',
          'Open the request of this failed call',
        ]
      : ['Open the slowest one', 'Open the request of the slowest of these'];
    return action(label, title, () => actions.showSpan(edge.example.traceId, edge.example.spanId));
  }

  function edgeDetails(edge: ServiceMapEdge): HTMLElement[] {
    const title = `${nameOf(edge.from)} to ${nameOf(edge.to)}`;
    const services = [...new Set([edge.from, edge.to])].filter((id) => node(id)?.kind === 'service').map(nameOf);
    return [
      ...heading(title, edge.kind === 'message' ? 'Messages, whose sender does not wait for an answer' : ''),
      figures(edge, edge.kind),
      actionRow([
        action('Show these requests', 'List the requests that made these calls', () =>
          actions.showRequests({ from: edge.from, to: edge.to, ...filter }, title),
        ),
        example(edge),
        ...logsAction(services),
      ]),
    ];
  }

  function nodeDetails(item: ServiceMapNode): HTMLElement[] {
    const into = part.edges.filter((edge) => edge.to === item.id);
    const from = part.edges.filter((edge) => edge.from === item.id);
    // The request to open: the slowest failed call to it, or with none failed the slowest.
    const [worst] = [...into].sort((a, b) => Number(!!b.errors) - Number(!!a.errors) || (b.p95 ?? 0) - (a.p95 ?? 0));
    const links = (title: string, edges: ServiceMapEdge[], end: 'from' | 'to') => {
      if (!edges.length) return [];
      const list = create('ul', 'map-calls');
      list.ariaLabel = title;
      for (const edge of edges) {
        const line = create('li');
        const button = create('button', 'link-button', nameOf(edge[end]));
        button.title = 'Show these calls';
        scope.click(button, () => {
          pick(keyOf(edge));
          details.querySelectorAll<HTMLElement>('.map-close')[0]?.focus();
        });
        line.append(
          button,
          create('span', 'map-stats', [statsText(edge, edge.kind), failedText(edge)].filter(Boolean).join(', ')),
        );
        list.append(line);
      }
      return [create('h4', '', title), list];
    };
    return [
      ...heading(item.name, [kindOf(item), item.address].filter(Boolean).join(', ')),
      figures(item, countedBy(item)),
      actionRow([
        action('Show these requests', `List the requests that reached ${item.name}`, () =>
          actions.showRequests({ to: item.id, ...filter }, item.name),
        ),
        ...(worst ? [example(worst)] : []),
        ...logsAction(item.kind === 'service' ? [item.name] : []),
      ]),
      ...links('Called by', into, 'from'),
      ...links('Calls', from, 'to'),
    ];
  }

  /** Closes the details, giving focus back to the card they were of, or that made the calls. */
  function closeDetails() {
    const edge = part.edges.find((candidate) => keyOf(candidate) === picked);
    const home = edge?.from ?? picked;
    pick(undefined);
    if (home !== undefined) focus(home);
  }

  function focus(id: string) {
    current = id;
    for (const element of cards()) element.tabIndex = element.dataset.node === id ? 0 : -1;
    cardOf(id)?.focus();
  }

  scope.click(canvas, (event) => {
    const { node: id, edge } =
      (event.target as HTMLElement).closest<HTMLElement>('[data-node], [data-edge]')?.dataset ?? {};
    if (id !== undefined) focus(id);
    const next = id ?? edge;
    pick(next === picked ? undefined : next);
  });
  scope.listen(canvas, 'keydown', (event) => {
    const id = (event.target as HTMLElement).closest<HTMLElement>('[data-node]')?.dataset.node;
    if (!id || !layout) return;
    const next = nextNode(layout, part.edges, id, (event as KeyboardEvent).key);
    if (!next) return;
    event.preventDefault();
    focus(next);
  });
  scope.listen(elements.serviceMap, 'keydown', (event) => {
    if ((event as KeyboardEvent).key !== 'Escape' || picked === undefined) return;
    event.stopPropagation();
    closeDetails();
  });

  return {
    show,
    hide,
    update,
    receive,
    fail,
    /** The panel's search, source, run, or levels changed, or the receiver started or stopped. */
    filterChanged: () => actions.visible() && load(),
    receiverChanged: () => actions.visible() && render(),
  };
}

const hasFailed = ({ errors }: CallStats) => errors > 0;
const isSlow = ({ p95 }: CallStats) => (p95 ?? 0) >= SLOW_MS;

/** What is not on the map, a sentence each; nothing when all of it is. */
function leftOut({ orphans, unnamed, omitted }: ServiceMap): string {
  const more = [
    omitted.nodes && plural(omitted.nodes, 'service or host', 'services and hosts'),
    omitted.edges && plural(omitted.edges, 'line'),
    omitted.spans && plural(omitted.spans, 'older span'),
  ].filter(Boolean);
  return [
    orphans && `${plural(orphans, 'span')} came without the span that made the call, so who called is not shown.`,
    unnamed && `${plural(unnamed, 'call')} did not say what ${unnamed === 1 ? 'it' : 'they'} called.`,
    more.length &&
      `Left out, because there is too much to draw: ${more.join(', ')}. A search in the Logs tab narrows the map.`,
  ]
    .filter(Boolean)
    .join(' ');
}
