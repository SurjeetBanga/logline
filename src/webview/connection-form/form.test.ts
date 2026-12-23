import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reflectAria } from '../../test/aria-reflection';
import {
  CONNECTION_TYPES,
  draftSecretKey,
  emptyDraft,
  type FormRequest,
  type FormUpdate,
} from '../../core/connections/connection-form';

// A minimal DOM adapter, enough for the form's elements, events, and selectors. It does not
// simulate layout; the page's look still needs a real webview.
class Node {
  children: Node[] = [];
  parent?: Node;
  attributes: Record<string, string> = {};
  listeners = new Map<string, ((event: unknown) => void)[]>();
  className = '';
  value = '';
  checked = false;
  disabled = false;
  hidden = false;
  private text = '';
  constructor(readonly tagName = '#text') {}
  get id() {
    return this.attributes.id ?? '';
  }
  get dataset() {
    return Object.fromEntries(
      Object.entries(this.attributes)
        .filter(([key]) => key.startsWith('data-'))
        .map(([key, value]) => [key.slice(5).replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase()), value]),
    );
  }
  get textContent(): string {
    return this.text || this.children.map((child) => child.textContent).join('');
  }
  set textContent(value: string) {
    this.children = [];
    this.text = value;
  }
  get classList() {
    const names = () => this.className.split(' ').filter(Boolean);
    return {
      contains: (name: string) => names().includes(name),
      toggle: (name: string, force?: boolean) => {
        const on = force ?? !names().includes(name);
        this.className = [...names().filter((item) => item !== name), ...(on ? [name] : [])].join(' ');
      },
    };
  }
  setAttribute(name: string, value: string) {
    // As in a page, the class attribute is the element's class.
    if (name === 'class') this.className = value;
    else this.attributes[name] = value;
  }
  getAttribute(name: string) {
    return this.attributes[name] ?? null;
  }
  addEventListener(type: string, listener: (event: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  fire(type: string, event: Record<string, unknown> = {}) {
    for (const listener of this.listeners.get(type) ?? []) listener({ target: this, ...event });
  }
  append(...children: Node[]) {
    for (const child of children) child.parent = this;
    this.children.push(...children);
  }
  replaceChildren(...children: Node[]) {
    this.text = '';
    this.children = [];
    this.append(...children);
  }
  focus() {}
  click() {
    this.fire('click');
  }
  matches(selector: string): boolean {
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    if (selector.startsWith('.'))
      return selector
        .slice(1)
        .split('.')
        .every((name) => this.className.split(' ').includes(name));
    const attribute = /^\[([\w-]+)\]$/.exec(selector);
    if (attribute) return attribute[1] in this.attributes;
    return this.tagName === selector;
  }
  querySelectorAll(selector: string): Node[] {
    return this.children.flatMap((child) => [
      ...(child.matches(selector) ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }
  querySelector(selector: string): Node | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}
reflectAria(Node);

const root = new Node('div');
Object.assign(globalThis, {
  document: {
    addEventListener() {},
    createElement: (tag: string) => new Node(tag),
    createTextNode: (text: string) => Object.assign(new Node(), { textContent: text }),
    getElementById: (id: string) => root.querySelector(`#${id}`),
  },
});

// Loaded after the adapter, since the module reads `document` only when the form is made.
const { createConnectionForm } = require('./form') as typeof import('./form');

function setup() {
  const sent: FormRequest[] = [];
  const calls = { changed: 0, removed: 0 };
  root.replaceChildren();
  const form = createConnectionForm({ postMessage: (message) => sent.push(message) }, root as unknown as HTMLElement, {
    changed: () => calls.changed++,
    remove: () => calls.removed++,
  });
  const $ = (selector: string) => root.querySelector(selector)!;
  const button = (label: RegExp) => root.querySelectorAll('button').find((node) => label.test(node.textContent))!;
  const type = (selector: string, value: string) => {
    $(selector).value = value;
    $(selector).fire('input');
  };
  const choose = (selector: string, value: string) => {
    $(selector).value = value;
    $(selector).fire('change');
  };
  const receive = (update: FormUpdate) => form.receive(update);
  const init = (fields: Partial<Extract<FormUpdate, { type: 'init' }>> = {}) =>
    receive({
      type: 'init',
      mode: 'add',
      draft: emptyDraft(),
      secret: false,
      profiles: [],
      sites: ['datadoghq.com'],
      ...fields,
    });
  const stores = () =>
    $('.conn-stores')
      .querySelectorAll('button')
      .map((node) => node.textContent);
  return {
    sent,
    calls,
    $,
    button,
    type,
    choose,
    receive,
    init,
    stores,
    state: form.state,
    dirty: form.dirty,
    /** Open the form and pick a store by name. */
    pick(label: string, fields: Partial<Extract<FormUpdate, { type: 'init' }>> = {}) {
      init(fields);
      button(new RegExp(`^${label}$`)).fire('click');
    },
    /** What the form says of the store: its answer, or why it could not be opened or saved. */
    status: () => $('.conn-status').textContent,
    /** The one button that connects and saves. */
    submit: () => $('.conn-button.primary'),
    /** The radio button of a choice, such as the Fields of Enter the server as. */
    radio: (name: string, value: string) =>
      root.querySelectorAll('input').find((input) => input.attributes.name === name && input.value === value)!,
    tests: () => sent.filter((message) => message.type === 'test').length,
    root: () => root,
  };
}

test('every store is offered by name, a category first, and typing or pasting an address narrows them', () => {
  const form = setup();
  assert.equal(form.$('.conn-pick').hidden, true, 'nothing shows before the extension fills it in');
  form.init();
  assert.equal(form.$('.conn-pick').hidden, false);
  assert.equal(form.$('.conn-fields').hidden, true);
  assert.deepEqual([...form.stores()].sort(), CONNECTION_TYPES.map((entry) => entry.label).sort());
  assert.deepEqual(
    form
      .$('.conn-stores')
      .querySelectorAll('h2')
      .map((heading) => heading.textContent),
    ['Services', 'Databases', 'CI'],
  );
  form.type('.conn-find', 'aurora');
  assert.deepEqual(form.stores(), ['Postgres', 'MySQL'], 'a store is found by what it covers too');
  form.type('.conn-find', 'nothing like it');
  assert.deepEqual(form.stores(), []);
  assert.match(form.$('.conn-stores').textContent, /No store by that name/);

  // Pasting an address leaves its store, and Enter opens it filled in, the password out of the address.
  form.type('.conn-find', ['postgres://dev', 'pw@db.local/orders'].join(':'));
  assert.deepEqual(form.stores(), ['Postgres']);
  form.$('.conn-find').fire('keydown', { key: 'Enter' });
  assert.equal(form.$('.conn-pick').hidden, true);
  assert.equal(form.$('#field-url-entry').value, 'postgres://dev@db.local/orders');
  assert.equal(form.$('#field-password').value, 'pw');
  assert.equal(form.dirty(), false, 'choosing a store is not typing');

  const ci = setup();
  ci.init({ category: 'ci' });
  assert.deepEqual(ci.stores(), ['GitHub Actions', 'GitLab CI', 'Azure Pipelines', 'Show every store']);
  ci.button(/Show every store/).fire('click');
  assert.equal(ci.stores().length, CONNECTION_TYPES.length);
});

test('a changed name alone is something leaving the form would lose', () => {
  const form = setup();
  form.pick('Datadog');
  assert.equal(form.dirty(), false);
  form.type('#field-label', 'production');
  assert.equal(form.dirty(), true);
});

test('a log service connects and saves with one button, named for what it reads', () => {
  const form = setup();
  form.pick('Datadog');
  assert.deepEqual(form.state(), { picking: false, type: 'datadog', label: 'prod' });
  assert.equal(form.submit().textContent, 'Connect');
  form.submit().fire('click');
  assert.equal(form.tests(), 0, 'nothing is asked before the keys are typed');
  assert.match(form.status(), /API key/);
  assert.equal(form.submit().textContent, 'Try again');
  form.type('#field-apiKey', ['dd', 'api'].join('-'));
  form.type('#field-appKey', ['dd', 'app'].join('-'));
  assert.equal(form.dirty(), true);
  assert.equal(form.status(), '');
  form.$('#field-appKey').fire('keydown', { key: 'Enter' });
  assert.equal(form.tests(), 1);
  assert.equal(form.submit().textContent, 'Connecting…');
  assert.equal(form.submit().disabled, true);

  form.receive({ type: 'tested', ok: false, error: 'Datadog refused the keys' });
  assert.equal(form.status(), 'Datadog refused the keys');
  assert.equal(form.$('#field-apiKey').value, ['dd', 'api'].join('-'), 'nothing typed is lost');
  form.submit().fire('click');
  form.receive({ type: 'tested', ok: true, detail: 'Datadog · datadoghq.com' });
  const saved = form.sent.at(-1) as Extract<FormRequest, { type: 'save' }>;
  assert.deepEqual([saved.type, saved.draft.label, saved.mapping], ['save', 'prod', null]);
  assert.equal(form.submit().textContent, 'Saving…');
  form.receive({ type: 'saveFailed', error: 'Settings could not be written.' });
  assert.equal(form.status(), 'Settings could not be written.');
  assert.equal(form.submit().disabled, false);
  form.button(/Cancel/).fire('click');
  assert.deepEqual(form.sent.at(-1), { type: 'cancel' });
});

test('a store found in the project connects without a click, and one opened in a new panel does not', () => {
  const draft = { ...emptyDraft('github-actions'), repository: 'octo-org/shop' };
  const form = setup();
  form.init({ found: true, draft });
  assert.equal(form.$('.conn-fields').hidden, false);
  assert.equal((form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>).draft.repository, 'octo-org/shop');
  form.receive({ type: 'tested', ok: true, detail: 'GitHub Actions · octo-org/shop' });
  assert.equal(form.sent.at(-1)?.type, 'save');

  const again = setup();
  again.init({ resumed: true, draft });
  assert.equal(again.$('.conn-fields').hidden, false, 'the store chosen before is shown');
  assert.equal(again.sent.length, 0);
});

test('a database asks which table holds its logs once it answers, and is saved with its time column', () => {
  const form = setup();
  form.pick('Postgres');
  // A pasted URL's password moves to its own field; the name follows the database.
  form.type('#field-url-entry', ['postgres://dev', 'pw@db.local:6543/orders?sslmode=require'].join(':'));
  assert.equal(form.$('#field-password').value, 'pw');
  assert.equal(form.$('#field-url-entry').value, 'postgres://dev@db.local:6543/orders?sslmode=require');
  assert.equal(form.$('#field-label').value, 'orders');
  form.$('#field-url-entry').fire('keydown', { key: 'Enter' });
  const { draft } = form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>;
  assert.deepEqual(
    [draft.host, draft.port, draft.user, draft.database, draft.ssl, draft.password],
    ['db.local', '6543', 'dev', 'orders', true, 'pw'],
  );
  assert.equal(form.$('.logs').hidden, true);

  form.receive({ type: 'tested', ok: true, detail: 'Postgres 16.2 · 2 tables', tables: ['events', 'users'] });
  assert.equal(form.sent.at(-1)?.type, 'test', 'it is not saved before the table is chosen');
  assert.equal(form.status(), 'Postgres 16.2 · 2 tables');
  assert.deepEqual(
    [form.$('.details').hidden, form.$('.logs').hidden, form.submit().textContent],
    [true, false, 'Add connection'],
  );
  const selected = (id: string) =>
    form
      .$(id)
      .querySelectorAll('option')
      .find((option) => 'selected' in option.attributes)?.value;
  assert.equal(selected('#field-table'), '\0none', 'a database needs no log table');
  // Back returns to how it is reached, and connecting again comes back here.
  form.button(/^Back$/).fire('click');
  assert.equal(form.$('.details').hidden, false);
  form.submit().fire('click');
  form.receive({ type: 'tested', ok: true, detail: 'Postgres 16.2 · 2 tables', tables: ['events', 'users'] });

  form.choose('#field-table', 'events');
  assert.deepEqual(form.sent.at(-1), { type: 'table', table: 'events' });
  form.submit().fire('click');
  assert.equal(form.status(), 'Reading events…');
  form.receive({
    type: 'columns',
    table: 'events',
    columns: [
      { name: 'id', type: 'integer' },
      { name: 'severity', type: 'text' },
      { name: 'msg', type: 'text' },
    ],
    suggested: { level: 'severity', message: 'msg' },
    rows: [{ id: '1', severity: 'ERROR', msg: 'payment gateway timed out' }],
  });
  assert.equal(selected('#map-level'), 'severity');
  assert.deepEqual(
    form
      .root()
      .querySelectorAll('th')
      .filter((header) => header.classList.contains('mapped'))
      .map((header) => header.textContent),
    ['severityLevel', 'msgMessage'],
  );
  form.submit().fire('click');
  assert.equal(form.status(), 'Choose the time column.');
  form.type('#field-label', '');
  form.choose('#map-timestamp', 'id');
  // Asked for already, so it is saved as soon as nothing is missing: here, once it has a name.
  form.submit().fire('click');
  assert.equal(form.status(), 'Give the connection a name.');
  form.type('#field-label', 'orders');
  form.$('#field-label').fire('keydown', { key: 'Enter' });
  const saved = form.sent.at(-1) as Extract<FormRequest, { type: 'save' }>;
  assert.equal(saved.type, 'save');
  assert.equal(saved.draft.label, 'orders');
  assert.deepEqual(saved.mapping, { table: 'events', timestamp: 'id', level: 'severity', message: 'msg' });
});

test('fields can be typed one by one, and a change after a good answer connects again', () => {
  const form = setup();
  form.pick('Postgres');
  assert.ok(!('open' in form.$('.conn-more').attributes), 'what few need is folded away');
  form.radio('entry', 'fields').fire('change');
  assert.ok('open' in form.$('.conn-more').attributes);
  form.submit().fire('click');
  assert.equal(form.tests(), 0);
  assert.equal(form.status(), 'Enter the user to sign in as');
  form.type('#field-user', 'dev');
  form.type('#field-database', 'orders');
  assert.equal(form.$('.url-preview').textContent, 'postgres://dev@localhost/orders');
  form.submit().fire('click');
  form.receive({ type: 'tested', ok: true, detail: 'Postgres 16 · 0 tables', tables: [] });
  form.type('#field-port', '5433');
  assert.equal(form.submit().textContent, 'Connect');
  form.submit().fire('click');
  assert.equal(form.tests(), 2);
});

test('editing opens the saved connection at once, keeps its columns, and saves or removes it', () => {
  const form = setup();
  const billing = {
    ...emptyDraft('mysql'),
    label: 'Billing',
    host: 'db.local',
    port: '3306',
    user: 'app',
    database: 'billing',
  };
  form.init({
    mode: 'edit',
    draft: billing,
    mapping: { table: 'logs', timestamp: 'at', level: 'lvl' },
    secret: true,
    secretKey: draftSecretKey(billing),
  });
  assert.equal(form.$('.conn-pick').hidden, true, 'its store cannot be changed');
  assert.equal(form.submit().textContent, 'Save');
  assert.equal(form.$('#field-password').getAttribute('placeholder'), 'Saved. Leave empty to keep it.');
  assert.equal(form.tests(), 1);
  assert.equal(form.submit().disabled, false, 'Save can be pressed while it is being opened');
  form.submit().fire('click');
  form.receive({ type: 'tested', ok: true, detail: 'MySQL 8 · 2 tables', tables: ['logs', 'users'] });
  assert.deepEqual(form.sent.at(-1), { type: 'table', table: 'logs' });
  form.receive({
    type: 'columns',
    table: 'logs',
    columns: [
      { name: 'at', type: 'datetime' },
      { name: 'lvl', type: 'varchar' },
      { name: 'message', type: 'text' },
    ],
    suggested: { timestamp: 'at', message: 'message' },
    rows: [],
  });
  // Saved by the press above, with the saved choice rather than the guess: no message column was saved.
  const saved = form.sent.at(-1) as Extract<FormRequest, { type: 'save' }>;
  assert.equal(saved.draft.label, 'Billing');
  assert.deepEqual(saved.mapping, { table: 'logs', timestamp: 'at', level: 'lvl' });
  assert.equal(form.$('.logs').textContent.includes('logs is empty'), true);
  form.button(/Remove connection/).fire('click');
  assert.equal(form.calls.removed, 1);
});

test('a saved password is kept only for its own server, and can be forgotten', () => {
  const form = setup();
  const orders = { ...emptyDraft('postgres'), label: 'Orders', host: 'db.local', user: 'app', database: 'orders' };
  form.init({ mode: 'edit', draft: orders, secret: true, secretKey: draftSecretKey(orders) });
  form.receive({ type: 'tested', ok: true, detail: 'Postgres 16', tables: [] });
  const placeholder = () => form.$('#field-password').getAttribute('placeholder') ?? '';
  assert.equal(placeholder(), 'Saved. Leave empty to keep it.');
  form.radio('entry', 'fields').fire('change');
  form.type('#field-host', 'other.local');
  assert.equal(placeholder(), '', 'another server does not get the saved password');
  form.type('#field-host', 'db.local');
  assert.equal(placeholder(), 'Saved. Leave empty to keep it.');
  const forget = form.$('#field-forgetSecret');
  forget.checked = true;
  forget.fire('change');
  assert.equal(placeholder(), '');
  form.submit().fire('click');
  const request = form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>;
  assert.equal(request.draft.forgetSecret, true);
});

test('a preview that cannot be read still lets the table be mapped', () => {
  const form = setup();
  form.pick('Postgres');
  form.type('#field-url-entry', 'postgres://dev@db.local/orders');
  form.submit().fire('click');
  form.receive({ type: 'tested', ok: true, detail: 'Postgres 16', tables: ['events'] });
  form.choose('#field-table', 'events');
  form.receive({
    type: 'columns',
    table: 'events',
    columns: [{ name: 'at', type: 'timestamp' }],
    suggested: { timestamp: 'at' },
    rows: [],
    previewError: 'permission denied for column secret',
  });
  assert.match(form.$('.logs').textContent, /Could not preview events: permission denied/);
  assert.equal(form.submit().disabled, false);
});

test('a URL that stops parsing is not tested with the one before it', () => {
  const form = setup();
  form.pick('Postgres');
  form.type('#field-url-entry', 'postgres://dev@db-a.local/orders');
  form.type('#field-url-entry', 'postgres://dev@db-b.local:54x/orders');
  form.submit().fire('click');
  assert.equal(form.tests(), 0);
  assert.equal(form.status(), 'Enter an address Logline can read, or use Fields.');
});

test('None chosen while editing stays None after another test', () => {
  const form = setup();
  const billing = { ...emptyDraft('mysql'), label: 'Billing', host: 'db.local', user: 'app', database: 'billing' };
  form.init({ mode: 'edit', draft: billing, mapping: { table: 'logs', timestamp: 'at' }, secret: false });
  form.receive({ type: 'tested', ok: true, detail: 'MySQL 8', tables: ['logs'] });
  form.receive({ type: 'columns', table: 'logs', error: 'permission denied' });
  form.choose('#field-table', '\0none');
  form.submit().fire('click');
  form.receive({ type: 'tested', ok: true, detail: 'MySQL 8', tables: ['logs'] });
  assert.notDeepEqual(form.sent.at(-1), { type: 'table', table: 'logs' });
  form.submit().fire('click');
  assert.equal((form.sent.at(-1) as Extract<FormRequest, { type: 'save' }>).mapping, null);
});

test('a name typed before the form came back is kept', () => {
  const form = setup();
  form.init({ draft: { ...emptyDraft(), host: 'h', user: 'u', database: 'orders', label: 'prod-replica' } });
  assert.equal(form.$('#field-label').value, 'prod-replica');
});

test('a stray % in a URL leaves the form working', () => {
  const form = setup();
  form.pick('Postgres');
  form.type('#field-url-entry', 'postgres://dev:50%off@db.local/orders');
  assert.equal(form.$('#field-password').value, '50%off');
  assert.equal(form.$('#field-label').value, 'orders');
});

test('SQLite browses for its file, and says when it is outside the workspace', () => {
  const form = setup();
  form.pick('SQLite');
  form.button(/Browse/).fire('click');
  assert.deepEqual(form.sent.at(-1), { type: 'browse' });
  form.receive({ type: 'file', path: '/tmp/app.db', outside: true });
  assert.equal(form.$('#field-path').value, '/tmp/app.db');
  assert.equal(form.$('#field-label').value, 'app');
  assert.match(form.$('.details').textContent, /outside the workspace/);
});

test('CloudWatch takes a profile, its region, and log groups one a line, and needs no table', () => {
  const form = setup();
  form.pick('CloudWatch', { profiles: [{ name: 'work', description: 'SSO · eu-west-1', region: 'eu-west-1' }] });
  assert.equal(form.$('#field-logGroups').tagName.toLowerCase(), 'textarea');
  // Choosing a profile fills in its region.
  form.choose('#field-profile', 'work');
  assert.equal(form.$('#field-region').value, 'eu-west-1');
  form.type('#field-logGroups', '/aws/lambda/checkout\n/aws/lambda/api');
  assert.equal(form.$('#field-label').value, 'checkout');
  form.submit().fire('click');
  const test = form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>;
  assert.equal(test.draft.region, 'eu-west-1');
  assert.equal(test.draft.profile, 'work');
  form.receive({ type: 'tested', ok: true, detail: 'CloudWatch · 2 log groups readable in eu-west-1' });
  assert.equal(form.sent.at(-1)?.type, 'save', 'a log service needs no table');
});

test('Elasticsearch needs its index pattern chosen, with no None, and can sign in with AWS', () => {
  const form = setup();
  form.pick('Elasticsearch');
  form.type('#field-url', 'https://search-logs-abc.eu-west-1.es.amazonaws.com');
  assert.equal(form.$('.hint.callout').hidden, false, 'an Amazon OpenSearch endpoint suggests AWS credentials');
  form.radio('auth', 'iam').fire('change');
  assert.ok(form.$('#field-profile'));
  form.submit().fire('click');
  form.receive({
    type: 'tested',
    ok: true,
    detail: 'OpenSearch 2.13.0',
    tables: ['logs-app-*', 'logs-app-2026.10.30'],
  });
  const options = form
    .$('#field-table')
    .querySelectorAll('option')
    .map((option) => option.textContent);
  assert.deepEqual(options, ['Choose an index pattern…', 'logs-app-*', 'logs-app-2026.10.30']);
  form.submit().fire('click');
  assert.equal(form.status(), 'Choose the log index pattern.');
  assert.equal(form.sent.at(-1)?.type, 'test', 'it is not saved without one');
});

test('Cloud Logging takes a project and a filter, signs in with gcloud, and needs no table', () => {
  const form = setup();
  form.pick('Cloud Logging');
  form.type('#field-project', 'shop-prod-1234');
  assert.equal(form.$('#field-label').value, 'shop-prod-1234');
  assert.match(form.$('.details').textContent, /gcloud auth application-default login/);
  form.submit().fire('click');
  assert.equal((form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>).draft.project, 'shop-prod-1234');
  form.receive({ type: 'tested', ok: true, detail: 'Cloud Logging · shop-prod-1234 readable' });
  assert.equal(form.sent.at(-1)?.type, 'save', 'a log service needs no table');
});

test('Azure Monitor takes a workspace id, signs in through VS Code, and says what another cloud needs', () => {
  const workspace = '0a1b2c3d-0000-4000-8000-00000000abcd';
  const form = setup();
  form.pick('Azure Monitor');
  assert.equal(form.$('#field-password'), null, 'VS Code signs in to Microsoft, so nothing secret is asked for');
  assert.match(form.$('.details').textContent, /Microsoft account VS Code is signed in to/);
  assert.equal(form.$('#field-label').value, 'prod');
  form.type('#field-workspace', 'shop-logs');
  form.$('#field-workspace').fire('blur');
  assert.match(form.$('#error-workspace').textContent, /not its name/);
  form.type('#field-workspace', workspace);
  assert.doesNotMatch(form.$('.details').textContent, /sovereign/);
  form.radio('cloud', 'usgov').fire('change');
  assert.match(form.$('.details').textContent, /Set microsoft-sovereign-cloud\.environment to USGovernment/);
  assert.equal(form.$('#field-workspace').value, workspace, 'what was typed stays');
  form.type('#field-tables', 'AppTraces\nCheckout_CL');
  form.submit().fire('click');
  const { draft } = form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>;
  assert.deepEqual([draft.workspace, draft.cloud, draft.tables], [workspace, 'usgov', 'AppTraces\nCheckout_CL']);
  form.receive({ type: 'tested', ok: true, detail: 'Azure Monitor · workspace readable' });
  assert.equal(form.sent.at(-1)?.type, 'save', 'a log service needs no table');
});

test('GitHub Actions takes a repository or its address, an optional branch, and needs no token or table', () => {
  const form = setup();
  form.pick('GitHub Actions');
  assert.equal(form.$('#field-password'), null, 'VS Code signs in to GitHub, so no token is asked for');
  assert.match(form.$('.details').textContent, /GitHub account VS Code is signed in to/);
  form.type('#field-repository', 'https://github.com/octo-org/shop.git');
  assert.equal(form.$('#field-label').value, 'shop');
  form.type('#field-branch', 'not a branch');
  assert.equal(form.$('#error-branch').hidden, true, 'an error waits until the field is left');
  form.$('#field-branch').fire('blur');
  assert.equal(form.$('#error-branch').hidden, false);
  form.submit().fire('click');
  assert.equal(form.tests(), 0, 'a bad branch is not tested');
  form.type('#field-branch', '');
  form.submit().fire('click');
  assert.equal(
    (form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>).draft.repository,
    'https://github.com/octo-org/shop.git',
  );
  form.receive({ type: 'tested', ok: true, detail: 'GitHub Actions · octo-org/shop' });
  assert.equal(form.sent.at(-1)?.type, 'save', 'a log service needs no table');
});

test('GitLab CI reads its GitLab from the project address, and a token is optional', () => {
  const form = setup();
  form.pick('GitLab CI');
  assert.ok(form.$('#field-password'), 'an access token for a private project');
  form.type('#field-repository', 'https://gitlab.example.com/my-group/sub/shop/-/pipelines');
  assert.equal(form.$('#field-label').value, 'shop');
  // A GitLab URL that names another host than the project's address is refused.
  form.type('#field-url', 'https://gitlab.com');
  form.submit().fire('click');
  assert.equal(form.tests(), 0);
  assert.match(form.status(), /This project is on gitlab\.example\.com/);
  form.type('#field-url', '');
  form.submit().fire('click');
  assert.equal(form.sent.at(-1)?.type, 'test', 'a public project is tested without a token');
  form.receive({ type: 'tested', ok: true, detail: 'GitLab CI · my-group/sub/shop' });
  assert.equal(form.sent.at(-1)?.type, 'save', 'a log service needs no table');
});

test('Loki takes a URL, a user and token, a tenant, and a stream selector', () => {
  const form = setup();
  form.pick('Loki');
  form.type('#field-url', 'http://localhost:3100');
  assert.equal(form.$('#field-label').value, 'local', 'a Loki on this machine is named local');
  form.type('#field-url', 'https://logs-prod-012.grafana.net');
  assert.equal(form.$('#field-label').value, 'prod');
  form.type('#field-user', '123456');
  form.type('#field-password', ['glc', 'x'.repeat(20)].join('_'));
  form.type('#field-tenant', 'team-a');
  form.type('#field-selector', 'not a selector');
  form.$('#field-selector').fire('blur');
  assert.equal(form.$('#error-selector').hidden, false);
  form.submit().fire('click');
  assert.equal(form.tests(), 0);
  form.type('#field-selector', '{job="api"}');
  form.submit().fire('click');
  const sent = form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>;
  assert.equal(sent.draft.tenant, 'team-a');
  assert.equal(sent.draft.selector, '{job="api"}');
  form.receive({ type: 'tested', ok: true, detail: 'Loki · 12 labels' });
  assert.equal(form.sent.at(-1)?.type, 'save', 'a log service needs no table');
});

test('Splunk takes an address, a token or a user and password, and its indexes', () => {
  const form = setup();
  form.pick('Splunk');
  form.type('#field-url', 'acme.splunkcloud.com');
  form.submit().fire('click');
  assert.equal(form.tests(), 0, 'it needs a token');
  assert.equal(form.$('#error-password').textContent, 'Enter a token, or a user and password');
  form.type('#field-password', ['a', 'token'].join('-'));
  form.type('#field-indexes', 'web');
  form.submit().fire('click');
  const sent = form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>;
  assert.deepEqual([sent.draft.url, sent.draft.indexes], ['acme.splunkcloud.com', 'web']);
  form.receive({ type: 'tested', ok: true, detail: 'Splunk 9.4.1' });
  assert.equal(form.sent.at(-1)?.type, 'save', 'a log service needs no table');
});

test('Azure Pipelines takes a project, and signs in with VS Code’s own account', () => {
  const form = setup();
  form.pick('Azure Pipelines');
  assert.equal(form.$('#field-password'), null);
  form.type('#field-repository', 'https://dev.azure.com/acme/Shop/_build');
  assert.equal(form.$('#field-label').value, 'Shop');
  form.submit().fire('click');
  assert.equal(form.tests(), 1);
  form.receive({ type: 'tested', ok: true, detail: 'Azure Pipelines · acme/Shop' });
  assert.equal(form.sent.at(-1)?.type, 'save');
});

test('a store found in the project that needs a token is filled in and left there', () => {
  const form = setup();
  form.init({ found: true, draft: { ...emptyDraft('splunk'), url: 'https://splunk.acme.dev:8089' } });
  assert.equal(form.tests(), 0);
  assert.equal(form.$('#field-url').value, 'https://splunk.acme.dev:8089');
  assert.equal(form.$('#error-password').hidden, true, 'nothing is wrong yet');
});

test('Datadog can use another API URL and sign in with an access token', () => {
  const form = setup();
  form.pick('Datadog', { sites: ['datadoghq.com', 'datadoghq.eu'] });
  assert.equal(form.$('#field-site'), null, 'a listed site needs no URL');
  form.choose('#field-site-choice', 'other');
  form.type('#field-site', 'https://datadog-proxy.example.com');
  form.radio('keyKind', 'token').fire('change');
  assert.equal(form.$('#field-apiKey'), null, 'a token replaces the two keys');
  form.submit().fire('click');
  assert.equal(form.tests(), 0, 'the token is required');
  form.type('#field-token', ['ddapp', 'x'.repeat(24)].join('_'));
  form.submit().fire('click');
  const sent = form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>;
  assert.equal(sent.draft.site, 'https://datadog-proxy.example.com');
  assert.equal(sent.draft.keyKind, 'token');
});

test('a field changed while the store is opened makes its answer stale, and a name does not', () => {
  const form = setup();
  form.pick('Postgres');
  form.type('#field-url-entry', 'postgres://dev@db.local/orders');
  form.submit().fire('click');
  form.type('#field-url-entry', 'postgres://dev@db.local/billing');
  form.receive({ type: 'tested', ok: true, detail: 'Postgres 16 · 1 table', tables: ['events'] });
  assert.equal(form.status(), '');
  assert.equal(form.$('.logs').hidden, true, 'the answer was about another database');
  assert.equal(form.submit().textContent, 'Connect');
  form.submit().fire('click');
  assert.equal((form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>).draft.database, 'billing');
  form.type('#field-label', 'Orders');
  form.receive({ type: 'tested', ok: true, detail: 'Postgres 16 · 1 table', tables: ['events'] });
  assert.equal(form.status(), 'Postgres 16 · 1 table');
});

test('Save pressed after a change, while the saved connection is still being opened, opens the changed one', () => {
  const form = setup();
  const loki = { ...emptyDraft('loki'), label: 'prod', url: 'http://localhost:3100' };
  form.init({ mode: 'edit', draft: loki });
  form.type('#field-url', 'http://localhost:3200');
  form.submit().fire('click');
  assert.equal(form.tests(), 1);
  form.receive({ type: 'tested', ok: true, detail: 'Loki' });
  assert.equal(form.tests(), 2, 'the first answer was about the address before');
  form.receive({ type: 'tested', ok: true, detail: 'Loki' });
  const saved = form.sent.at(-1) as Extract<FormRequest, { type: 'save' }>;
  assert.deepEqual([saved.type, saved.draft.url], ['save', 'http://localhost:3200']);
});

test('MongoDB asks for its database only when the URL does not end with one', () => {
  const form = setup();
  form.pick('MongoDB');
  form.type('#field-url', 'mongodb://reader@host/app');
  assert.equal(form.$('#field-database').parent!.hidden, true);
  form.type('#field-url', ['mongodb://reader', 'pw@host/?authSource=admin'].join(':'));
  assert.equal(form.$('#field-url').value, 'mongodb://reader@host/?authSource=admin');
  assert.equal(form.$('#field-password').value, 'pw');
  assert.equal(form.$('#field-database').parent!.hidden, false);
  form.type('#field-database', 'events');
  assert.equal(form.$('#field-label').value, 'events');
  form.submit().fire('click');
  const sent = form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>;
  assert.equal(sent.draft.database, 'events');
});

test('a password pasted a second time still leaves the URL field', () => {
  const form = setup();
  form.pick('Postgres');
  const url = ['postgres://dev', 'pw@db.local:6543/orders'].join(':');
  form.type('#field-url-entry', url);
  form.type('#field-url-entry', url);
  assert.equal(form.$('#field-url-entry').value, 'postgres://dev@db.local:6543/orders');
  assert.equal(form.$('#field-password').value, 'pw');
});

test('a MongoDB password pasted a second time still leaves the URL field', () => {
  const form = setup();
  form.pick('MongoDB');
  const url = ['mongodb://dev', 'pw@db.local/orders'].join(':');
  form.type('#field-url', url);
  form.type('#field-url', url);
  assert.equal(form.$('#field-url').value, 'mongodb://dev@db.local/orders');
});
