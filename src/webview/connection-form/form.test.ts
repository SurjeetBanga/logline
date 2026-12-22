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
    createElement: (tag: string) => new Node(tag),
    createTextNode: (text: string) => Object.assign(new Node(), { textContent: text }),
    getElementById: (id: string) => root.querySelector(`#${id}`),
  },
});

// Loaded after the adapter, since the module reads `document` only when the form is made.
const { createConnectionForm } = require('./form') as typeof import('./form');

/** That many table names, as a test's answer lists them. */
const tables = (count: number) => Array.from({ length: count }, (_, index) => `table_${index + 1}`);

function setup() {
  const sent: FormRequest[] = [];
  root.replaceChildren();
  const form = createConnectionForm({ postMessage: (message) => sent.push(message) }, root as unknown as HTMLElement);
  const $ = (selector: string) => root.querySelector(selector)!;
  const steps = () => root.querySelectorAll('section');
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
  const note = () => $('.footer-note').textContent;
  const save = () => $('footer').querySelectorAll('button').at(-1)!;
  /** The radio button of a choice, such as the Fields of Enter the server as. */
  const radio = (name: string, value: string) =>
    root.querySelectorAll('input').find((input) => input.attributes.name === name && input.value === value)!;
  /** The footer's Next, which reads Test connection on Connect until the test has passed. */
  const next = () => $('footer').querySelectorAll('button').at(-2)!;
  /** The list of steps: each one's button, and which step shows. */
  const list = () => root.querySelectorAll('.wizard-step');
  const shown = () => steps().findIndex((step) => !step.hidden);
  return {
    sent,
    $,
    steps,
    button,
    type,
    choose,
    receive,
    init,
    note,
    save,
    radio,
    next,
    list,
    shown,
    root: () => root,
  };
}

test('a category shows only its kind of store, titled for it, until Show all types', () => {
  const form = setup();
  form.init({ category: 'ci' });
  assert.equal(form.$('h1').textContent, 'Add connection');
  assert.deepEqual(
    form
      .root()
      .querySelectorAll('.type-name')
      .map((name) => name.textContent),
    CONNECTION_TYPES.filter((entry) => entry.kind === 'ci').map((entry) => entry.label),
  );
  assert.ok(form.$('.type-card.selected').textContent.startsWith('GitHub Actions'), 'the first of its kind is chosen');
  form.button(/Show all types/).fire('click');
  assert.equal(form.root().querySelectorAll('.type-card').length, CONNECTION_TYPES.length);
  form.init({ category: 'database' });
  assert.equal(form.$('h1').textContent, 'Query a database');
  assert.ok(form.$('.type-card.selected').textContent.startsWith('Postgres'));
  assert.equal(form.root().querySelectorAll('.type-card').length, 5);
});

