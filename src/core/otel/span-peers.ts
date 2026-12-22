import type { Attributes, Span } from './otlp';

// What a span says it called: a database, a queue, or a host, by the current OpenTelemetry attribute names or those
// they replaced.

const CLIENT = 3;
const PRODUCER = 4;
const CONSUMER = 5;

export type PeerKind = 'database' | 'queue' | 'external';

/** What a span called, or for a consumer, what it was handed work by. */
export interface SpanPeer {
  kind: PeerKind;
  /** The same for every span that names the same thing. */
  id: string;
  name: string;
  /** Such as `postgresql` or `kafka`. */
  system?: string;
  /** Where it answers, as `host:port`, which may turn out to be a service that sends spans too. */
  address?: string;
  /** The service the caller says it called. */
  service?: string;
  /** For a queue, whether the span took from it rather than sent to it. */
  receives?: boolean;
}

const MAX_NAME = 200;
/** Ports that say nothing the kind of peer does not, and that one library reports and another leaves out. */
const USUAL_PORTS = new Set([
  '80',
  '443',
  '1433',
  '1521',
  '3306',
  '4222',
  '5432',
  '5672',
  '6379',
  '9042',
  '9092',
  '9200',
  '11211',
  '27017',
]);

/** The first of these attributes that has text or a number, as text. */
function read(attributes: Attributes, ...keys: string[]): string | undefined {
  for (const key of keys) {
    if (!Object.hasOwn(attributes, key)) continue;
    const value = attributes[key];
    const text = typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
    if (text) return text.slice(0, MAX_NAME);
  }
  return undefined;
}

/** A URL's or authority's host and port, without any user name and password in it. */
const AUTHORITY = /^(?:[a-z][a-z\d+.-]*:\/\/)?(?:[^/?#@]*@)?(\[[^\]/?#]+\]|[^:/?#]+)(?::(\d{1,5}))?/i;

function addressOf(attributes: Attributes): string | undefined {
  let host = read(attributes, 'server.address', 'net.peer.name');
  let port = read(attributes, 'server.port', 'net.peer.port');
  if (!host) {
    const match = AUTHORITY.exec(read(attributes, 'url.full', 'http.url', 'http.host') ?? '');
    host = match?.[1];
    port = match?.[2] ?? port;
  }
  host ??= read(attributes, 'network.peer.address', 'net.sock.peer.addr', 'net.peer.ip');
  if (!host) return undefined;
  host = host.toLowerCase();
  return port && !USUAL_PORTS.has(port) ? `${host}:${port}` : host;
}

/** Whether a span waits on, or hands work to, something outside its process. */
export const isCalling = (span: Span) => span.kind === CLIENT || span.kind === PRODUCER;

/** What a client, producer, or consumer span names, or nothing when it names nothing or is another kind of span. */
export function spanPeer(span: Span): SpanPeer | undefined {
  if (span.kind !== CLIENT && span.kind !== PRODUCER && span.kind !== CONSUMER) return undefined;
  const { attributes } = span;
  const messaging = read(attributes, 'messaging.system');
  const destination = destinationOf(attributes);
  if (messaging || destination) return queuePeer(span, messaging, destination);
  if (span.kind === CONSUMER) return undefined;
  const address = addressOf(attributes);
  const database = read(attributes, 'db.system.name', 'db.system');
  if (database) {
    const system = database.toLowerCase();
    const namespace = read(attributes, 'db.namespace', 'db.name');
    return {
      kind: 'database',
      id: `database:${system}|${address ?? ''}|${namespace ?? ''}`,
      // Redis numbers its databases, which names none of them.
      name: namespace && !/^\d+$/.test(namespace) ? namespace : (address ?? system),
      system,
      ...(address ? { address } : {}),
    };
  }
  const service = read(attributes, 'service.peer.name', 'peer.service');
  // A model provider or a remote API is worth showing by name when its host is not given.
  const name =
    service ?? address ?? read(attributes, 'gen_ai.provider.name', 'gen_ai.system') ?? read(attributes, 'rpc.service');
  if (!name) return undefined;
  return {
    kind: 'external',
    id: `external:${name}`,
    name,
    ...(address ? { address } : {}),
    ...(service ? { service } : {}),
  };
}

function destinationOf(attributes: Attributes): string | undefined {
  // A template, such as `orders.{region}`, is one queue where its names would each be another.
  const template = read(attributes, 'messaging.destination.template');
  if (template) return template;
  const name = read(attributes, 'messaging.destination.name', 'messaging.destination');
  const passing = ['messaging.destination.temporary', 'messaging.destination.anonymous', 'messaging.temp_destination'];
  return name && passing.some((key) => attributes[key] === true) ? '(temporary)' : name;
}

function queuePeer(span: Span, messaging: string | undefined, destination: string | undefined): SpanPeer | undefined {
  const operation = read(span.attributes, 'messaging.operation.type', 'messaging.operation')?.toLowerCase();
  // Acknowledging a message moves none.
  if (operation === 'settle') return undefined;
  const system = messaging?.toLowerCase();
  const receives =
    span.kind === CONSUMER || (span.kind === CLIENT && /^(?:receive|process|deliver)$/.test(operation ?? ''));
  return {
    kind: 'queue',
    id: `queue:${system ?? ''}|${destination ?? ''}`,
    name: destination ?? system!,
    ...(system ? { system } : {}),
    receives,
  };
}
