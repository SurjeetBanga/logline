import { roundMs } from './traces';
import { spanDurationMs, type Span } from './otlp';
import { isCalling, spanPeer, type PeerKind, type SpanPeer } from './span-peers';
import { byText } from './span-tree';

// The service map: which services called which over many traces, and the databases, queues, and hosts they called
// that send no spans themselves.

/** The most spans read, newest traces first, and the most nodes and edges sent. */
export const MAP_SPANS = 20000;
export const MAP_NODES = 100;
export const MAP_EDGES = 300;

const SERVER = 2;
const CLIENT = 3;
const CONSUMER = 5;

/** How a set of calls went. Durations are in milliseconds, and left out when there were no calls. */
export interface CallStats {
  count: number;
  errors: number;
  p50?: number;
  p95?: number;
}

export interface ServiceMapNode extends CallStats {
  /** The same from one map to the next. */
  id: string;
  kind: 'service' | PeerKind;
  name: string;
  /** For a database or a queue, such as `postgresql` or `kafka`. */
  system?: string;
  /** For a database, where it answers, when its name is not that. */
  address?: string;
  /** For a service, all of its spans; `count` is only the requests and messages it began work on. */
  spans?: number;
  /** For a service, how many traces began in it. */
  roots?: number;
  /** How many calls it is from where requests begin, for drawing the map from left to right. */
  layer: number;
}

export interface ServiceMapEdge extends CallStats {
  /** Node ids; the same one when a service calls itself. */
  from: string;
  to: string;
  /** A call waits for its answer; a message does not, and its durations are those of handling or sending it. */
  kind: 'call' | 'message';
  /** The slowest failed call, or with none failed the slowest. */
  example: { traceId: string; spanId: string };
}

export interface ServiceMap {
  /** Services first and then by count. */
  nodes: ServiceMapNode[];
  /** The most used first. */
  edges: ServiceMapEdge[];
  /** What the map was drawn from. */
  traces: number;
  spans: number;
  /** Spans whose parent was not received, or is no longer retained, so who called them is not known. */
  orphans: number;
  /** Client spans that name nothing they called, so they are not on the map. */
  unnamed: number;
  /** Left out because there was too much: spans not read, and nodes and edges not sent. */
  omitted: { spans: number; nodes: number; edges: number };
}

/** Calls being counted. */
class Tally {
  errors = 0;
  private readonly durations: number[] = [];
  example?: { traceId: string; spanId: string };
  private exampleFailed = false;
  private exampleMs = -1;

  get count(): number {
    return this.durations.length;
  }

  add(span: Span, ms: number, failed: boolean): void {
    this.durations.push(ms);
    if (failed) this.errors++;
    if (failed === this.exampleFailed ? ms <= this.exampleMs : this.exampleFailed) return;
    this.example = { traceId: span.traceId, spanId: span.spanId };
    this.exampleFailed = failed;
    this.exampleMs = ms;
  }

  stats(): CallStats {
    const sorted = Float64Array.from(this.durations).sort();
    // As Analyze and the Requests tab pick theirs.
    const at = (share: number) => roundMs(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]);
    return { count: this.count, errors: this.errors, ...(sorted.length ? { p50: at(0.5), p95: at(0.95) } : {}) };
  }
}

interface Node {
  id: string;
  kind: ServiceMapNode['kind'];
  name: string;
  peer?: SpanPeer;
  tally: Tally;
  spans: number;
  roots: number;
}

interface Edge {
  from: Node;
  to: Node;
  kind: ServiceMapEdge['kind'];
  tally: Tally;
}

type SpansById = ReadonlyMap<string, Span>;

const failed = (span: Span) => span.status.code === 2;

export function serviceMap(
  traces: Iterable<readonly [string, readonly Span[]]>,
  options: { spans?: number; nodes?: number; edges?: number } = {},
): ServiceMap {
  const { read, spans, omitted } = newest(traces, options.spans ?? MAP_SPANS);
  const graph = new Graph(read);
  graph.read();
  return {
    ...graph.result(options.nodes ?? MAP_NODES, options.edges ?? MAP_EDGES, omitted),
    traces: read.size,
    spans,
  };
}

/** A node of the map by its id, or with `from` the calls one node makes to it. */
export interface MapPart {
  from?: string;
  to: string;
}

