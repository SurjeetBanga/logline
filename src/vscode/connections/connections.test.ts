import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Ingestion } from '../../capture/ingestion';
import { RemoteSource } from '../../capture/remote-source';
import { RuntimeState } from '../../capture/runtime-state';
import { SessionRegistry } from '../../capture/session-registry';
import { emptyDraft, type FormDraft } from '../../core/connections/connection-form';
import {
  normalizeConnections,
  secretKey,
  type PostgresConnection,
  type SplunkConnection,
} from '../../core/connections/connections';
import { LogStore } from '../../core/log-store';
import { azureAnswer, azureRow } from '../../test/fake-azure';
import { startFakeDatadog } from '../../test/fake-datadog';
import { runKql } from '../../test/fake-kql';
import { startFakeSplunk } from '../../test/fake-splunk';
import { FakeMemento, FakeSecrets, fakeVscode, Uri } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

const hasSqlite = isBuiltin('node:sqlite');
type Item = { label: string; [key: string]: unknown };

// The person at the keyboard: each picker and input box takes the next scripted answer.
const ui = {
  picks: [] as ((items: Item[]) => Item | undefined)[],
  inputs: [] as (string | undefined)[],
  file: undefined as string | undefined,
  modal: undefined as string | undefined,
  /** The buttons the last warning offered. */
  buttons: [] as unknown[],
  errorChoice: undefined as string | undefined,
  messages: [] as string[],
};
type Posted = { type: string; [key: string]: any };

/** The Connection form's tab: what the extension posts to it, and messages sent as the form would. */
/** The Connection form in the Logs panel: what the extension answers it, and messages sent as the form would. */
class FakePanel {
  posted: Posted[] = [];
  /** The form's tab closed: saved, cancelled, or replaced. */
  disposed = false;
  constructor(
    readonly open: { session: number; title: string; focus: boolean },
    private readonly deliver: (session: number, message: unknown, reply: (update: Posted) => void) => Promise<void>,
  ) {}
  /** Send a message the form would, without waiting for an answer. */
  post(message: object) {
    void this.deliver(this.open.session, message, (update) => {
      this.posted.push(update);
      if (update.type === 'close') this.disposed = true;
    });
  }
  /** Send a message and wait for the answer of `until`'s type; `saved` waits for the tab to close or the save to fail. */
  async send(message: object, until: string): Promise<Posted> {
    const start = this.posted.length;
    this.post(message);
    const deadline = Date.now() + 10000;
    for (;;) {
      const answers = this.posted.slice(start);
      const found =
        until === 'saved'
          ? this.disposed
            ? { type: 'saved' }
            : answers.find((item) => item.type === 'saveFailed')
          : answers.find((item) => item.type === until);
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`The form got no ${until}`);
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
  }
}
const panels: FakePanel[] = [];

/** What VS Code was asked to sign in with; each answers the same Microsoft session. */
const signIns: unknown[] = [];
const editor = fakeVscode({
  authentication: {
    getSession: async (...args: unknown[]) => {
      signIns.push(args);
      return { accessToken: 'tok-azure' } as never;
    },
  },
  window: {
    showOpenDialog: async () => (ui.file ? [Uri.file(ui.file)] : undefined),
    showWarningMessage: async (message: string, ...rest: unknown[]) => {
      ui.messages.push(`warning: ${message}`);
      ui.buttons = rest.slice(1);
      return typeof rest[0] === 'object' ? ui.modal : undefined;
    },
    showInformationMessage: async (message: string) => void ui.messages.push(`info: ${message}`),
    showErrorMessage: async (message: string) => {
      ui.messages.push(`error: ${message}`);
      return ui.errorChoice;
    },
  },
});
editor.prompts.pick = (items: Item[]) => ui.picks.shift()?.(items);
editor.prompts.input = () => ui.inputs.shift();
editor.workspace.folders = [tmpdir()];
/** `logline.connections` as saved for the workspace and for every workspace. */
const raw = {
  get workspace() {
    return editor.settings.values.get('logline.connections')?.workspace as unknown[] | undefined;
  },
  set workspace(value: unknown[] | undefined) {
    editor.settings.set('logline.connections', value, 'workspace');
  },
  get global() {
    return editor.settings.values.get('logline.connections')?.global as unknown[] | undefined;
  },
  set global(value: unknown[] | undefined) {
    editor.settings.set('logline.connections', value, 'global');
  },
};
/** Each change saved to the settings, with the ConfigurationTarget it went to. */
const updates = () =>
  editor.settings.updates.map(({ value, scope }) => ({ value, target: scope === 'workspace' ? 2 : 1 }));
/** The command lines run to sign in; each ends as the person left it. */
const commands: string[][] = [];
let commandOk = true;
/** The stores the open project uses. */
const found: { id: string; type: string; draft: FormDraft }[] = [];
const { ConnectionManager, parseMongoUrl, parsePostgresUrl, parseServerUrl } = withVscode(editor.vscode, () => {
  const signIn = require('./sign-in-task') as { runSignIn: (command: string, args: string[]) => Promise<boolean> };
  signIn.runSignIn = async (command, args) => (commands.push([command, ...args]), commandOk);
  const project = require('./project-stores') as { projectStores: () => Promise<unknown[]> };
  project.projectStores = async () => found;
  return require('./connections') as typeof import('./connections');
});

const pick = (label: string | RegExp) => (items: Item[]) =>
  items.find((item) => (typeof label === 'string' ? item.label === label : label.test(item.label)));

function setup() {
  const store = new LogStore(1000);
  const registry = new SessionRegistry();
  const state = new RuntimeState(() => undefined);
  const settings: Record<string, unknown> = { connectionTimeoutSeconds: 5 };
  const config = {
    get: <T>(key: string, fallback: T): T =>
      key === 'connections'
        ? (normalizeConnections([...(raw.workspace ?? []), ...(raw.global ?? [])]) as T)
        : Object.hasOwn(settings, key)
          ? (settings[key] as T)
          : fallback,
  };
  const remote = new RemoteSource(config, registry, new Ingestion(store, () => undefined), state);
  const storage = new FakeSecrets();
  const secrets = storage.stored;
  const shown: string[] = [];
  const memento = new Map<string, unknown>();
  const manager = new ConnectionManager(
    config,
    remote,
    storage,
    async (sourceId, runId, query) =>
      void shown.push(`${runId ? `${sourceId}#${runId}` : sourceId}${query !== undefined ? `?${query}` : ''}`),
    undefined,
    new FakeMemento(memento),
    // The Logs panel shows each form opened as a tab.
    async (open, focus) => {
      // Opening focuses the panel; showing the open form again in a new view does not add a form.
      if (focus)
        panels.push(
          new FakePanel({ ...open, focus }, (session, message, reply) => manager.formRequest(session, message, reply)),
        );
    },
  );
  return { store, registry, remote, manager, secrets, shown, memento, settings };
}

const draft = (fields: Partial<FormDraft> & Pick<FormDraft, 'type'>): FormDraft => ({
  ...emptyDraft(fields.type),
  ...fields,
});

/** Open the form to add a connection, and wait for it to be filled in. */
async function openForm(
  manager: { add(category?: 'logs' | 'ci' | 'database'): Promise<void> },
  category?: 'logs' | 'ci' | 'database',
): Promise<{ panel: FakePanel; init: Posted }> {
  await manager.add(category);
  const panel = panels.at(-1)!;
  return { panel, init: await panel.send({ type: 'ready' }, 'init') };
}

function reset() {
  ui.picks.length = ui.inputs.length = ui.messages.length = editor.settings.updates.length = 0;
  ui.file = ui.modal = ui.errorChoice = undefined;
  raw.workspace = raw.global = undefined;
  editor.workspace.trusted = true;
}

/** A workspace with an app.db whose rows were logged in the last few minutes. */
function workspaceDatabase(): string {
  const folder = mkdtempSync(join(tmpdir(), 'logline-workspace-'));
  editor.workspace.folders = [folder];
  const file = join(folder, 'app.db');
  const { DatabaseSync } = require('node:sqlite') as {
    DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void };
  };
  const db = new DatabaseSync(file);
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60000).toISOString();
  db.exec(`
    CREATE TABLE app_logs (id INTEGER PRIMARY KEY, created_at TEXT, severity TEXT, msg TEXT, user_id INTEGER);
    INSERT INTO app_logs (created_at, severity, msg, user_id) VALUES
      ('${at(50)}', 'ERROR', 'payment gateway timed out', 42),
      ('${at(3)}', 'INFO', 'retrying', 42),
      ('${at(2)}', 'ERROR', 'payment gateway timed out', 7),
      ('${at(1)}', 'ERROR', 'card declined', 42);
  `);
  db.close();
  return file;
}