test('a Postgres URL fills the form, a test unlocks the tables, and Save waits for the time column', () => {
  const form = setup();
  assert.equal(form.steps()[0].hidden, true, 'nothing shows before the extension fills it in');
  form.init();
  assert.equal(form.steps()[0].hidden, false);
  assert.equal(form.root().querySelectorAll('.type-card').length, CONNECTION_TYPES.length);
  assert.ok(form.$('.type-card.selected').textContent.startsWith('Postgres'));
  // What each store is waits behind the i on its card, which describes it without choosing it.
  const about = form.$('.type-card.selected').querySelector('.type-info')!;
  assert.equal(about.attributes['aria-label'], 'About Postgres');
  assert.equal(form.$(`#${about.attributes['aria-describedby']}`).attributes.role, 'tooltip');
  // The title's i says what a connection is, naming every type the form offers.
  const aboutConnections = form.$('.form-title').querySelector('.type-info')!;
  assert.equal(aboutConnections.attributes['aria-label'], 'About connections');
  const explained = form.$(`#${aboutConnections.attributes['aria-describedby']}`).textContent;
  for (const entry of CONNECTION_TYPES) assert.ok(explained.includes(entry.label), entry.label);
  assert.equal(form.save().disabled, true);
  assert.equal(form.note(), '', 'choosing the type needs nothing more');
  form.next().fire('click');
  assert.equal(form.shown(), 1);
  assert.equal(form.note(), 'Test the connection to continue.');
  assert.ok(form.steps()[2].classList.contains('locked'));

  // A pasted URL's password moves to its own field; the name follows the database.
  form.type('#field-url-entry', ['postgres://dev', 'pw@db.local:6543/orders?sslmode=require'].join(':'));
  assert.equal(form.$('#field-password').value, 'pw');
  assert.equal(form.$('#field-url-entry').value, 'postgres://dev@db.local:6543/orders?sslmode=require');
  assert.equal(form.$('#field-label').value, 'orders');
  form.$('#field-url-entry').fire('keydown', { key: 'Enter' });
  const request = form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>;
  assert.equal(request.type, 'test');
  assert.deepEqual(
    [
      request.draft.host,
      request.draft.port,
      request.draft.user,
      request.draft.database,
      request.draft.ssl,
      request.draft.password,
    ],
    ['db.local', '6543', 'dev', 'orders', true, 'pw'],
  );
  assert.equal(form.button(/Testing/).disabled, true);

  form.receive({ type: 'tested', ok: true, detail: 'Postgres 16.2 · 2 tables', tables: ['events', 'users'] });
  assert.equal(form.$('.test-status').textContent, '✓ Connected · Postgres 16.2 · 2 tables');
  assert.equal(form.steps()[2].classList.contains('locked'), false);
  // A database needs no log table: it starts as None, ready to save.
  assert.equal(
    form
      .$('#field-table')
      .querySelectorAll('option')
      .find((option) => 'selected' in option.attributes)?.value,
    '\0none',
  );
  assert.equal(form.note(), '');
  assert.equal(form.save().disabled, false);
  form.next().fire('click');
  assert.equal(form.shown(), 2);
  form.choose('#field-table', 'events');
  assert.deepEqual(form.sent.at(-1), { type: 'table', table: 'events' });
  assert.equal(form.note(), 'Reading events…');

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
  assert.equal(
    form
      .$('#map-level')
      .querySelectorAll('option')
      .find((option) => 'selected' in option.attributes)?.value,
    'severity',
  );
  const mapped = form
    .root()
    .querySelectorAll('th')
    .filter((header) => header.classList.contains('mapped'));
  assert.deepEqual(
    mapped.map((header) => header.textContent),
    ['severityLevel', 'msgMessage'],
  );
  assert.equal(form.note(), 'Choose the time column.');
  assert.equal(form.save().disabled, true);
  form.choose('#map-timestamp', 'id');
  assert.equal(form.save().disabled, false);
  assert.equal(form.note(), '');
  form.save().fire('click');
  const saved = form.sent.at(-1) as Extract<FormRequest, { type: 'save' }>;
  assert.equal(saved.type, 'save');
  assert.equal(saved.draft.label, 'orders');
  assert.deepEqual(saved.mapping, { table: 'events', timestamp: 'id', level: 'severity', message: 'msg' });
  assert.equal(form.save().textContent, 'Saving…');
  form.receive({ type: 'saveFailed', error: 'Settings could not be written.' });
  assert.equal(form.note(), 'Settings could not be written.');
  assert.equal(form.save().disabled, false);
});

