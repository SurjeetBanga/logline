// What each kind of connection is, in one place: the editor, the Logs panel,
// and the connection form ask this instead of testing for each type, so a new
// kind of store is one entry here and one connector.
import type {
  AzureConnection,
  AzurePipelinesConnection,
  CloudWatchConnection,
  ConnectionConfig,
  ConnectionType,
  GcpConnection,
  GitHubActionsConnection,
  SqliteConnection,
} from './connections';

export interface ConnectionKind {
  /** The store's name, as the panel says it. */
  label: string;
  /** What the form says it is for. */
  description: string;
  /** A log service is searched as it is; a database once a log table or collection is mapped. */
  service: boolean;
  /** A CI system, whose failed jobs are searched as logs: offered apart from the log services. */
  ci?: true;
  icon: 'cloud' | 'database';
  /** What one fetched record is called. */
  noun: 'log' | 'row' | 'document';
  /** The language of queries a person types and runs, for stores that take them. */
  language?: 'sql' | 'mongo';
  /** A search syntax of the store's own that Run and Tail can send as typed. */
  native?: {
    /** The toggle's label: `Datadog syntax`. */
    label: string;
    /** The toggle's tooltip. */
    title: string;
  };
  /** The store's own query for one trace's logs, when a trace id is not a search of the mapped trace field. */
  traceQuery?(traceId: string): string;
  /** For a log service, which fields its searches use, as the form explains them. */
  fields?: string;
  /** What holds a database's logs, as the form names it: `table` when left out. */
  container?: 'collection' | 'index pattern';
  /** A database that is only searched, with no queries to type, needs its logs mapped. */
  mappingRequired?: boolean;
  /** Whether the store can list the services that logged in a range. */
  services: boolean;
  /** The setting that caps one search, when it is not `connectionMaxRows`. */
  maxRowsSetting?: 'datadogMaxRows' | 'logServiceMaxRows';
  /** What is kept in secret storage: a password, or a service's keys. */
  secret: 'none' | 'password' | 'keys';
}