test('Postgres connection URLs are read without keeping the password in settings', () => {
  assert.deepEqual(parsePostgresUrl(['postgres://dev', 's%40cret@db.local:6543/orders?sslmode=require'].join(':')), {
    connection: {
      id: 'draft',
      label: 'orders',
      type: 'postgres',
      host: 'db.local',
      port: 6543,
      database: 'orders',
      user: 'dev',
      ssl: true,
    },
    password: 's@cret',
  });
  assert.deepEqual(parsePostgresUrl('postgresql://dev@localhost/orders')?.connection.port, 5432);
  assert.equal(parsePostgresUrl('postgresql://dev@localhost/orders')?.password, undefined);
  for (const value of [
    '',
    'mysql://dev@localhost/orders',
    'postgres://localhost/orders',
    'postgres://dev@localhost/',
    'not a url',
  ])
    assert.equal(parsePostgresUrl(value), undefined, value);
});

test(
  'adding a SQLite connection tests it, previews its log table, and saves it relative to the workspace',
  { skip: !hasSqlite },
  async () => {
    reset();
    ui.file = workspaceDatabase();
    const { manager, shown } = setup();
    const { panel, init } = await openForm(manager);
    assert.equal(init.mode, 'add');
    assert.equal(init.secret, false);
    // Browse saves a file inside the workspace relative to it.
    assert.deepEqual(await panel.send({ type: 'browse' }, 'file'), { type: 'file', path: 'app.db', outside: false });
    const form = draft({ type: 'sqlite', path: 'app.db', label: 'App DB' });
    // Saving before a test is refused.
    assert.match(
      (await panel.send({ type: 'save', draft: form, mapping: null }, 'saved')).error,
      /Test the connection/,
    );
    const tested = await panel.send({ type: 'test', draft: form }, 'tested');
    assert.equal(tested.ok, true);
    assert.match(tested.detail, /^SQLite [\d.]+ · 1 table$/);
    assert.deepEqual(tested.tables, ['app_logs']);
    const columns = await panel.send({ type: 'table', table: 'app_logs' }, 'columns');
    assert.deepEqual(columns.suggested, { timestamp: 'created_at', level: 'severity', message: 'msg' });
    assert.equal(columns.rows.length, 4);
    assert.equal(columns.rows[0].user_id, '42', 'sample values reach the form as text');
    // A column the table does not have is dropped; a mapping without its time is refused.
    const refused = await panel.send(
      { type: 'save', draft: form, mapping: { table: 'app_logs', timestamp: 'nope' } },
      'saved',
    );
    assert.match(refused.error, /time column/);
    await panel.send(
      {
        type: 'save',
        draft: form,
        mapping: { table: 'app_logs', timestamp: 'created_at', level: 'severity', message: 'msg', service: 'nope' },
      },
      'saved',
    );
    assert.deepEqual(updates(), [
      {
        value: [
          {
            id: 'app-db',
            label: 'App DB',
            type: 'sqlite',
            path: 'app.db',
            logs: { table: 'app_logs', timestamp: 'created_at', level: 'severity', message: 'msg' },
          },
        ],
        target: 2,
      },
    ]);
    assert.deepEqual([shown, ui.messages], [[], []], 'the Connections tab shows it, so nothing else needs to');
    assert.equal(panel.posted.at(-1)?.saved, 'app-db', 'the tab opens the one just added');
    // A second connection with the same name gets its own id, and without a table it only runs SQL.
    const second = (await openForm(manager)).panel;
    await second.send({ type: 'test', draft: form }, 'tested');
    await second.send({ type: 'save', draft: form, mapping: null }, 'saved');
    assert.deepEqual(raw.workspace?.[1], { id: 'app-db-2', label: 'App DB', type: 'sqlite', path: 'app.db' });
    manager.dispose();
  },
);

test('a connection that cannot be reached is reported in the form, keeps what was typed, and is not saved', async () => {
  reset();
  const { manager, secrets } = setup();
  const { panel } = await openForm(manager);
  const form = draft({ type: 'postgres', host: '127.0.0.1', port: '1', user: 'dev', database: 'orders', label: 'o' });
  // Built at runtime: a password next to a URL looks like a leaked credential to secret scanners.
  form.password = ['p', 'w'].join('');
  const tested = await panel.send({ type: 'test', draft: form }, 'tested');
  assert.equal(tested.ok, false);
  assert.match(tested.error, /ECONNREFUSED/);
  assert.equal(panel.disposed, false, 'the form stays open to fix and test again');
  assert.match((await panel.send({ type: 'save', draft: form, mapping: null }, 'saved')).error, /Test the connection/);
  // An incomplete draft is answered with what is missing, without connecting.
  const incomplete = await panel.send({ type: 'test', draft: { ...form, user: '' } }, 'tested');
  assert.deepEqual(incomplete, { type: 'tested', ok: false, error: 'Enter the user to sign in as' });
  assert.equal(updates().length, 0);
  assert.equal(secrets.size, 0);
  panel.post({ type: 'cancel' });
  assert.equal(panel.disposed, true);
  manager.dispose();
});

test(
  'a saved connection is searched over a range into a run, previewed, and closed when its settings change',
  { skip: !hasSqlite },
  async () => {
    reset();
    workspaceDatabase();
    raw.workspace = [
      {
        id: 'app',
        label: 'app',
        type: 'sqlite',
        path: 'app.db',
        logs: { table: 'app_logs', timestamp: 'created_at', level: 'severity', message: 'msg' },
      },
    ];
    const { manager, store, remote } = setup();
    assert.deepEqual(manager.views(), [
      {
        id: 'app',
        sourceId: 'conn:app',
        label: 'SQLite · app',
        type: 'sqlite',
        mapped: true,
        sql: true,
        watching: [],
        agents: false,
        tailing: false,
      },
    ]);
    const preview = await manager.preview('app', 'level:error /declined/', '15m');
    assert.deepEqual(preview.local, ['/declined/']);
    assert.match(preview.statement!, /^SELECT \* FROM "app_logs" WHERE julianday/);
    await manager.fetch('app', 'level:error user_id:42', '15m');
    // The error from 50 minutes ago is outside the range.
    assert.deepEqual(
      store.all().map((event) => event.message),
      ['card declined'],
    );
    const view = manager.views()[0];
    assert.equal(view.last?.kept, 1);
    assert.equal(view.last?.running, false);
    // A search the mapping no longer fits reports why.
    raw.workspace = [{ ...(raw.workspace[0] as object), logs: { table: 'missing', timestamp: 'ts' } }];
    manager.refresh();
    await manager.fetch('app', '', '1h');
    assert.match(ui.messages.at(-1)!, /^error: SQLite · app: Table missing was not found\./);
    // Removing the connection stops its runs and forgets its last result.
    raw.workspace = [];
    manager.refresh();
    assert.equal(remote.last('app'), undefined);
    assert.deepEqual(manager.views(), []);
    manager.dispose();
  },
);