test('one step shows at a time: a later one waits for the test, and the list says where each stands', () => {
  const form = setup();
  form.init();
  const names = () => form.list().map((step) => step.querySelector('.wizard-name')!.textContent);
  const summaries = () => form.list().map((step) => step.querySelector('.wizard-summary')!.textContent);
  assert.equal(form.shown(), 0);
  assert.deepEqual(names(), ['Type', 'Connect', 'Log table', 'Name']);
  assert.deepEqual(summaries(), ['Postgres', 'Not checked yet', 'Optional', 'Not named yet']);
  assert.deepEqual(
    form.list().map((step) => step.disabled),
    [false, false, true, true],
    'the table and the name wait for the test',
  );
  assert.equal(form.list()[0].attributes['aria-current'], 'step');
  // A step that cannot open yet stays closed when its button is used anyway.
  form.list()[3].fire('click');
  assert.equal(form.shown(), 0);

  form.next().fire('click');
  assert.equal(form.shown(), 1);
  assert.equal(form.list()[0].querySelector('.wizard-marker')!.textContent, '✓');
  assert.equal(form.next().textContent, 'Test connection', 'on Connect, the way on is the test');
  form.type('#field-url-entry', 'postgres://dev@db.local/orders');
  form.next().fire('click');
  assert.equal(form.sent.at(-1)?.type, 'test');
  assert.equal(form.next().disabled, true);
  assert.equal(form.shown(), 1, 'the answer shows before the next step does');
  form.receive({ type: 'tested', ok: true, detail: 'Postgres 16.2 · 14 tables', tables: tables(14) });
  assert.equal(form.next().textContent, 'Next');
  assert.deepEqual(summaries(), ['Postgres', 'Connected', 'None', 'orders']);
  // Beside the steps: the tables the test found, the first of them by name.
  assert.equal(form.$('.found-caption').textContent, '14 tables');
  assert.deepEqual(
    form
      .$('.found-list')
      .querySelectorAll('li')
      .map((item) => item.textContent)
      .slice(-2),
    ['table_12', 'and 2 more'],
  );

  // Next, Back, and the list all move between the steps that are open; Save shows on the last.
  form.next().fire('click');
  assert.equal(form.shown(), 2);
  form.next().fire('click');
  assert.equal(form.shown(), 3);
  assert.equal(form.next().hidden, true);
  assert.equal(form.save().hidden, false);
  form.button(/Back/).fire('click');
  assert.equal(form.shown(), 2);
  form.list()[3].fire('click');
  assert.equal(form.shown(), 3);

  // A test that fails from a later step returns to Connect, where its error is.
  form.button(/Test again/).fire('click');
  form.receive({ type: 'tested', ok: false, error: 'password authentication failed' });
  assert.equal(form.shown(), 1);
  assert.equal(summaries()[1], 'Could not connect');
  assert.equal(form.list()[2].disabled, true);
  assert.equal(form.$('#field-url-entry').value, 'postgres://dev@db.local/orders', 'nothing typed is lost');
});

test('a log service names its third step Logs, and editing opens at Connect', () => {
  const form = setup();
  form.init();
  form.radio('type', 'datadog').fire('change');
  assert.equal(form.list()[2].querySelector('.wizard-name')!.textContent, 'Logs');
  assert.equal(form.list()[2].querySelector('.wizard-summary')!.textContent, 'No table needed');
  assert.equal(form.shown(), 0, 'choosing a type stays on its step');

  const editing = setup();
  editing.init({ mode: 'edit', draft: { ...emptyDraft('sqlite'), label: 'App DB', path: 'data/app.db' } });
  assert.equal(editing.shown(), 1);
  assert.equal(editing.button(/Back/).hidden, false);
});

test('a failed test keeps what was typed, and a change after a good test asks for another', () => {
  const form = setup();
  form.init();
  form.radio('entry', 'fields').fire('change');
  form.button(/Test connection/).fire('click');
  // Incomplete: the form says what is missing without asking the extension.
  assert.equal(form.sent.filter((message) => message.type === 'test').length, 0);
  assert.equal(form.$('.test-status').textContent, 'Enter the user to sign in as');
  form.type('#field-user', 'dev');
  form.type('#field-database', 'orders');
  assert.equal(form.$('.url-preview').textContent, 'postgres://dev@localhost/orders');
  form.button(/Test connection/).fire('click');
  form.receive({ type: 'tested', ok: false, error: 'connect ECONNREFUSED 127.0.0.1:5432' });
  assert.equal(form.$('.test-status').textContent, 'connect ECONNREFUSED 127.0.0.1:5432');
  assert.equal(form.$('#field-user').value, 'dev');
  form.button(/Test connection/).fire('click');
  form.receive({ type: 'tested', ok: true, detail: 'Postgres 16 · 0 tables', tables: [] });
  form.choose('#field-table', '\0none');
  assert.equal(form.save().disabled, false);
  form.type('#field-port', '5433');
  assert.equal(form.$('.test-status').textContent, 'Changed since the last test. Test again to continue.');
  assert.equal(form.save().disabled, true);
  assert.ok(form.steps()[2].classList.contains('locked'));
});

