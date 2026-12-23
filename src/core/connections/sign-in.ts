// Why a connection could not be read, when signing in again is the answer:
// what to ask for, or the command that starts a new session. Connectors report
// a refusal as text and, for a database's own driver, a code.

import { mongoUrl, type ConnectionConfig } from './connections';

export type SignIn =
  /** A password or an access token, kept in secret storage. */
  | { kind: 'password'; ask: 'Password' | 'Token' }
  /** Datadog's keys. */
  | { kind: 'keys'; ask: 'Keys' }
  /** A session of the service's own command line. */
  | { kind: 'command'; ask?: undefined; command: string; args: string[] };

/** The server refused the user name or password: Postgres, MySQL, or MongoDB. */
function refusedByServer(cause: unknown): boolean {
  if (!cause || typeof cause !== 'object') return false;
  const failure = cause as { code?: unknown; errno?: unknown; codeName?: unknown };
  return (
    failure.code === '28P01' ||
    failure.code === '28000' ||
    failure.code === 'ER_ACCESS_DENIED_ERROR' ||
    failure.errno === 1045 ||
    failure.codeName === 'AuthenticationFailed'
  );
}

/** Whether a connection opens with a user's password, or a token kept like one, rather than AWS credentials. */
function takesPassword(connection: ConnectionConfig): boolean {
  switch (connection.type) {
    case 'postgres':
    case 'mysql':
    case 'elasticsearch':
      return connection.auth === undefined;
    case 'loki':
    case 'splunk':
    case 'gitlab-ci':
      return true;
    case 'mongodb':
      return mongoUrl(connection.url)?.user !== undefined;
    default:
      return false;
  }
}

/** Whether a connection's secret is an access token, rather than the password of its user. */
export function signsInWithToken(connection: ConnectionConfig): boolean {
  return connection.type === 'gitlab-ci' || (connection.type === 'splunk' && !connection.user);
}

/** How to sign in again after a read failed with `error`, or undefined when that would not help. */
export function signInFor(connection: ConnectionConfig, error: string, cause?: unknown): SignIn | undefined {
  if (
    takesPassword(connection) &&
    (refusedByServer(cause) ||
      /password|authentication failed|access denied for user|refused the credentials|refused the request \(401|add an access token/i.test(
        error,
      ))
  )
    return { kind: 'password', ask: signsInWithToken(connection) ? 'Token' : 'Password' };
  if (connection.type === 'datadog' && /refused the|no API key|keys? (?:are|is) missing/i.test(error))
    return { kind: 'keys', ask: 'Keys' };
  const profile = 'profile' in connection ? connection.profile : 'auth' in connection ? connection.auth?.profile : '';
  if (/"aws sso login/.test(error) && profile)
    return { kind: 'command', command: 'aws', args: ['sso', 'login', '--profile', profile] };
  if (/"gcloud auth application-default login"/.test(error))
    return { kind: 'command', command: 'gcloud', args: ['auth', 'application-default', 'login'] };
  return undefined;
}