/** Every kind of connection, in the order the form offers them. */
export const CONNECTION_KINDS: Record<ConnectionType, ConnectionKind> = {
  datadog: {
    label: 'Datadog',
    description: 'Search the logs of a Datadog organization',
    service: true,
    icon: 'cloud',
    noun: 'log',
    native: { label: 'Datadog syntax', title: "Type the query in Datadog's own syntax, sent as you type it" },
    traceQuery: (traceId) => `trace_id:${traceId}`,
    fields: 'Searches use Datadog’s own fields: service, host, status, and @attributes.',
    services: true,
    maxRowsSetting: 'datadogMaxRows',
    secret: 'keys',
  },
  cloudwatch: {
    label: 'CloudWatch',
    description: 'Search the log groups of an AWS account',
    service: true,
    icon: 'cloud',
    noun: 'log',
    native: { label: 'Filter pattern', title: 'Type a CloudWatch filter pattern, sent as you type it' },
    traceQuery: (traceId) => {
      const id = JSON.stringify(traceId);
      return `{ $.traceId = ${id} || $.trace_id = ${id} || $.trace.id = ${id} }`;
    },
    fields:
      'Searches become CloudWatch filter patterns: a field such as level:error matches the fields of JSON logs, whole and with case, as CloudWatch does.',
    services: true,
    maxRowsSetting: 'logServiceMaxRows',
    secret: 'none',
  },
  gcp: {
    label: 'Cloud Logging',
    description: 'Search the logs of a Google Cloud project',
    service: true,
    icon: 'cloud',
    noun: 'log',
    native: { label: 'Logging query', title: 'Type a query in the Logging query language, sent as you type it' },
    // The trace field is `projects/<project>/traces/<id>`; the id alone is a part of it.
    traceQuery: (traceId) => `trace:${JSON.stringify(traceId)}`,
    fields:
      'Searches become the Logging query language: words are searched as Cloud Logging does, and fields such as level:error match severity and the fields of JSON payloads.',
    services: false,
    maxRowsSetting: 'logServiceMaxRows',
    secret: 'none',
  },
  azure: {
    label: 'Azure Monitor',
    description: 'Search a Log Analytics workspace, with its Application Insights and container logs',
    service: true,
    icon: 'cloud',
    noun: 'log',
    native: {
      label: 'KQL',
      title: "Type a KQL query, sent as you type it; one that starts with | reads the connection's tables",
    },
    fields:
      'Searches become KQL: words match any column without case, and fields such as service:checkout or status:5xx match columns, custom properties, and the fields of JSON logs.',
    services: false,
    maxRowsSetting: 'logServiceMaxRows',
    secret: 'none',
  },
  loki: {
    label: 'Loki',
    description: 'Search the logs of Grafana Loki or Grafana Cloud',
    service: true,
    icon: 'cloud',
    noun: 'log',
    native: {
      label: 'LogQL',
      title: "Type a LogQL query, sent as you type it; one that starts with | reads the connection's streams",
    },
    // Pipeline stages alone run on the connection's selector.
    traceQuery: (traceId) => `|= ${JSON.stringify(traceId)}`,
    fields:
      'Searches become LogQL: words match a line without case, and fields are read from JSON lines and stream labels.',
    services: true,
    maxRowsSetting: 'logServiceMaxRows',
    secret: 'password',
  },
  splunk: {
    label: 'Splunk',
    description: 'Search the indexes of Splunk Enterprise or Splunk Cloud',
    service: true,
    icon: 'cloud',
    noun: 'log',
    native: {
      label: 'SPL',
      title: "Type a search in SPL, sent as you type it; one that names no index reads the connection's",
    },
    traceQuery: (traceId) => JSON.stringify(traceId),
    fields:
      'Searches become SPL: words match any part of a log without case, and fields such as status:5xx match the ones Splunk extracts.',
    services: true,
    maxRowsSetting: 'logServiceMaxRows',
    secret: 'password',
  },
  'github-actions': {
    label: 'GitHub Actions',
    description: 'The logs of the CI jobs that failed in a GitHub repository',
    service: true,
    ci: true,
    icon: 'cloud',
    noun: 'log',
    fields:
      'Searches run on the fetched job logs: their fields are run, workflow, job, step, and, for a failed test, test, file, and line.',
    services: true,
    maxRowsSetting: 'logServiceMaxRows',
    secret: 'none',
  },
  'gitlab-ci': {
    label: 'GitLab CI',
    description: 'The logs of the CI jobs that failed in a GitLab project, on gitlab.com or your own GitLab',
    service: true,
    ci: true,
    icon: 'cloud',
    noun: 'log',
    fields:
      'Searches run on the fetched job logs: their fields are run, workflow, job, step, and, for a failed test, test, file, and line.',
    services: true,
    maxRowsSetting: 'logServiceMaxRows',
    secret: 'password',
  },
  'azure-pipelines': {
    label: 'Azure Pipelines',
    description: 'The logs of the CI jobs that failed in an Azure DevOps project',
    service: true,
    ci: true,
    icon: 'cloud',
    noun: 'log',
    fields:
      'Searches run on the fetched job logs: their fields are run, workflow, job, step, and, for a failed test, test, file, and line.',
    services: true,
    maxRowsSetting: 'logServiceMaxRows',
    secret: 'none',
  },
  postgres: {
    label: 'Postgres',
    description: 'Also Aurora PostgreSQL, RDS, Cloud SQL',
    service: false,
    icon: 'database',
    noun: 'row',
    language: 'sql',
    services: false,
    secret: 'password',
  },
  mysql: {
    label: 'MySQL',
    description: 'Also Aurora MySQL, MariaDB, RDS',
    service: false,
    icon: 'database',
    noun: 'row',
    language: 'sql',
    services: false,
    secret: 'password',
  },
  elasticsearch: {
    label: 'Elasticsearch',
    description: 'Also OpenSearch and Amazon OpenSearch Service',
    service: false,
    icon: 'database',
    noun: 'document',
    native: { label: 'Lucene', title: 'Type a query in Lucene syntax, as in Kibana, sent as you type it' },
    container: 'index pattern',
    mappingRequired: true,
    services: true,
    maxRowsSetting: 'logServiceMaxRows',
    secret: 'password',
  },
  mongodb: {
    label: 'MongoDB',
    description: 'Also Atlas, DocumentDB',
    service: false,
    icon: 'database',
    noun: 'document',
    container: 'collection',
    language: 'mongo',
    services: false,
    secret: 'password',
  },
  sqlite: {
    label: 'SQLite',
    description: 'A database file on this machine',
    service: false,
    icon: 'database',
    noun: 'row',
    language: 'sql',
    services: false,
    secret: 'none',
  },
};

export function connectionKind(type: ConnectionType): ConnectionKind {
  return CONNECTION_KINDS[type];
}

/** What the result line says the time went to: the service by name, or the database. */
export function storeName(type: ConnectionType): string {
  const kind = CONNECTION_KINDS[type];
  return kind.service || kind.language === 'mongo' ? kind.label : 'database';
}

/** A connection whose password or keys are kept in secret storage. */
export function keepsSecret(
  connection: ConnectionConfig,
): connection is Exclude<
  ConnectionConfig,
  | SqliteConnection
  | CloudWatchConnection
  | GcpConnection
  | AzureConnection
  | GitHubActionsConnection
  | AzurePipelinesConnection
> {
  return CONNECTION_KINDS[connection.type].secret !== 'none';
}