/** The traces behind a node or an edge of the map drawn from the same traces: those its counts come from. */
export function tracesThrough(traces: Iterable<readonly [string, readonly Span[]]>, part: MapPart): Set<string> {
  const graph = new Graph(newest(traces, MAP_SPANS).read, part);
  graph.read();
  return graph.through;
}

/** The spans to read by trace and id: those of the traces that arrived last, up to a limit. */
function newest(traces: Iterable<readonly [string, readonly Span[]]>, limit: number) {
  const read = new Map<string, SpansById>();
  let spans = 0,
    omitted = 0;
  for (const [traceId, all] of [...traces].reverse()) {
    const taken = Math.max(0, Math.min(all.length, limit - spans));
    omitted += all.length - taken;
    if (!taken) continue;
    spans += taken;
    read.set(traceId, new Map(all.slice(0, taken).map((span) => [span.spanId, span])));
  }
  return { read, spans, omitted };
}

class Graph {
  private readonly nodes = new Map<string, Node>();
  private readonly edges = new Map<string, Edge>();
  private readonly peers = new Map<Span, SpanPeer | undefined>();
  /** The service that answered at each address, or null where several did, as behind a gateway. */
  private readonly answering = new Map<string, Node | null>();
  /** Calling spans whose other end is a span on the map, and those above them that made the same call. */
  private readonly answered = new Set<Span>();
  /** Calling spans read so far: whether the call is counted, by the span or by one above it. */
  private readonly counted = new Map<Span, boolean>();
  private readonly unnamed = new Set<Span>();
  private readonly sent = new Set<Span>();
  /** The spans in other services, or instances, that each span led to. */
  private readonly calls = new Map<Span, Span[]>();
  private orphans = 0;
  /** The traces that pass through `part`. */
  readonly through = new Set<string>();

  constructor(
    private readonly traces: ReadonlyMap<string, SpansById>,
    private readonly part?: MapPart,
  ) {}

  read(): void {
    for (const byId of this.traces.values()) for (const span of byId.values()) this.readIncoming(span, byId);
    // Which hosts are services is known only once every trace has been read.
    this.joinCalls();
    for (const byId of this.traces.values()) for (const span of byId.values()) this.readOutgoing(span, byId);
  }

  private peerOf(span: Span): SpanPeer | undefined {
    if (!this.peers.has(span)) this.peers.set(span, spanPeer(span));
    return this.peers.get(span);
  }

  private queueOf(span: Span | undefined): SpanPeer | undefined {
    const peer = span && this.peerOf(span);
    return peer?.kind === 'queue' ? peer : undefined;
  }

  private node(id: string, kind: Node['kind'], name: string, peer?: SpanPeer): Node {
    let node = this.nodes.get(id);
    if (!node) this.nodes.set(id, (node = { id, kind, name, peer, tally: new Tally(), spans: 0, roots: 0 }));
    return node;
  }

  private service(name: string): Node {
    return this.node(`service:${name}`, 'service', name);
  }

  private peerNode(peer: SpanPeer): Node {
    return this.node(peer.id, peer.kind, peer.name, peer);
  }

  private count(from: Node, to: Node, kind: Edge['kind'], span: Span, ms: number, isFailed: boolean): void {
    if (this.part?.to === to.id && (this.part.from ?? from.id) === from.id) this.through.add(span.traceId);
    const key = `${kind}\0${from.id}\0${to.id}`;
    let edge = this.edges.get(key);
    if (!edge) this.edges.set(key, (edge = { from, to, kind, tally: new Tally() }));
    edge.tally.add(span, ms, isFailed);
    // A service counts its own requests, from its own spans.
    if (to.kind !== 'service') to.tally.add(span, ms, isFailed);
  }