test('editing tests the saved connection at once, keeps its type, and chooses its saved columns again', () => {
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
  assert.equal(form.$('h1').textContent, 'Edit Billing');
  assert.equal(form.save().textContent, 'Save changes');
  assert.equal(form.$('#field-password').getAttribute('placeholder'), 'Saved · leave empty to keep');
  assert.equal(
    form.root().querySelectorAll('.type-card.disabled').length,
    CONNECTION_TYPES.length - 1,
    'only MySQL can be chosen',
  );
  assert.equal(form.sent.at(-1)?.type, 'test');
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
  // The saved choice, not the guess: no message column was saved.
  const selected = (id: string) =>
    form
      .$(id)
      .querySelectorAll('option')
      .find((option) => 'selected' in option.attributes)?.value;
  assert.equal(selected('#map-level'), 'lvl');
  assert.equal(selected('#map-message'), '');
  assert.equal(form.$('.logs').textContent.includes('logs is empty'), true);
  form.save().fire('click');
  const saved = form.sent.at(-1) as Extract<FormRequest, { type: 'save' }>;
  assert.equal(saved.draft.label, 'Billing');
  assert.deepEqual(saved.mapping, { table: 'logs', timestamp: 'at', level: 'lvl' });
});

test('a saved password is kept only for its own server, and can be forgotten', () => {
  const form = setup();
  const orders = { ...emptyDraft('postgres'), label: 'Orders', host: 'db.local', user: 'app', database: 'orders' };
  form.init({ mode: 'edit', draft: orders, secret: true, secretKey: draftSecretKey(orders) });
  form.receive({ type: 'tested', ok: true, detail: 'Postgres 16', tables: [] });
  const placeholder = () => form.$('#field-password').getAttribute('placeholder') ?? '';
  assert.equal(placeholder(), 'Saved · leave empty to keep');
  form.type('#field-host', 'other.local');
  assert.equal(placeholder(), '', 'another server does not get the saved password');
  form.type('#field-host', 'db.local');
  assert.equal(placeholder(), 'Saved · leave empty to keep');
  const forget = form.$('#field-forgetSecret');
  forget.checked = true;
  forget.fire('change');
  assert.equal(placeholder(), '');
  form.button(/Test connection/).fire('click');
  const request = form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>;
  assert.equal(request.draft.forgetSecret, true);
});

test('a preview that cannot be read still lets the table be mapped', () => {
  const form = setup();
  form.init();
  form.type('#field-url-entry', 'postgres://dev@db.local/orders');
  form.button(/Test connection/).fire('click');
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
  assert.equal(form.save().disabled, false);
});

test('a URL that stops parsing is not tested with the one before it', () => {
  const form = setup();
  form.init();
  form.type('#field-url-entry', 'postgres://dev@db-a.local/orders');
  form.type('#field-url-entry', 'postgres://dev@db-b.local:54x/orders');
  form.button(/Test connection/).fire('click');
  assert.equal(form.sent.filter((message) => message.type === 'test').length, 0);
  assert.equal(form.$('.test-status').textContent, 'Enter a URL Logline can read, or use Fields.');
});

test('None chosen while editing stays None after another test', () => {
  const form = setup();
  const billing = { ...emptyDraft('mysql'), label: 'Billing', host: 'db.local', user: 'app', database: 'billing' };
  form.init({ mode: 'edit', draft: billing, mapping: { table: 'logs', timestamp: 'at' }, secret: false });
  form.receive({ type: 'tested', ok: true, detail: 'MySQL 8', tables: ['logs'] });
  form.receive({ type: 'columns', table: 'logs', error: 'permission denied' });
  form.choose('#field-table', '\0none');
  form.button(/Test again/).fire('click');
  form.receive({ type: 'tested', ok: true, detail: 'MySQL 8', tables: ['logs'] });
  assert.notDeepEqual(form.sent.at(-1), { type: 'table', table: 'logs' });
  form.save().fire('click');
  assert.equal((form.sent.at(-1) as Extract<FormRequest, { type: 'save' }>).mapping, null);
});

test('a name typed before the form came back is kept', () => {
  const form = setup();
  form.init({ draft: { ...emptyDraft(), host: 'h', user: 'u', database: 'orders', label: 'prod-replica' } });
  assert.equal(form.$('#field-label').value, 'prod-replica');
});

test('a stray % in a URL leaves the form working', () => {
  const form = setup();
  form.init();
  form.type('#field-url-entry', 'postgres://dev:50%off@db.local/orders');
  assert.equal(form.$('#field-password').value, '50%off');
  assert.equal(form.$('#field-label').value, 'orders');
});