test('connections stay closed in untrusted workspaces', async () => {
  reset();
  editor.workspace.trusted = false;
  raw.workspace = [{ id: 'app', type: 'sqlite', path: 'app.db', logs: { table: 't', timestamp: 'ts' } }];
  const { manager, registry } = setup();
  await manager.fetch('app', '', '1h');
  await manager.add();
  await manager.runSql('app');
  assert.equal(registry.records.size, 0);
  assert.deepEqual((await manager.preview('app', '', '1h')).local, []);
  assert.ok(ui.messages.every((message) => message.startsWith('warning: Trust this workspace')));
  assert.equal(ui.messages.length, 3);
});

test('removing a connection takes it out of settings, and forgets its password when asked', async () => {
  reset();
  const orders: PostgresConnection = {
    id: 'orders',
    label: 'orders',
    type: 'postgres',
    host: 'localhost',
    port: 5432,
    database: 'orders',
    user: 'dev',
  };
  raw.workspace = [orders, { id: 'other', type: 'sqlite', path: 'x.db' }, 'kept as it was'];
  raw.global = [orders];
  const { manager, secrets } = setup();
  secrets.set(secretKey(orders), 'pw');
  ui.modal = undefined;
  await manager.remove('orders');
  assert.equal(updates().length, 0, 'cancelled');
  ui.modal = 'Remove';
  await manager.remove('orders');
  assert.deepEqual(raw.workspace, [{ id: 'other', type: 'sqlite', path: 'x.db' }, 'kept as it was']);
  assert.deepEqual(raw.global, []);
  assert.equal(secrets.size, 1, 'other workspaces that open the same database keep the password');
  raw.workspace = [orders];
  ui.modal = 'Remove and Forget Password';
  await manager.remove('orders');
  assert.deepEqual(raw.workspace, []);
  assert.equal(secrets.size, 0);
  // A connection that keeps no secret has nothing to forget.
  raw.workspace = [{ id: 'aws', type: 'cloudwatch', region: 'us-east-1', logGroups: ['/ecs/api'] }];
  ui.modal = undefined;
  await manager.remove('aws');
  assert.deepEqual(ui.buttons, ['Remove']);
});

const appConnection = {
  id: 'app',
  label: 'app',
  type: 'sqlite',
  path: 'app.db',
  logs: { table: 'app_logs', timestamp: 'created_at', level: 'severity', message: 'msg' },
};