  /** The service a span ran in, and the span or messages that led to it. */
  private readIncoming(span: Span, byId: SpansById): void {
    const service = this.service(span.service);
    service.spans++;
    if (this.part && !this.part.from && this.part.to === service.id) this.through.add(span.traceId);
    const parent = parentOf(span, byId);
    if (!span.parentSpanId) service.roots++;
    else if (!parent && span.parentSpanId !== span.spanId) this.orphans++;
    // A service that calls itself has a client span and a server span like any other call.
    const across =
      parent && (parent.service !== span.service || (isCalling(parent) && isReceiving(span.kind))) ? parent : undefined;
    // A framework's server span inside the HTTP server's is one request.
    const inner = !across && !!parent && isReceiving(parent.kind);
    if (!span.parentSpanId || across || (isReceiving(span.kind) && !inner))
      service.tally.add(span, spanDurationMs(span), failed(span));

    const taken = this.queueOf(span);
    if (span.kind === CONSUMER || taken?.receives) this.readMessage(span, parent, across, taken, service);
    else if (across) {
      const calls = this.calls.get(across);
      if (calls) calls.push(span);
      else this.calls.set(across, [span]);
    }
  }

  private readMessage(
    span: Span,
    parent: Span | undefined,
    sender: Span | undefined,
    taken: SpanPeer | undefined,
    service: Node,
  ): void {
    // Receiving a message and then processing it, one span inside the other, is one message.
    if (parent && !sender && this.queueOf(parent)?.receives) return;
    // Its producers: the span above it, or the spans it links to.
    const senders = (
      sender ? [sender] : (span.links ?? []).map((link) => this.traces.get(link.traceId)?.get(link.spanId))
    ).filter((from): from is Span => !!from && from !== span);
    // A broker may give a consumer's queue another name than the exchange its producer sent to; the producer's is used,
    // so that the map leads from one to the other.
    const queue = senders.map((from) => this.queueOf(from)).find((peer) => peer && !peer.receives) ?? taken;
    if (queue) this.countFrom(this.peerNode(queue), service, span);
    const seen = new Set<string>();
    for (const from of senders) {
      if (this.queueOf(from)) continue;
      this.answered.add(from);
      if (queue) {
        // The producer does not say where it sent to; its consumer does.
        if (this.sent.has(from)) continue;
        this.sent.add(from);
        this.count(
          this.service(from.service),
          this.peerNode(queue),
          'message',
          from,
          spanDurationMs(from),
          failed(from),
        );
      } else if (!seen.has(from.service)) {
        // One span that takes a batch from one service handles it once.
        seen.add(from.service);
        this.countFrom(this.service(from.service), service, span);
      }
    }
  }

  private countFrom(from: Node, service: Node, span: Span): void {
    this.count(from, service, 'message', span, spanDurationMs(span), failed(span));
  }

  /** Counts the calls between services, once every span has been read. */
  private joinCalls(): void {
    for (const [caller, spans] of this.calls) {
      // What the caller waited is what a call took; a server's own time leaves out the way there and back. A caller
      // whose one span led to several calls says nothing about each.
      const waited = caller.kind === CLIENT && spans.length === 1 ? caller : undefined;
      const address = isCalling(caller) ? this.peerOf(caller)?.address : undefined;
      for (const span of spans) {
        const service = this.service(span.service);
        this.count(
          this.service(caller.service),
          service,
          'call',
          span,
          spanDurationMs(waited ?? span),
          failed(span) || (!!waited && failed(waited)),
        );
        if (!address) continue;
        const known = this.answering.get(address);
        this.answering.set(address, known === undefined || known === service ? service : null);
      }
      // A client over another, such as an SDK over HTTP, made the same call.
      const byId = this.traces.get(caller.traceId)!;
      for (
        let above: Span | undefined = caller;
        above && isCalling(above) && !this.answered.has(above);
        above = callerAbove(above, byId)
      )
        this.answered.add(above);
    }
  }

  /** What a client or producer span called that sent no span of its own. */
  private readOutgoing(span: Span, byId: SpansById): void {
    if (!isCalling(span) || this.counted.has(span)) return;
    // From the outermost client down: the outermost that names something counts, and those inside it are how.
    const chain: Span[] = [];
    for (let above: Span | undefined = span; above && !this.counted.has(above); above = callerAbove(above, byId)) {
      this.counted.set(above, false);
      chain.push(above);
    }
    for (const call of chain.reverse()) {
      const above = callerAbove(call, byId);
      if (above) this.unnamed.delete(above);
      this.counted.set(call, (!!above && this.counted.get(above)!) || this.countOutgoing(call));
    }
  }