test('Datadog needs no table, SQLite browses for its file, and Cancel asks to close', () => {
  const form = setup();
  form.init();
  form.radio('type', 'datadog').fire('change');
  assert.ok(form.$('.type-card.selected').textContent.startsWith('Datadog'));
  assert.equal(form.$('#field-label').value, 'prod');
  form.type('#field-apiKey', ['dd', 'api'].join('-'));
  form.type('#field-appKey', ['dd', 'app'].join('-'));
  form.button(/Test connection/).fire('click');
  form.receive({ type: 'tested', ok: true, detail: 'Datadog · datadoghq.com' });
  assert.match(form.$('.logs').textContent, /need no table/);
  assert.equal(form.save().disabled, false);

  form.radio('type', 'sqlite').fire('change');
  assert.equal(form.save().disabled, true, 'a new type needs its own test');
  form.button(/Browse/).fire('click');
  assert.deepEqual(form.sent.at(-1), { type: 'browse' });
  form.receive({ type: 'file', path: '/tmp/app.db', outside: true });
  assert.equal(form.$('#field-path').value, '/tmp/app.db');
  assert.equal(form.$('#field-label').value, 'app');
  assert.match(form.$('.details').textContent, /outside the workspace/);
  form.button(/Cancel/).fire('click');
  assert.deepEqual(form.sent.at(-1), { type: 'cancel' });
});

test('CloudWatch takes a profile, its region, and log groups one a line, and needs no table', () => {
  const form = setup();
  form.init({ profiles: [{ name: 'work', description: 'SSO · eu-west-1', region: 'eu-west-1' }] });
  form.radio('type', 'cloudwatch').fire('change');
  assert.ok(form.$('.type-card.selected').textContent.startsWith('CloudWatch'));
  assert.equal(form.$('#field-logGroups').tagName.toLowerCase(), 'textarea');
  // Choosing a profile fills in its region.
  form.choose('#field-profile', 'work');
  assert.equal(form.$('#field-region').value, 'eu-west-1');
  form.type('#field-logGroups', '/aws/lambda/checkout\n/aws/lambda/api');
  assert.equal(form.$('#field-label').value, 'checkout');
  form.button(/Test connection/).fire('click');
  const test = form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>;
  assert.equal(test.draft.region, 'eu-west-1');
  assert.equal(test.draft.profile, 'work');
  form.receive({ type: 'tested', ok: true, detail: 'CloudWatch · 2 log groups readable in eu-west-1' });
  assert.match(
    form.$('.logs').textContent,
    /CloudWatch logs need no table\. Searches become CloudWatch filter patterns/,
  );
  assert.equal(form.save().disabled, false);
});

test('Elasticsearch needs its index pattern chosen, with no None, and can sign in with AWS', () => {
  const form = setup();
  form.init();
  form.radio('type', 'elasticsearch').fire('change');
  form.type('#field-url', 'https://search-logs-abc.eu-west-1.es.amazonaws.com');
  assert.equal(form.$('.hint.callout').hidden, false, 'an Amazon OpenSearch endpoint suggests AWS credentials');
  form.radio('auth', 'iam').fire('change');
  assert.ok(form.$('#field-profile'));
  form.button(/Test connection/).fire('click');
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
  form.list()[2].fire('click');
  assert.equal(form.shown(), 2);
  assert.equal(form.note(), 'Choose the log index pattern.');
  assert.equal(form.next().disabled, true, 'Name waits for the index pattern');
  assert.equal(form.save().disabled, true);
});

test('Cloud Logging takes a project and a filter, signs in with gcloud, and needs no table', () => {
  const form = setup();
  form.init();
  form.radio('type', 'gcp').fire('change');
  form.type('#field-project', 'shop-prod-1234');
  assert.equal(form.$('#field-label').value, 'shop-prod-1234');
  assert.match(form.$('.details').textContent, /gcloud auth application-default login/);
  form.button(/Test connection/).fire('click');
  assert.equal((form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>).draft.project, 'shop-prod-1234');
  form.receive({ type: 'tested', ok: true, detail: 'Cloud Logging · shop-prod-1234 readable' });
  assert.match(form.$('.logs').textContent, /Cloud Logging logs need no table/);
  assert.equal(form.save().disabled, false);
});