test(
  'typed SQL, palette searches, tails and tests run against the chosen connection',
  { skip: !hasSqlite },
  async () => {
    reset();
    workspaceDatabase();
    raw.workspace = [appConnection, { id: 'raw', label: 'raw', type: 'sqlite', path: 'app.db' }];
    const { manager, store, remote, shown } = setup();
    // Only mapped connections can be searched, so the palette goes straight to the range.
    ui.picks.push(pick('15m'));
    ui.inputs.push('level:error');
    await manager.query();
    // The panel switches to the run the search made, not every run of the source, with its search.
    assert.equal(shown.length, 1);
    assert.match(shown[0], /^conn:app#[0-9a-f]{16}\?level:error$/);
    assert.deepEqual(
      store.all().map((event) => event.message),
      ['payment gateway timed out', 'card declined'],
    );
    ui.inputs.push('SELECT msg AS message FROM app_logs WHERE user_id = 7');
    await manager.runSql('raw');
    assert.equal(store.all().at(-1)?.message, 'payment gateway timed out');
    assert.equal(remote.last('raw')?.kind, 'sql');
    assert.match(shown.at(-1)!, /^conn:raw#[0-9a-f]{16}\?$/, 'the SQL chose the rows, so the search is cleared');
    ui.inputs.push('DELETE FROM app_logs');
    await manager.runSql('raw');
    assert.match(ui.messages.at(-1)!, /^error: SQLite · raw: Only SELECT queries can run here\./);
    ui.inputs.push(undefined);
    await manager.runSql('raw');
    await manager.tail('app', 'level:error');
    assert.equal(remote.tailing('app'), true);
    assert.match(shown.at(-1)!, /^conn:app#/);
    await manager.tail('app', 'level:error', true);
    assert.equal(remote.active, 1, 'one tail per connection');
    await manager.tail('app', '');
    assert.equal(remote.tailing('app'), false);
    await manager.test('app');
    assert.match(ui.messages.at(-1)!, /^info: SQLite · app: connected · SQLite \d+\.\d+\.\d+ · 1 table$/);
    await manager.fetch('missing', '', '1h');
    assert.match(ui.messages.at(-1)!, /no longer in logline\.connections/);
    manager.dispose();
  },
);

test('with no connections, commands offer to add one', async () => {
  reset();
  const { manager } = setup();
  await manager.test();
  assert.deepEqual(ui.messages, ['info: No connections yet.']);
  await manager.query();
  assert.equal(ui.messages.at(-1), 'info: No connection has logs to search.');
});

test('a refused Postgres login offers to save a password, which the next query uses', async () => {
  reset();
  const orders = {
    id: 'orders',
    label: 'orders',
    type: 'postgres',
    host: 'db',
    port: 5432,
    database: 'orders',
    user: 'dev',
  };
  raw.workspace = [orders];
  const { manager, secrets } = setup();
  const refused = Object.assign(new Error('password authentication failed for user "dev"'), { code: '28P01' });
  // Stand in for the database, which refuses the login.
  (manager as unknown as { connector: () => Promise<unknown> }).connector = async () => ({
    fetchLogs: async () => {
      throw refused;
    },
    runSql: async () => {
      throw refused;
    },
    test: async () => {
      throw refused;
    },
  });
  ui.errorChoice = 'Enter Password…';
  ui.inputs.push('s3cret');
  await manager.fetch('orders', '', '1h');
  assert.equal(
    ui.messages.at(-1),
    'error: Postgres · orders: the server needs a password for dev (password authentication failed for user "dev").',
  );
  assert.equal(secrets.get(secretKey(normalizeConnections([orders])[0] as PostgresConnection)), 's3cret');
  // Cancelling the password prompt keeps what was stored.
  ui.inputs.push(undefined);
  await manager.test('orders');
  assert.equal(secrets.size, 1);
  ui.errorChoice = undefined;
  await manager.runSql('orders').catch(() => undefined);
});

test('a Datadog connection is added with its keys, searched, and opened from a link with its trace', async () => {
  reset();
  const apiKey = ['dd', 'api'].join('-');
  const appKey = ['dd', 'app'].join('-');
  const now = Date.now();
  const log = (i: number, status: string, message: string, trace: string) => ({
    id: `log-${i}`,
    timestamp: new Date(now - (60 - i) * 60000).toISOString(),
    status,
    message,
    service: 'checkout',
    attributes: { dd: { trace_id: trace } },
  });
  const fake = await startFakeDatadog({
    apiKey,
    appKey,
    logs: [
      log(1, 'info', 'cart opened', 'trace-a'),
      log(2, 'error', 'payment gateway timed out', 'trace-a'),
      log(3, 'info', 'retrying payment', 'trace-a'),
      log(4, 'error', 'card declined', 'trace-bbbb'),
    ],
  });
  try {
    const { manager, store, secrets, shown, registry, remote } = setup();
    const { panel, init } = await openForm(manager);
    assert.ok(init.sites.includes('datadoghq.eu'));
    const form = draft({ type: 'datadog', site: fake.url, apiKey, appKey, label: 'prod' });
    // Keys are required to add one.
    const missing = await panel.send({ type: 'test', draft: { ...form, appKey: '' } }, 'tested');
    assert.deepEqual(missing, { type: 'tested', ok: false, error: 'Enter an application key' });
    assert.equal((await panel.send({ type: 'test', draft: form }, 'tested')).ok, true);
    await panel.send({ type: 'save', draft: form, mapping: null }, 'saved');
    assert.deepEqual(raw.workspace, [{ id: 'prod', label: 'prod', type: 'datadog', site: fake.url }]);
    assert.deepEqual(JSON.parse(secrets.get(`logline.connection.datadog:${fake.url}`)!), { apiKey, appKey });
    assert.deepEqual(shown, []);
    assert.deepEqual(manager.views()[0], {
      id: 'prod',
      sourceId: 'conn:prod',
      label: 'Datadog · prod',
      type: 'datadog',
      mapped: true,
      sql: false,
      watching: [],
      agents: false,
      tailing: false,
    });
    assert.deepEqual(await manager.preview('prod', 'level:error /x/', '1h'), {
      statement: 'status:(error)',
      local: ['/x/'],
    });
    await manager.fetch('prod', 'level:error', '24h');
    assert.deepEqual(
      store.all().map((event) => event.message),
      ['payment gateway timed out', 'card declined'],
    );
    // Run SQL is for databases only.
    await manager.runSql('prod');
    assert.equal(ui.messages.length, 0, 'no SQL prompt for Datadog');
    // A tail of every log is asked about first.
    ui.modal = undefined;
    await manager.tail('prod', '  ');
    assert.equal(ui.messages.at(-1), 'warning: Tail every log in Datadog · prod?');
    assert.equal(remote.tailing('prod'), false, 'declined');
    await manager.tail('prod', '| count by service', true);
    assert.equal(ui.messages.length, 2, 'asked again: a summary narrows nothing');
    assert.equal(remote.tailing('prod'), false);
    ui.modal = 'Tail Every Log';
    await manager.tail('prod', '', true, '*');
    assert.equal(remote.tailing('prod'), true);
    ui.messages.length = 1;
    await manager.tail('prod', 'service:checkout', true);
    assert.equal(ui.messages.length, 1, 'a tail of a filter is not asked about');
    assert.deepEqual(remote.tailOf('prod'), { query: 'service:checkout', native: false });
    // Declining a tail of every log keeps the tail that runs.
    ui.modal = undefined;
    await manager.tail('prod', '', true);
    assert.deepEqual(remote.tailOf('prod'), { query: 'service:checkout', native: false });
    await manager.tail('prod', '', false);
    // A Log Explorer link: its search and range, then the trace of the log it points at.
    const link = `https://app.datadoghq.com/logs?query=${encodeURIComponent('status:error')}&event=log-2&from_ts=${now - 7200000}&to_ts=${now}`;
    await manager.openLink('prod', link);
    const runs = [...registry.records.values()].map((record) => record.command);
    assert.deepEqual(runs.slice(-2), ['Link: status:error', 'Trace trace-a']);
    const traceRun = [...registry.records.values()].at(-1)!;
    assert.deepEqual(
      store
        .all()
        .filter((event) => event.sessionId === traceRun.id)
        .map((event) => event.message),
      ['cart opened', 'payment gateway timed out', 'retrying payment'],
    );
    assert.equal(shown.at(-1), `conn:prod#${traceRun.id}?`, 'the link chose the logs, so the search is cleared');
    // A trace id on its own fetches the trace.
    await manager.openLink('prod', 'trace-bbbb');
    assert.equal([...registry.records.values()].at(-1)!.command, 'Trace trace-bbbb');
    // Keys Datadog refuses can be entered again, and the next search uses them.
    secrets.set(`logline.connection.datadog:${fake.url}`, JSON.stringify({ apiKey: 'old', appKey: 'old' }));
    raw.workspace = [{ id: 'prod', label: 'prod', type: 'datadog', site: fake.url, indexes: ['main'] }];
    manager.refresh();
    ui.errorChoice = 'Enter Keys…';
    ui.picks.push(pick('Access token'));
    ui.inputs.push('a-token');
    await manager.fetch('prod', '', '1h');
    assert.match(ui.messages.at(-1)!, /^error: Datadog · prod: Datadog refused the API or application key \(403/);
    assert.deepEqual(JSON.parse(secrets.get(`logline.connection.datadog:${fake.url}`)!), { token: 'a-token' });
    manager.dispose();
  } finally {
    await fake.close();
  }
});

test('a Datadog site that cannot be reached is reported in the form and not saved', async () => {
  reset();
  const { manager } = setup();
  const { panel } = await openForm(manager);
  const form = draft({ type: 'datadog', site: 'http://127.0.0.1:1', keyKind: 'token', token: 'a-token', label: 'x' });
  const tested = await panel.send({ type: 'test', draft: form }, 'tested');
  assert.equal(tested.ok, false);
  assert.match(tested.error, /Could not reach Datadog/);
  assert.equal(updates().length, 0);
  manager.dispose();
});

test('metric queries, name suggestions, watches, and windowed fetches go through the connection', async () => {
  reset();
  const now = Date.now();
  const fake = await startFakeDatadog({
    token: 'tok-metrics',
    series: [{ metric: 'latency', scope: 'env:prod', points: [[now - 60000, 120]] }],
    logs: [{ id: 'l1', timestamp: new Date(now - 90000).toISOString(), status: 'error', message: 'slow' }],
  });
  try {
    raw.workspace = [{ id: 'prod', label: 'prod', type: 'datadog', site: fake.url }];
    const { manager, secrets, registry, store, settings } = setup();
    secrets.set(`logline.connection.datadog:${fake.url}`, JSON.stringify({ token: 'tok-metrics' }));
    const answer = await manager.metricQuery('prod', 'avg:latency{*} by {env}', '1h');
    assert.deepEqual(answer.result?.series, [{ name: 'latency', scope: 'env:prod', points: [[now - 60000, 120]] }]);
    assert.ok(answer.result!.toMs - answer.result!.fromMs === 3600000);
    assert.deepEqual(await manager.metricNames('prod', 'lat'), ['latency']);
    assert.deepEqual(await manager.metricQuery('missing', 'x', '1h'), {
      error: 'That connection is no longer in logline.connections.',
    });
    // A window selected on the chart fetches the logs from exactly that time, named in the panel's time zone.
    await manager.fetch('prod', '', '1h', { fromMs: now - 120000, toMs: now - 60000 });
    const local = (ms: number) => new Date(ms).toTimeString().slice(0, 8);
    const run = [...registry.records.values()].at(-1)!;
    assert.equal(run.command, `All rows · ${local(now - 120000)}–${local(now - 60000)}`);
    settings.timezone = 'utc';
    await manager.fetch('prod', '', '1h', { fromMs: now - 120000, toMs: now - 60000 });
    assert.match(
      [...registry.records.values()].at(-1)!.command ?? '',
      /^All rows · \d\d:\d\d:\d\d–\d\d:\d\d:\d\d UTC$/,
    );
    delete settings.timezone;
    assert.deepEqual(
      store.all().map((event) => event.message),
      ['slow', 'slow'],
      'each window fetch is its own run',
    );
    // Without a place to put watched metrics, Watch does nothing.
    await manager.watchMetric('prod', 'avg:latency{*}', true);
    assert.deepEqual(manager.views()[0].watching, []);
    manager.dispose();
  } finally {
    await fake.close();
  }
});

test('agents query only connections the person allowed, and their fetches are runs of their own', async () => {
  reset();
  const now = Date.now();
  const fake = await startFakeDatadog({
    token: 'tok-agents',
    logs: [
      {
        id: 'a',
        timestamp: new Date(now - 60000).toISOString(),
        status: 'error',
        message: 'declined',
        attributes: { dd: { trace_id: 'trace-xyz-1' } },
      },
      {
        id: 'b',
        timestamp: new Date(now - 50000).toISOString(),
        status: 'info',
        message: 'retry',
        attributes: { dd: { trace_id: 'trace-xyz-1' } },
      },
    ],
  });
  try {
    raw.workspace = [
      { id: 'prod', label: 'prod', type: 'datadog', site: fake.url },
      { id: 'raw', label: 'raw', type: 'sqlite', path: 'x.db' },
    ];
    const { manager, secrets, memento, registry } = setup();
    secrets.set(`logline.connection.datadog:${fake.url}`, JSON.stringify({ token: 'tok-agents' }));
    assert.deepEqual(manager.agentConnections(), [
      { id: 'prod', label: 'Datadog · prod', type: 'datadog', agents: false },
    ]);
    const refused = await manager.agentFetch({ connectionId: 'prod', query: '', range: '1h', limit: 10 });
    assert.equal(refused.error, 'Agents may not query this connection.');
    // Allowing asks first; cancelling allows nothing.
    ui.modal = undefined;
    await manager.allowAgents('prod');
    assert.equal(manager.agentConnections()[0].agents, false);
    ui.modal = 'Allow';
    await manager.allowAgents('prod');
    assert.equal(manager.views()[0].agents, true);
    // Kept by what the connection opens, not its id: another workspace's name for it is allowed too.
    assert.deepEqual(memento.get('logline.agentConnections.v1'), [`logline.connection.datadog:${fake.url}`]);
    const fetched = await manager.agentFetch({ connectionId: 'prod', query: 'level:error', range: '1h', limit: 10 });
    assert.deepEqual(
      [fetched.fetched, fetched.kept, fetched.label, fetched.sourceId],
      [1, 1, 'Datadog · prod', 'conn:prod'],
    );
    assert.equal(registry.records.get(fetched.sessionId!)?.command, 'Agent: level:error · last 1h');
    const trace = await manager.agentFetch({
      connectionId: 'prod',
      query: '',
      traceId: 'trace-xyz-1',
      range: '1h',
      limit: 10,
    });
    assert.equal(trace.kept, 2);
    assert.equal(trace.statement, 'trace_id:trace-xyz-1');
    assert.equal(registry.records.get(trace.sessionId!)?.command, 'Agent: trace trace-xyz-1 · last 1h');
    await manager.revokeAgents();
    assert.equal(manager.agentConnections()[0].agents, false);
    assert.deepEqual(memento.get('logline.agentConnections.v1'), []);
    manager.dispose();
  } finally {
    await fake.close();
  }
});

test('agents query an Azure Monitor workspace once allowed, for its own tables, and learn that a result is partial', async (t) => {
  reset();
  const workspace = '0a1b2c3d-0000-4000-8000-00000000abcd';
  const TimeGenerated = new Date(Date.now() - 60000).toISOString();
  const traces = [
    azureRow('AppTraces', { TimeGenerated, Message: 'declined', SeverityLevel: 3, OperationId: 'trace-xyz-1' }),
    azureRow('AppTraces', { TimeGenerated, Message: 'placed', SeverityLevel: 1, OperationId: 'trace-xyz-2' }),
  ];
  signIns.length = 0;
  const sent: { url: string; authorization?: string }[] = [];
  let error: Record<string, unknown> | undefined;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    sent.push({ url, authorization: (init.headers as Record<string, string>).authorization });
    const { query } = JSON.parse(init.body as string) as { query: string };
    return new Response(JSON.stringify({ ...azureAnswer(runKql(query, { AppTraces: traces })), error }));
  });
  raw.workspace = [{ id: 'prod', label: 'prod', type: 'azure', workspace }];
  const { manager, memento } = setup();
  const fetch = (input: { query?: string; traceId?: string }) =>
    manager.agentFetch({ connectionId: 'prod', query: '', range: '1h', limit: 10, ...input });
  assert.equal((await fetch({})).error, 'Agents may not query this connection.');
  assert.equal(sent.length, 0);
  ui.modal = 'Allow';
  await manager.allowAgents('prod');
  assert.deepEqual(memento.get('logline.agentConnections.v1'), [
    `azure://${workspace}/AppExceptions,AppRequests,AppTraces,ContainerLogV2`,
  ]);
  assert.equal((await fetch({ query: 'level:error' })).kept, 1);
  assert.deepEqual(sent[0], {
    url: `https://api.loganalytics.azure.com/v1/workspaces/${workspace}/query`,
    authorization: 'Bearer tok-azure',
  });
  assert.equal(signIns.length, 1);
  error = { code: 'PartialError', message: 'a shard did not answer' };
  const trace = await fetch({ traceId: 'trace-xyz-1' });
  assert.deepEqual([trace.fetched, trace.kept, trace.error], [1, 1, undefined]);
  assert.match(trace.partial!, /only a part of what matched: a shard did not answer/);
  // Other tables of the workspace are another permission.
  raw.workspace = [{ id: 'prod', label: 'prod', type: 'azure', workspace, tables: ['SigninLogs'] }];
  assert.equal(manager.agentConnections()[0].agents, false);
  manager.dispose();
});

test('agents query Splunk once allowed, for its own indexes, and a refused token is asked for again', async () => {
  reset();
  const token = ['a', 'token'].join('-');
  const fake = await startFakeSplunk({
    events: [{ timeMs: Date.now() - 60000, raw: 'level=error msg=declined trace_id=trace-xyz-1', index: 'web' }],
    password: token,
  });
  const splunk = { id: 'prod', label: 'prod', type: 'splunk', url: fake.url, indexes: ['web'] };
  raw.workspace = [splunk];
  const { manager, secrets, memento } = setup();
  const key = secretKey(normalizeConnections([splunk])[0] as SplunkConnection);
  try {
    ui.modal = 'Allow';
    await manager.allowAgents('prod');
    assert.deepEqual(memento.get('logline.agentConnections.v1'), [`${key}/web`]);
    secrets.set(key, 'expired');
    const fetch = (input: { query?: string; traceId?: string }) =>
      manager.agentFetch({ connectionId: 'prod', query: '', range: '1h', limit: 10, ...input });
    assert.match((await fetch({})).error!, /refused the credentials/);
    await manager.read('prod');
    ui.inputs.push(token);
    await manager.signIn('prod');
    assert.equal(secrets.get(key), token);
    assert.equal((await fetch({ query: 'level:error' })).kept, 1);
    assert.equal((await fetch({ traceId: 'trace-xyz-1' })).kept, 1);
    // Other indexes are another permission.
    raw.workspace = [{ ...splunk, indexes: ['payments'] }];
    assert.equal(manager.agentConnections()[0].agents, false);
  } finally {
    manager.dispose();
    await fake.close();
  }
});

test('MySQL and MongoDB URLs are read the same way, and a MongoDB password never stays in the saved URL', () => {
  assert.deepEqual(parseServerUrl(['mysql://reader', 'pw@db.local/billing?ssl-mode=REQUIRED'].join(':'), 'mysql'), {
    connection: {
      id: 'draft',
      label: 'billing',
      type: 'mysql',
      host: 'db.local',
      port: 3306,
      database: 'billing',
      user: 'reader',
      ssl: true,
    },
    password: 'pw',
  });
  assert.equal(parseServerUrl('postgres://dev@db/orders', 'mysql'), undefined);
  const mongo = parseMongoUrl(['mongodb+srv://reader', 'p%40ss@cluster0.example.net/app?retryWrites=true'].join(':'));
  assert.deepEqual(mongo, {
    connection: {
      id: 'draft',
      label: 'app',
      type: 'mongodb',
      url: 'mongodb+srv://reader@cluster0.example.net/app?retryWrites=true',
      database: 'app',
    },
    password: 'p@ss',
  });
  assert.equal(parseMongoUrl('mongodb://reader@a:27017,b:27017/logs')?.connection.database, 'logs');
  assert.equal(parseMongoUrl('mongodb://reader@db'), undefined, 'a database is needed');
  assert.equal(parseMongoUrl('https://db/app'), undefined);
});

test('adding Aurora MySQL with an IAM token stores no password, and searches run as MySQL', async () => {
  reset();
  const { manager, secrets, store } = setup();
  const queries: string[] = [];
  const passwords: unknown[] = [];
  const at = new Date(Date.now() - 60000).toISOString().replace('T', ' ').slice(0, 19);
  // Stand in for the server: a MySQL that has one log table.
  (manager as unknown as { driver: (connection: unknown, password?: string) => Promise<unknown> }).driver = async (
    _connection,
    password,
  ) => {
    passwords.push(password);
    return {
      dialect: 'mysql',
      query: async (sql: string) => {
        queries.push(sql);
        if (sql.includes('VERSION()')) return [{ v: '8.0.36' }];
        if (sql.includes('information_schema.tables')) return [{ t: 'app_logs' }];
        if (sql.includes('information_schema.columns'))
          return [
            { name: 'created_at', type: 'datetime' },
            { name: 'severity', type: 'varchar' },
            { name: 'msg', type: 'text' },
          ];
        if (sql.startsWith('SELECT * FROM `app_logs`'))
          return [{ created_at: at, severity: 'ERROR', msg: 'payment gateway timed out' }];
        return [];
      },
      close: async () => undefined,
    };
  };
  const { panel } = await openForm(manager);
  const form = draft({
    type: 'mysql',
    host: 'billing.cluster-c9.us-east-1.rds.amazonaws.com',
    port: '3306',
    user: 'app',
    database: 'billing',
    auth: 'iam',
    label: 'Billing',
  });
  const tested = await panel.send({ type: 'test', draft: form }, 'tested');
  assert.deepEqual(tested, { type: 'tested', ok: true, detail: 'MySQL 8.0.36 · 1 table', tables: ['app_logs'] });
  const columns = await panel.send({ type: 'table', table: 'app_logs' }, 'columns');
  assert.deepEqual(columns.rows, [{ created_at: at, severity: 'ERROR', msg: 'payment gateway timed out' }]);
  await panel.send({ type: 'save', draft: form, mapping: { table: 'app_logs', ...columns.suggested } }, 'saved');
  assert.deepEqual(raw.workspace, [
    {
      id: 'billing',
      label: 'Billing',
      type: 'mysql',
      host: 'billing.cluster-c9.us-east-1.rds.amazonaws.com',
      port: 3306,
      database: 'billing',
      user: 'app',
      ssl: true,
      auth: { kind: 'iam' },
      logs: { table: 'app_logs', timestamp: 'created_at', level: 'severity', message: 'msg' },
    },
  ]);
  assert.equal(secrets.size, 0, 'an IAM connection keeps no secret');
  assert.deepEqual(passwords, [undefined], 'the IAM connection was opened once, by the test');

  await manager.fetch('billing', 'level:error', '1h');
  const search = queries.find((sql) => sql.startsWith('SELECT * FROM `app_logs` WHERE'))!;
  assert.match(
    search,
    /WHERE `created_at` BETWEEN \? AND \? AND LOWER\(CAST\(`severity` AS CHAR\)\) LIKE \? ESCAPE '!'/,
  );
  assert.ok(
    store.all().some((event) => event.message === 'payment gateway timed out'),
    'the fetched row is a log event',
  );
  // A host outside AWS signs in with a password, which is kept in secret storage.
  const local = (await openForm(manager)).panel;
  const localForm = draft({
    type: 'mysql',
    host: 'db.local',
    port: '3306',
    user: 'reader',
    database: 'billing',
    password: 'pw',
    label: 'Local billing',
  });
  await local.send({ type: 'test', draft: localForm }, 'tested');
  await local.send({ type: 'save', draft: localForm, mapping: null }, 'saved');
  assert.equal(secrets.get('logline.connection.mysql://reader@db.local:3306/billing'), 'pw');
  manager.dispose();
});

test('adding MongoDB moves the password out of the URL and can use _id as the time', async () => {
  reset();
  const { manager, secrets } = setup();
  let password: string | undefined;
  (manager as unknown as { probe: (connection: unknown, secret: { password?: string }) => Promise<unknown> }).probe =
    async (_connection, given) => {
      password = given.password;
      return {
        test: async () => 'MongoDB 7.0.4 · 1 collection',
        tables: async () => ['events'],
        columns: async () => [
          { name: '_id', type: 'objectId' },
          { name: 'level', type: 'string' },
          { name: 'msg', type: 'string' },
        ],
        dispose: async () => undefined,
      };
    };
  const { panel } = await openForm(manager);
  // The form moves a password out of a pasted URL; here it arrives as typed.
  const form = draft({
    type: 'mongodb',
    url: 'mongodb+srv://reader@cluster0.example.net/app',
    password: ['p', 'ss'].join('@'),
    label: 'Events',
  });
  assert.equal((await panel.send({ type: 'test', draft: form }, 'tested')).ok, true);
  const columns = await panel.send({ type: 'table', table: 'events' }, 'columns');
  assert.deepEqual(columns.suggested, { timestamp: '_id', level: 'level', message: 'msg' });
  assert.deepEqual(columns.rows, [], 'a probe without sample rows previews none');
  await panel.send({ type: 'save', draft: form, mapping: { table: 'events', ...columns.suggested } }, 'saved');
  assert.equal(password, 'p@ss');
  assert.deepEqual(raw.workspace, [
    {
      id: 'events',
      label: 'Events',
      type: 'mongodb',
      url: 'mongodb+srv://reader@cluster0.example.net/app',
      database: 'app',
      logs: { table: 'events', timestamp: '_id', level: 'level', message: 'msg' },
    },
  ]);
  assert.equal(secrets.get('logline.connection.mongodb://reader@cluster0.example.net/app'), 'p@ss');
  // A URL without the database is refused by the form, so nothing is added.
  const second = (await openForm(manager)).panel;
  const refused = await second.send(
    { type: 'test', draft: draft({ type: 'mongodb', url: 'mongodb://reader@db' }) },
    'tested',
  );
  assert.deepEqual(refused, {
    type: 'tested',
    ok: false,
    error: 'Enter the database, here or at the end of the URL, such as …/app',
  });
  assert.equal(raw.workspace?.length, 1);
  manager.dispose();
});

test('editing a connection replaces it where it is kept, and keeps its id and saved password', async () => {
  reset();
  const saved = {
    id: 'orders',
    label: 'orders',
    type: 'postgres',
    host: 'db.local',
    port: 5432,
    database: 'orders',
    user: 'dev',
    logs: { table: 'events', timestamp: 'at', timestampFormat: 'epoch_ms' },
  };
  raw.global = [saved, { id: 'other', label: 'other', type: 'sqlite', path: 'x.db' }];
  const { manager, secrets } = setup();
  const password = ['old', 'secret'].join('-');
  secrets.set('logline.connection.postgres://dev@db.local:5432/orders', password);
  const opened: (string | undefined)[] = [];
  (manager as unknown as { probe: (connection: unknown, secret: { password?: string }) => Promise<unknown> }).probe =
    async (_connection, secret) => {
      opened.push(secret.password);
      return {
        test: async () => 'Postgres 16.2 · 1 table',
        tables: async () => ['events'],
        columns: async () => [
          { name: 'at', type: 'bigint' },
          { name: 'lvl', type: 'text' },
        ],
        sample: async () => [{ at: 1, lvl: 'warn' }],
        dispose: async () => undefined,
      };
    };
  await manager.edit('orders');
  const panel = panels.at(-1)!;
  const init = await panel.send({ type: 'ready' }, 'init');
  assert.equal(init.mode, 'edit');
  assert.equal(init.secret, true);
  assert.deepEqual(init.mapping, saved.logs);
  assert.equal(init.draft.password, '', 'the saved password never reaches the form');
  assert.equal(init.draft.host, 'db.local');
  const form = { ...init.draft, label: 'Orders (prod)' };
  // Another type is refused: an edited connection keeps its type.
  const refused = await panel.send({ type: 'test', draft: { ...form, type: 'mysql' } }, 'tested');
  assert.equal(refused.ok, false, 'the form always gets an answer, so it never waits on Testing…');
  assert.match((await panel.send({ type: 'save', draft: { ...form, type: 'mysql' } }, 'saved')).error, /another type/);
  assert.deepEqual(opened, [], 'nothing was opened for the refused draft');
  await panel.send({ type: 'test', draft: form }, 'tested');
  assert.deepEqual(opened, [password], 'an empty password field tests with the saved one');
  await panel.send({ type: 'table', table: 'events' }, 'columns');
  // A change after the test needs a new test; a new name does not.
  const changed = await panel.send(
    { type: 'save', draft: { ...form, database: 'orders2' }, mapping: { table: 'events', timestamp: 'at' } },
    'saved',
  );
  assert.match(changed.error, /changed since the last test/);
  await panel.send({ type: 'save', draft: form, mapping: { table: 'events', timestamp: 'at', level: 'lvl' } }, 'saved');
  assert.deepEqual(updates(), [
    {
      value: [
        {
          id: 'orders',
          label: 'Orders (prod)',
          type: 'postgres',
          host: 'db.local',
          port: 5432,
          database: 'orders',
          user: 'dev',
          // A time format set by hand stays while the time column does.
          logs: { table: 'events', timestamp: 'at', level: 'lvl', timestampFormat: 'epoch_ms' },
        },
        { id: 'other', label: 'other', type: 'sqlite', path: 'x.db' },
      ],
      target: 1,
    },
  ]);
  assert.equal(secrets.get('logline.connection.postgres://dev@db.local:5432/orders'), password);
  manager.dispose();
});

test('an edit uses the saved password only for its own server, and can forget it', async () => {
  reset();
  raw.global = [
    { id: 'orders', label: 'orders', type: 'postgres', host: 'db.local', port: 5432, database: 'orders', user: 'dev' },
  ];
  const { manager, secrets } = setup();
  const key = 'logline.connection.postgres://dev@db.local:5432/orders';
  secrets.set(key, ['old', 'secret'].join('-'));
  const opened: (string | undefined)[] = [];
  (manager as unknown as { probe: (connection: unknown, secret: { password?: string }) => Promise<unknown> }).probe =
    async (_connection, secret) => {
      opened.push(secret.password);
      return {
        test: async () => 'ok',
        tables: async () => ['events'],
        columns: async () => [{ name: 'at', type: 'timestamp' }],
        sample: async () => {
          throw new Error('permission denied for column secret');
        },
        dispose: async () => undefined,
      };
    };
  await manager.edit('orders');
  const panel = panels.at(-1)!;
  const init = await panel.send({ type: 'ready' }, 'init');
  assert.equal(init.secretKey, key);
  await panel.send({ type: 'test', draft: { ...init.draft, host: 'other.local' } }, 'tested');
  assert.deepEqual(opened, [undefined], 'another server does not get the saved password');
  // A preview that cannot be read still lists the columns to map.
  const columns = await panel.send({ type: 'table', table: 'events' }, 'columns');
  assert.deepEqual(columns.columns, [{ name: 'at', type: 'timestamp' }]);
  assert.equal(columns.previewError, 'permission denied for column secret');
  const forget = { ...init.draft, forgetSecret: true };
  await panel.send({ type: 'test', draft: forget }, 'tested');
  assert.deepEqual(opened, [undefined, undefined], 'a forgotten password is not used');
  await panel.send({ type: 'save', draft: forget, mapping: null }, 'saved');
  assert.equal(secrets.has(key), false);
  manager.dispose();
});

test('removing the connection a form edits closes the form, and removing another keeps it', async () => {
  reset();
  raw.global = [
    { id: 'orders', label: 'orders', type: 'sqlite', path: 'orders.db' },
    { id: 'other', label: 'other', type: 'sqlite', path: 'x.db' },
  ];
  const { manager } = setup();
  await manager.edit('orders');
  const panel = panels.at(-1)!;
  assert.equal((panel.open as { connectionId?: string }).connectionId, 'orders', 'the rail marks the one edited');
  await panel.send({ type: 'ready' }, 'init');
  ui.modal = 'Remove';
  await manager.remove('other');
  assert.equal(panel.disposed, false);
  await manager.remove('orders');
  assert.equal(panel.disposed, true);
  manager.dispose();
});

/** A connection whose test always passes, and whose columns arrive when `release` is called. */
function stubProbe(manager: object, opened: unknown[] = []) {
  const pending: (() => void)[] = [];
  (manager as { probe: (connection: unknown) => Promise<unknown> }).probe = async (connection) => {
    opened.push(connection);
    return {
      test: async () => 'ok',
      tables: async () => ['events'],
      columns: () => new Promise((resolve) => pending.push(() => resolve([{ name: 'at', type: 'bigint' }]))),
      sample: async () => [],
      dispose: async () => undefined,
    };
  };
  return { release: () => pending.shift()?.() };
}

test('saving an edited connection keeps what the form does not show, such as Datadog indexes', async () => {
  reset();
  raw.workspace = [{ id: 'prod', label: 'prod', type: 'datadog', site: 'datadoghq.eu', indexes: ['main', 'audit'] }];
  const { manager, secrets } = setup();
  secrets.set('logline.connection.datadog:https://api.datadoghq.eu', JSON.stringify({ token: ['t', 'k'].join('') }));
  const opened: unknown[] = [];
  stubProbe(manager, opened);
  await manager.edit('prod');
  const panel = panels.at(-1)!;
  const init = await panel.send({ type: 'ready' }, 'init');
  assert.equal(init.secret, true);
  await panel.send({ type: 'test', draft: init.draft }, 'tested');
  assert.deepEqual(
    (opened[0] as { indexes?: string[] }).indexes,
    ['main', 'audit'],
    'the test searches the same indexes',
  );
  await panel.send({ type: 'save', draft: init.draft, mapping: null }, 'saved');
  assert.deepEqual(raw.workspace, [
    { id: 'prod', label: 'prod', type: 'datadog', site: 'datadoghq.eu', indexes: ['main', 'audit'] },
  ]);
  manager.dispose();
});

test('an edit that points a connection at another database says agents must be allowed again', async () => {
  reset();
  const connection = {
    id: 'db',
    label: 'db',
    type: 'postgres',
    host: 'old.local',
    port: 5432,
    database: 'app',
    user: 'u',
  };
  raw.workspace = [connection];
  const { manager, memento } = setup();
  memento.set('logline.agentConnections.v1', ['logline.connection.postgres://u@old.local:5432/app']);
  stubProbe(manager);
  await manager.edit('db');
  const panel = panels.at(-1)!;
  const init = await panel.send({ type: 'ready' }, 'init');
  const moved = { ...init.draft, host: 'new.local', password: 'pw' };
  await panel.send({ type: 'test', draft: moved }, 'tested');
  await panel.send({ type: 'save', draft: moved, mapping: null }, 'saved');
  assert.match(
    ui.messages.at(-1)!,
    /^info: Saved Postgres · db\. It now opens another database, so agents may not query it/,
  );
  assert.equal(manager.views()[0].agents, false, 'the permission stays with the database it was given for');
  // A rename alone keeps it.
  ui.messages.length = 0;
  memento.set('logline.agentConnections.v1', ['logline.connection.postgres://u@new.local:5432/app']);
  await manager.edit('db');
  const again = panels.at(-1)!;
  const draft = { ...(await again.send({ type: 'ready' }, 'init')).draft, label: 'renamed' };
  await again.send({ type: 'test', draft }, 'tested');
  await again.send({ type: 'save', draft, mapping: null }, 'saved');
  assert.deepEqual(ui.messages, []);
  assert.equal(manager.views()[0].agents, true);
  manager.dispose();
});

test('columns read through a connection a newer test replaced are not shown', async () => {
  reset();
  const { manager } = setup();
  const columns = stubProbe(manager);
  const { panel } = await openForm(manager);
  const form = draft({ type: 'postgres', host: 'h', user: 'u', database: 'd', label: 'd' });
  await panel.send({ type: 'test', draft: form }, 'tested');
  panel.post({ type: 'table', table: 'events' });
  // Tested again before the first table's columns came back.
  await panel.send({ type: 'test', draft: form }, 'tested');
  const before = panel.posted.length;
  columns.release();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(panel.posted.length, before, 'the old answer is dropped');
  const fresh = panel.send({ type: 'table', table: 'events' }, 'columns');
  columns.release();
  assert.deepEqual((await fresh).columns, [{ name: 'at', type: 'bigint' }]);
  manager.dispose();
});

test('a form opened from a group of the Add logs menu carries its category to the tab and the form', async () => {
  reset();
  const { manager } = setup();
  const { panel, init } = await openForm(manager, 'database');
  assert.deepEqual(panel.open, { session: 1, title: 'New connection', category: 'database', focus: true });
  assert.equal(init.category, 'database');
  manager.dispose();
});

test('a form left open comes back in a new Logs view without its secrets, and an earlier form is closed', async () => {
  reset();
  raw.global = [{ id: 'other', label: 'other', type: 'sqlite', path: 'x.db' }];
  const { manager } = setup();
  stubProbe(manager);
  const { panel } = await openForm(manager);
  assert.deepEqual(panel.open, { session: 1, title: 'New connection', focus: true });
  const typed = draft({ type: 'postgres', host: 'h', user: 'u', database: 'd', label: 'd', password: 'pw' });
  await panel.send({ type: 'test', draft: typed }, 'tested');
  // The panel was hidden and made again: the open form is shown again, without focusing the panel.
  const shown = panels.length;
  await manager.formRequest(0, { type: 'resume' }, () => undefined);
  assert.equal(panels.length, shown);
  const again = await panel.send({ type: 'ready' }, 'init');
  assert.equal(again.draft.host, 'h');
  assert.equal(again.draft.password, '', 'a secret never goes back to the page');
  // Adding again shows the same form, keeping what was typed, rather than starting it over.
  const same = (await openForm(manager)).panel;
  assert.equal(same.open.session, 1);
  assert.equal(panel.disposed, false);
  // Opening another form ends this one: its next message is answered by closing it.
  await manager.edit('other');
  const second = panels.at(-1)!;
  assert.equal(second.open.session, 2);
  panel.post({ type: 'test', draft: typed });
  assert.equal(panel.disposed, true);
  // With no form open, a new view shows none.
  second.post({ type: 'cancel' });
  assert.equal(second.disposed, true);
  await manager.formRequest(0, { type: 'resume' }, () => undefined);
  assert.equal(panels.length, shown + 2);
  manager.dispose();
});

test('the Connections tab reads the last hour without leaving it, and says why a read failed', async () => {
  reset();
  raw.workspace = [
    { id: 'aws', label: 'aws', type: 'cloudwatch', region: 'eu-west-1', logGroups: ['/api'], profile: 'work' },
    { id: 'shop', label: 'shop', type: 'github-actions', repository: 'octo-org/shop' },
  ];
  const { manager, remote, shown } = setup();
  const ranges: number[] = [];
  let error: Error | undefined = new Error('The session expired. Run "aws sso login --profile work".');
  let opens = true;
  (manager as unknown as { connector: () => Promise<unknown> }).connector = async () => {
    if (!opens) throw new Error('The connector could not be opened');
    return {
      fetchLogs: async ({ fromMs, toMs }: { fromMs: number; toMs: number }) => {
        ranges.push(Math.round((toMs - fromMs) / 3600000));
        if (error) throw error;
        return { records: [], pushed: [], local: [], statement: '', elapsedMs: 1 };
      },
    };
  };
  const aws = manager.find('aws')!;
  await manager.read('aws');
  assert.deepEqual([shown, ui.messages], [[], []], 'the tab stays, and says what went wrong itself');
  assert.deepEqual(manager.problem(aws)?.signIn, {
    kind: 'command',
    command: 'aws',
    args: ['sso', 'login', '--profile', 'work'],
  });
  // Signing in runs the command, then reads again; a sign-in given up reads nothing.
  commandOk = false;
  await manager.signIn('aws');
  assert.deepEqual(commands, [['aws', 'sso', 'login', '--profile', 'work']]);
  assert.equal(ranges.length, 1);
  commandOk = true;
  error = undefined;
  await manager.signIn('aws');
  assert.equal(ranges.length, 2);
  assert.equal(manager.problem(aws), undefined);
  assert.equal(remote.readSpans('aws').length, 1);
  await manager.signIn('aws');
  assert.equal(commands.length, 2, 'nothing to sign in to');
  // A CI system runs little in an hour, so its last day is read.
  await manager.read('shop');
  assert.deepEqual(ranges, [1, 1, 24]);
  // A store that cannot even be opened says so too.
  opens = false;
  await manager.read('aws');
  assert.match(manager.problem(aws)!.error, /could not be opened/);
  editor.workspace.trusted = false;
  await manager.signIn('aws');
  assert.equal(commands.length, 2);
  manager.dispose();
});

test('a store found in the project opens the form filled in, and starts it over when one is open', async () => {
  reset();
  const { manager } = setup();
  await openForm(manager);
  for (const repository of ['octo-org/api', 'octo-org/shop'])
    found.push({ id: repository, type: 'github-actions', draft: draft({ type: 'github-actions', repository }) });
  await manager.add(undefined, 'octo-org/shop');
  const panel = panels.at(-1)!;
  assert.equal(panel.open.session, 2);
  const init = await panel.send({ type: 'ready' }, 'init');
  assert.deepEqual([init.found, init.resumed, init.draft.repository], [true, undefined, 'octo-org/shop']);
  // A form that comes back in a new view shows its store, without connecting by itself.
  stubProbe(manager);
  await panel.send({ type: 'test', draft: init.draft }, 'tested');
  const again = await panel.send({ type: 'ready' }, 'init');
  assert.deepEqual([again.found, again.resumed], [undefined, true]);
  // One the project no longer uses is chosen by hand.
  found.length = 0;
  await manager.add(undefined, 'octo-org/shop');
  assert.equal(panels.at(-1)!.open.session, 2, 'the form already adding a connection is shown again');
  manager.dispose();
});