  private countOutgoing(span: Span): boolean {
    const peer = this.peerOf(span);
    // What it took from a queue was counted with the messages.
    if (peer?.receives) return true;
    if (this.answered.has(span) && peer?.kind !== 'queue') return false;
    if (!peer) {
      if (!acknowledges(span)) this.unnamed.add(span);
      return false;
    }
    const known =
      peer.kind === 'external'
        ? ((peer.service !== undefined ? this.nodes.get(`service:${peer.service}`) : undefined) ??
          (peer.address !== undefined ? this.answering.get(peer.address) : undefined))
        : undefined;
    this.count(
      this.service(span.service),
      known ?? this.peerNode(peer),
      peer.kind === 'queue' ? 'message' : 'call',
      span,
      spanDurationMs(span),
      failed(span),
    );
    return true;
  }

  result(maxNodes: number, maxEdges: number, spansOmitted: number): Omit<ServiceMap, 'traces' | 'spans'> {
    const nodes = [...this.nodes.values()]
      .sort(
        (a, b) =>
          Number(b.kind === 'service') - Number(a.kind === 'service') ||
          b.tally.count - a.tally.count ||
          byText(a.id, b.id),
      )
      .slice(0, maxNodes);
    const kept = new Set(nodes);
    const edges = [...this.edges.values()]
      .filter((edge) => kept.has(edge.from) && kept.has(edge.to))
      .sort(
        (a, b) =>
          b.tally.count - a.tally.count ||
          byText(a.from.id, b.from.id) ||
          byText(a.to.id, b.to.id) ||
          byText(a.kind, b.kind),
      )
      .slice(0, maxEdges);
    const layers = layersOf(nodes, edges);
    return {
      nodes: nodes.map((node) => ({
        id: node.id,
        kind: node.kind,
        name: node.name,
        ...(node.peer?.system ? { system: node.peer.system } : {}),
        ...(node.kind === 'database' && node.peer?.address && node.peer.address !== node.name
          ? { address: node.peer.address }
          : {}),
        ...(node.kind === 'service' ? { spans: node.spans, roots: node.roots } : {}),
        ...node.tally.stats(),
        layer: layers.get(node)!,
      })),
      edges: edges.map(({ from, to, kind, tally }) => ({
        from: from.id,
        to: to.id,
        kind,
        ...tally.stats(),
        example: tally.example!,
      })),
      orphans: this.orphans,
      unnamed: this.unnamed.size,
      omitted: {
        spans: spansOmitted,
        nodes: this.nodes.size - nodes.length,
        edges: this.edges.size - edges.length,
      },
    };
  }
}

const isReceiving = (kind: number) => kind === SERVER || kind === CONSUMER;
const acknowledges = (span: Span) =>
  (span.attributes['messaging.operation.type'] ?? span.attributes['messaging.operation']) === 'settle';

function parentOf(span: Span, byId: SpansById): Span | undefined {
  const parent = span.parentSpanId ? byId.get(span.parentSpanId) : undefined;
  return parent === span ? undefined : parent;
}

/** The client or producer span directly above one in the same service, which made the same call in other words. */
function callerAbove(span: Span, byId: SpansById): Span | undefined {
  const parent = parentOf(span, byId);
  return parent && isCalling(parent) && parent.service === span.service ? parent : undefined;
}

/** How many edges each node is from a service nothing calls; services that only call each other start where most requests do. */
function layersOf(nodes: readonly Node[], edges: readonly Edge[]): Map<Node, number> {
  const next = new Map<Node, Node[]>();
  const called = new Set<Node>();
  for (const { from, to } of edges) {
    if (from === to) continue;
    called.add(to);
    next.set(from, [...(next.get(from) ?? []), to]);
  }
  const layers = new Map<Node, number>();
  const walk = (starts: readonly Node[]) => {
    let row = starts.filter((node) => !layers.has(node));
    for (const node of row) layers.set(node, 0);
    for (let layer = 1; row.length; layer++) {
      const reached: Node[] = [];
      for (const node of row)
        for (const to of next.get(node) ?? [])
          if (!layers.has(to)) {
            layers.set(to, layer);
            reached.push(to);
          }
      row = reached;
    }
  };
  walk(nodes.filter((node) => !called.has(node)));
  for (const node of [...nodes].sort((a, b) => b.roots - a.roots)) walk([node]);
  return layers;
}