test('Azure Monitor takes a workspace id, signs in through VS Code, and says what another cloud needs', () => {
  const workspace = '0a1b2c3d-0000-4000-8000-00000000abcd';
  const form = setup();
  form.init();
  form.radio('type', 'azure').fire('change');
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
  form.button(/Test connection/).fire('click');
  const { draft } = form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>;
  assert.deepEqual([draft.workspace, draft.cloud, draft.tables], [workspace, 'usgov', 'AppTraces\nCheckout_CL']);
  form.receive({ type: 'tested', ok: true, detail: 'Azure Monitor · workspace readable' });
  assert.match(form.$('.logs').textContent, /need no table/);
  assert.equal(form.save().disabled, false);
});

test('GitHub Actions takes a repository or its address, an optional branch, and needs no token or table', () => {
  const form = setup();
  form.init();
  form.radio('type', 'github-actions').fire('change');
  assert.ok(form.$('.type-card.selected').textContent.startsWith('GitHub Actions'));
  assert.equal(form.$('#field-password'), null, 'VS Code signs in to GitHub, so no token is asked for');
  assert.match(form.$('.details').textContent, /GitHub account VS Code is signed in to/);
  form.type('#field-repository', 'https://github.com/octo-org/shop.git');
  assert.equal(form.$('#field-label').value, 'shop');
  form.type('#field-branch', 'not a branch');
  assert.equal(form.$('#error-branch').hidden, true, 'an error waits until the field is left');
  form.$('#field-branch').fire('blur');
  assert.equal(form.$('#error-branch').hidden, false);
  form.button(/Test connection/).fire('click');
  assert.equal(form.sent.filter((message) => message.type === 'test').length, 0, 'a bad branch is not tested');
  form.type('#field-branch', '');
  form.button(/Test connection/).fire('click');
  assert.equal(
    (form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>).draft.repository,
    'https://github.com/octo-org/shop.git',
  );
  form.receive({ type: 'tested', ok: true, detail: 'GitHub Actions · octo-org/shop' });
  assert.match(form.$('.logs').textContent, /need no table/);
  assert.equal(form.save().disabled, false);
});

test('GitLab CI reads its GitLab from the project address, and a token is optional', () => {
  const form = setup();
  form.init();
  form.radio('type', 'gitlab-ci').fire('change');
  assert.ok(form.$('.type-card.selected').textContent.startsWith('GitLab CI'));
  assert.ok(form.$('#field-password'), 'an access token for a private project');
  form.type('#field-repository', 'https://gitlab.example.com/my-group/sub/shop/-/pipelines');
  assert.equal(form.$('#field-label').value, 'shop');
  // A GitLab URL that names another host than the project's address is refused.
  form.type('#field-url', 'https://gitlab.com');
  form.button(/Test connection/).fire('click');
  assert.equal(form.sent.filter((message) => message.type === 'test').length, 0);
  assert.match(form.$('.test-status').textContent, /This project is on gitlab\.example\.com/);
  form.type('#field-url', '');
  form.button(/Test connection/).fire('click');
  assert.equal(form.sent.at(-1)?.type, 'test', 'a public project is tested without a token');
  form.receive({ type: 'tested', ok: true, detail: 'GitLab CI · my-group/sub/shop' });
  assert.match(form.$('.logs').textContent, /need no table/);
  assert.equal(form.save().disabled, false);
});

test('Loki takes a URL, a user and token, a tenant, and a stream selector', () => {
  const form = setup();
  form.init();
  form.radio('type', 'loki').fire('change');
  assert.ok(form.$('.type-card.selected').textContent.startsWith('Loki'));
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
  form.button(/Test connection/).fire('click');
  assert.equal(form.sent.filter((message) => message.type === 'test').length, 0);
  form.type('#field-selector', '{job="api"}');
  form.button(/Test connection/).fire('click');
  const sent = form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>;
  assert.equal(sent.draft.tenant, 'team-a');
  assert.equal(sent.draft.selector, '{job="api"}');
  form.receive({ type: 'tested', ok: true, detail: 'Loki · 12 labels' });
  assert.match(form.$('.logs').textContent, /need no table/);
  assert.equal(form.save().disabled, false);
});

