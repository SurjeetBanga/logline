import { displayText } from '../core/display-text';
import { startFakeHttp, type FakeAnswer, type FakeRequest } from './fake-http';
import { KqlError, runKql } from './fake-kql';

type Row = Record<string, unknown>;

// The columns a table always has, from its page in the Azure Monitor Logs reference; one without a value is null.
const APP = ['AppRoleInstance', 'AppRoleName', 'AppVersion', 'ClientIP', 'IKey', 'ItemCount', 'Measurements']
  .concat(['OperationId', 'OperationName', 'ParentId', 'Properties', '_ResourceId', 'SDKVersion', 'SessionId'])
  .concat(['TenantId', 'TimeGenerated', 'Type', 'UserId']);
const SCHEMA: Record<string, string[]> = {
  AppTraces: [...APP, 'Message', 'SeverityLevel'],
  AppExceptions: [...APP, 'Details', 'ExceptionType', 'InnermostMessage', 'InnermostType', 'Message'].concat([
    'OuterMessage',
    'OuterType',
    'ProblemId',
    'SeverityLevel',
  ]),
  AppRequests: [...APP, 'DurationMs', 'Id', 'Name', 'ResultCode', 'Success', 'Url'],
  AppDependencies: [...APP, 'Data', 'DependencyType', 'DurationMs', 'Id', 'Name', 'ResultCode', 'Success', 'Target'],
  ContainerLogV2: ['Computer', 'ContainerId', 'ContainerName', 'KubernetesMetadata', 'LogLevel', 'LogMessage'].concat([
    'LogSource',
    'PodName',
    'PodNamespace',
    '_ResourceId',
    'SourceSystem',
    'TenantId',
    'TimeGenerated',
    'Type',
  ]),
};
const DYNAMIC = new Set(['Properties', 'Measurements', 'Details', 'KubernetesMetadata', 'LogMessage', 'logRow']);

/** A row of a table as the workspace holds it, with every column of the table. */
export function azureRow(table: string, values: Row): Row {
  const row: Row = {};
  for (const column of SCHEMA[table] ?? []) row[column] = null;
  return { ...row, TenantId: '11111111-2222-3333-4444-555555555555', Type: table, ...values };
}

/** Rows as the query API answers them: columns once, then values, with objects written as JSON text. */
export function azureAnswer(rows: Row[]): Row {
  const names = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return {
    tables: [
      {
        name: 'PrimaryResult',
        columns: names.map((name) => ({ name, type: DYNAMIC.has(name) ? 'dynamic' : 'string' })),
        rows: rows.map((row) =>
          names.map((name) => {
            const value = row[name] ?? null;
            return value && typeof value === 'object' ? JSON.stringify(value) : value;
          }),
        ),
      },
    ],
  };
}

/** An error as the API writes it, with what the query engine said inside. */
export function azureError(
  status: number,
  code: string,
  message: string,
  inner?: Row,
  headers?: Record<string, string>,
) {
  return { status, payload: { error: { code, message, ...(inner ? { innererror: inner } : {}) } }, headers };
}

/** A Log Analytics query API on 127.0.0.1, for tests and local trials. */
export async function startFakeAzure(options: { workspace: string; tables: Record<string, Row[]>; token?: string }) {
  const state = {
    tables: options.tables,
    requests: [] as FakeRequest[],
    /** Answers for the next requests, in place of running their queries. */
    next: [] as FakeAnswer[],
    /** Beside the next answers' rows, as for a query a part of which failed. */
    partial: undefined as Row | undefined,
  };
  const fake = await startFakeHttp((request) => {
    const next = state.next.shift();
    if (next) return next;
    if (options.token && request.headers.authorization !== `Bearer ${options.token}`)
      return azureError(401, 'AuthenticationFailed', 'Authentication failed. The Authorization header is missing.');
    if (request.path !== `/v1/workspaces/${options.workspace}/query`)
      return azureError(404, 'WorkspaceNotFoundError', 'The workspace could not be found');
    try {
      const rows = runKql(displayText(request.body.query), state.tables);
      return { status: 200, payload: { ...azureAnswer(rows), ...(state.partial ? { error: state.partial } : {}) } };
    } catch (error) {
      if (!(error instanceof KqlError)) throw error;
      return azureError(400, 'BadArgumentError', 'The request had some invalid properties', {
        code: error.kind,
        message: 'A recognition error occurred in the query.',
        innererror: { code: 'SYN0002', message: error.message, line: 1, pos: 1 },
      });
    }
  });
  state.requests = fake.requests;
  return { url: fake.url, state, close: fake.close };
}