test('Datadog can use another API URL and sign in with an access token', () => {
  const form = setup();
  form.init({ sites: ['datadoghq.com', 'datadoghq.eu'] });
  form.radio('type', 'datadog').fire('change');
  assert.equal(form.$('#field-site'), null, 'a listed site needs no URL');
  form.choose('#field-site-choice', 'other');
  form.type('#field-site', 'https://datadog-proxy.example.com');
  form.radio('keyKind', 'token').fire('change');
  assert.equal(form.$('#field-apiKey'), null, 'a token replaces the two keys');
  form.button(/Test connection/).fire('click');
  assert.equal(form.sent.filter((message) => message.type === 'test').length, 0, 'the token is required');
  form.type('#field-token', ['ddapp', 'x'.repeat(24)].join('_'));
  form.button(/Test connection/).fire('click');
  const sent = form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>;
  assert.equal(sent.draft.site, 'https://datadog-proxy.example.com');
  assert.equal(sent.draft.keyKind, 'token');
});

test('a field changed while a test runs makes its answer stale, and a name does not', () => {
  const form = setup();
  form.init();
  form.type('#field-url-entry', 'postgres://dev@db.local/orders');
  form.button(/Test connection/).fire('click');
  form.type('#field-label', 'Orders');
  form.receive({ type: 'tested', ok: true, detail: 'Postgres 16 · 1 table', tables: ['events'] });
  assert.equal(
    form.$('.test-status').textContent,
    '✓ Connected · Postgres 16 · 1 table',
    'a new name needs no new test',
  );
  form.button(/Test again/).fire('click');
  form.type('#field-url-entry', 'postgres://dev@db.local/billing');
  form.receive({ type: 'tested', ok: true, detail: 'Postgres 16 · 1 table', tables: ['events'] });
  assert.equal(form.$('.test-status').textContent, 'Changed since the last test. Test again to continue.');
  assert.ok(form.steps()[2].classList.contains('locked'));
  assert.equal(form.save().disabled, true);
});

test('MongoDB asks for its database only when the URL does not end with one', () => {
  const form = setup();
  form.init();
  form.radio('type', 'mongodb').fire('change');
  form.type('#field-url', 'mongodb://reader@host/app');
  assert.equal(form.$('#field-database').parent!.hidden, true);
  form.type('#field-url', ['mongodb://reader', 'pw@host/?authSource=admin'].join(':'));
  assert.equal(form.$('#field-url').value, 'mongodb://reader@host/?authSource=admin');
  assert.equal(form.$('#field-password').value, 'pw');
  assert.equal(form.$('#field-database').parent!.hidden, false);
  form.type('#field-database', 'events');
  assert.equal(form.$('#field-label').value, 'events');
  form.button(/Test connection/).fire('click');
  const sent = form.sent.at(-1) as Extract<FormRequest, { type: 'test' }>;
  assert.equal(sent.draft.database, 'events');
});

test('a password pasted a second time still leaves the URL field', () => {
  const form = setup();
  form.init();
  const url = ['postgres://dev', 'pw@db.local:6543/orders'].join(':');
  form.type('#field-url-entry', url);
  form.type('#field-url-entry', url);
  assert.equal(form.$('#field-url-entry').value, 'postgres://dev@db.local:6543/orders');
  assert.equal(form.$('#field-password').value, 'pw');
});

test('a MongoDB password pasted a second time still leaves the URL field', () => {
  const form = setup();
  form.init();
  form.radio('type', 'mongodb').fire('change');
  const url = ['mongodb://dev', 'pw@db.local/orders'].join(':');
  form.type('#field-url', url);
  form.type('#field-url', url);
  assert.equal(form.$('#field-url').value, 'mongodb://dev@db.local/orders');
});

test('the answer to a test of another type is not taken for a later test', () => {
  const form = setup();
  form.init();
  form.type('#field-url-entry', 'postgres://dev@db.local/orders');
  form.button(/Test connection/).fire('click');
  form.radio('type', 'sqlite').fire('change');
  form.type('#field-path', 'logs/app.db');
  form.button(/Test/).fire('click');
  form.receive({ type: 'tested', ok: true, detail: 'Postgres 16', tables: ['orders'] });
  assert.ok(!form.$('.test-status').textContent.includes('Postgres 16'));
});

test('the hint about a file outside the workspace goes with the file', () => {
  const form = setup();
  form.init();
  form.radio('type', 'sqlite').fire('change');
  form.receive({ type: 'file', path: '/elsewhere/app.db', outside: true });
  form.radio('type', 'postgres').fire('change');
  form.radio('type', 'sqlite').fire('change');
  assert.ok(
    !form
      .root()
      .querySelectorAll('.hint')
      .some((hint) => hint.textContent.includes('outside the workspace')),
  );
});
