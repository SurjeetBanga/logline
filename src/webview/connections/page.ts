import { firstMinute, MINUTE_MS, type Minute } from '../../core/connections/connection-activity';
import { connectionKind } from '../../core/connections/connection-types';
import { clockIn } from '../../core/time-zone';
import type { FormUpdate } from '../../core/connections/connection-form';
import type { ConnectionActivityView, ConnectionTabMessage } from '../../protocol/connection-messages';
import type { ConnectionView } from '../../protocol/messages';
import { h, type Child } from '../connection-form/dom';
import { createConnectionForm } from '../connection-form/form';
import type { Elements } from '../dom';
import type { EventScope } from '../event-scope';
import type { WebviewApi } from '../types';
import type { ViewName } from '../views';
import { across, worstMinute } from './line';
import { createRow, type RowView } from './row';

/** How often the hour moves on by itself, and the least time between two asks for it while logs arrive. */
const TICK_MS = 30_000;
const ASK_MS = 1000;
/** The minute's logs are asked for once the marker rests. */
const REST_MS = 120;
const TICKS = [0, 15, 30, 45, 59];
/** An hour of which nothing was read. */
const UNREAD: readonly Minute[] = Array.from({ length: 60 }, () => null);
/** The row of a connection not saved yet. */
const NEW = '';

const button = (text: string, onclick: () => void, className = '') =>
  h('button', { type: 'button', class: `conn-button${className && ` ${className}`}`, onclick }, text);

type LogsMessage = Extract<ConnectionTabMessage, { type: 'connectionLogs' }>;

/**
 * The Connections tab. Each connection is one line, its last hour, all on the same clock; opening one
 * lets its line grow to fill the page, with the logs of the minute under the marker below it. A new
 * connection is made on the same page: a store is picked, its line is dotted while it is filled in,
 * and draws itself once it has answered.
 *
 * The lines show what Logline has read; nothing is fetched until it is asked for.
 */
export function createConnectionsPage(
  elements: Pick<Elements, 'connectionTab' | 'connectionView'>,
  api: WebviewApi,
  scope: EventScope,
  page: {
    show(view: ViewName): void;
    active(): ViewName;
    timezone(): string;
    /** The Logs tab on a source, one run of it, and a window of time, where given. */
    openLogs(sourceId: string, runId?: string, window?: { from: number; to: number }): void;
  },
) {
  const post: WebviewApi['postMessage'] = (request) => api.postMessage(request);
  const numbers = new Intl.NumberFormat();
  const count = (value: number, noun: string) => `${numbers.format(value)} ${noun}${value === 1 ? '' : 's'}`;
  const time = (ms: number) => clockIn(ms, page.timezone()).slice(0, 5);

  let connections: ConnectionView[] = [];
  let activity = new Map<string, ConnectionActivityView>();
  let found: Extract<ConnectionTabMessage, { type: 'connectionActivity' }>['found'] = [];
  /** When the lines were read off, by the extension's clock; 0 before its first answer. */
  let at = 0;
  /** The connection opened, by id. */
  let zoomed: string | undefined;
  /** The minute looked at in the opened connection; its worst one until the marker is moved. */
  let moment: number | undefined;
  /** The minute under the pointer, on every line at once. */
  let hover = -1;
  let logs: LogsMessage | undefined;
  /** The open form's session, which every message to and from it carries; 0 while none is open. */
  let session = 0;
  let form: ReturnType<typeof createConnectionForm> | undefined;
  /** The connection the form edits; none while one is added. */
  let editing: string | undefined;
  /** A connection just added: read it once it is listed, and draw its line in when it was read. */
  let fresh: { id: string; asked: boolean } | undefined;

  const rows = new Map<string, ReturnType<typeof createRow>>();
  const top = h('div', 'conn-top');
  const head = h('header', 'conn-head');
  const list = h('div', 'conn-rows');
  const ticks = TICKS.map(() => h('span'));
  const chip = h('span', { class: 'conn-chip', hidden: true });
  const axis = h('div', { class: 'conn-axis', 'aria-hidden': 'true' }, h('div', {}, ...ticks, chip));
  const offers = h('div', 'conn-found');
  const detail = h('div', 'conn-detail');
  const formRoot = h('div', 'conn-form');
  elements.connectionView.replaceChildren(h('div', 'conn', top, head, list, axis, offers, detail, formRoot));

  /** Fill a part of the page again only when what it shows changed, so focus and scrolling in it stay. */
  const shown = new Map<HTMLElement, string>();
  function fill(part: HTMLElement, key: unknown, build: () => Child[]): void {
    const next = JSON.stringify(key) ?? '';
    if (shown.get(part) === next) return;
    shown.set(part, next);
    part.replaceChildren(...build().filter((child): child is Node | string => !!child));
  }

  const find = (id: string | undefined) => connections.find((connection) => connection.id === id);
  const typeName = (connection: ConnectionView) => connectionKind(connection.type).label;
  const visible = () => page.active() === 'connection';

  // ---- Asking.

  let askedAt = 0;
  let asking: ReturnType<typeof setTimeout> | undefined;
  function ask(): void {
    if (!visible() || asking !== undefined) return;
    const wait = askedAt + ASK_MS - Date.now();
    const send = () => {
      asking = undefined;
      askedAt = Date.now();
      if (visible()) post({ type: 'connectionActivity' });
    };
    if (wait <= 0) send();
    else asking = setTimeout(send, wait);
  }
  const timer = setInterval(ask, TICK_MS);
  scope.track(() => {
    clearInterval(timer);
    clearTimeout(asking);
    clearTimeout(resting);
  });

  let resting: ReturnType<typeof setTimeout> | undefined;
  let wanted = '';
  /** Ask for the logs of the minute under the marker, unless they are the ones asked for last. */
  function askLogs(connection: ConnectionView, index: number, minute: Minute): void {
    const fromMs = firstMinute(at) + index * MINUTE_MS;
    const key = JSON.stringify([connection.id, fromMs, minute]);
    if (key === wanted) return;
    wanted = key;
    clearTimeout(resting);
    resting = setTimeout(() => post({ type: 'connectionLogs', connectionId: connection.id, atMs: fromMs }), REST_MS);
  }

  const read = (id: string) => () => post({ type: 'connectionRead', connectionId: id });
  const edit = (id: string) => () => post({ type: 'editConnection', connectionId: id });

  // ---- What each connection says.

  const minutesOf = (connection: ConnectionView): readonly Minute[] => activity.get(connection.id)?.minutes ?? UNREAD;

  /** Why a connection cannot be read, unless it is being read again now. */
  function trouble(connection: ConnectionView): { error: string; signIn: boolean } | undefined {
    const view = activity.get(connection.id);
    return view?.error && !connection.last?.running ? { error: view.error, signIn: view.signIn === true } : undefined;
  }

  function rowView(connection: ConnectionView): RowView {
    const { id } = connection;
    const view = activity.get(id);
    const minutes = minutesOf(connection);
    const wrong = trouble(connection);
    const base = {
      name: connection.label,
      kind: typeName(connection),
      minutes,
      ...(view?.jobs ? { jobs: view.jobs } : {}),
      at,
      live: connection.tailing && !wrong,
      broken: !!wrong,
    };
    const say = (text: string, tone?: 'ok' | 'error'): RowView => ({
      ...base,
      status: { text, ...(tone ? { tone } : {}) },
    });
    const offer = (text: string, run: () => void): RowView => ({ ...say(''), action: { text, run } });
    if (connection.last?.running && !connection.tailing) return say('Reading…');
    if (wrong) return wrong.signIn ? offer('Sign in', signIn(id)) : offer('Try again', read(id));
    if (connection.tailing) return say('Live', 'ok');
    if (!connection.mapped) return say(connection.language === 'mongo' ? 'Queries only' : 'SQL only');
    if (!view?.readAt || !minutes.some(Boolean)) return offer('Read', read(id));
    const ago = Math.floor((at - view.readAt) / MINUTE_MS);
    return say(ago < 1 ? 'Just read' : `${ago} min ago`);
  }

  function signIn(id: string) {
    return () => post({ type: 'connectionSignIn', connectionId: id });
  }

  /** The logs and errors of the last hour, in words. */
  function summary(connection: ConnectionView): string {
    const kind = typeName(connection);
    const view = activity.get(connection.id);
    if (view?.jobs?.length) return `${kind}, ${count(view.jobs.length, 'failed job')}`;
    const read = minutesOf(connection).filter((minute) => minute !== null);
    if (!read.length) return kind;
    if (view?.jobs) return `${kind}, no failed jobs`;
    const total = read.reduce((sum, minute) => sum + minute[0], 0);
    const errors = read.reduce((sum, minute) => sum + minute[1], 0);
    return `${kind}, ${count(total, 'log')}${view?.filter ? ` matching ${view.filter}` : ''}, ${errors ? count(errors, 'error') : 'no errors'} in the last hour`;
  }

  // ---- The page.

  const picking = () => !!form && !editing && form.state().picking;
  /** The row that fills the page: the one opened, edited, or being added. */
  const current = () => (session ? (picking() ? undefined : (editing ?? NEW)) : zoomed);

  function render(): void {
    if (!visible()) return;
    const pick = picking();
    const id = current();
    const home = id === undefined && !pick;
    const connection = find(id);
    if (!home) hover = -1;
    renderTop(home, id);
    renderHead(id, connection);
    renderRows(home, id);
    renderAxis(home, connection);
    renderOffers(home);
    detail.hidden = home ? connections.length > 0 || !at : !connection || !!session;
    if (home && !detail.hidden) renderEmpty();
    else if (connection && !session) renderDetail(connection);
    formRoot.hidden = !session;
  }

  function renderTop(home: boolean, id: string | undefined): void {
    const names = home || (session && !editing) ? [] : connections;
    fill(top, [home, connections.length > 0, id, names.map((one) => [one.id, one.label])], () =>
      home
        ? connections.length
          ? [
              h('span', 'conn-dim', 'Last hour'),
              button('Add connection', () => post({ type: 'addConnection' }), 'push'),
            ]
          : []
        : [
            h('button', { type: 'button', class: 'conn-button conn-back', onclick: leave }, '‹ All'),
            h(
              'nav',
              { class: 'conn-names', 'aria-label': 'Connections' },
              ...names.map((one) =>
                h(
                  'button',
                  {
                    type: 'button',
                    ...(one.id === id ? { 'aria-current': 'true' } : {}),
                    onclick: () => open(one.id),
                  },
                  one.label,
                ),
              ),
            ),
          ],
    );
  }

  function renderHead(id: string | undefined, connection: ConnectionView | undefined): void {
    head.hidden = id === undefined;
    if (id === undefined) return;
    const adding = form?.state();
    const name = connection?.label ?? (adding ? connectionKind(adding.type).label : '');
    const readAt = connection && activity.get(connection.id)?.readAt;
    const again = readAt !== undefined && !session && !!connection && !trouble(connection);
    const state = again ? rowView(connection).status : undefined;
    fill(head, [name, connection && summary(connection), state, id, !!session], () => [
      h('h1', {}, name),
      h('p', {}, connection ? (session ? typeName(connection) : summary(connection)) : ''),
      state && h('span', `conn-state push${state.tone ? ` ${state.tone}` : ''}`, state.text),
      state && !connection!.tailing && button('Read again', read(connection!.id)),
    ]);
  }

  function renderRows(home: boolean, id: string | undefined): void {
    const ids = connections.map((connection) => connection.id);
    if (id === NEW) ids.push(NEW);
    for (const [known, row] of rows)
      if (!ids.includes(known)) {
        row.root.remove();
        rows.delete(known);
      }
    ids.forEach((one, index) => {
      let row = rows.get(one);
      if (!row) {
        row = createRow(() => open(one));
        rows.set(one, row);
        listenTo(row, one);
      }
      if (list.children[index] !== row.root) list.insertBefore(row.root, list.children[index] ?? null);
      const connection = find(one);
      const type = form?.state();
      row.update(
        connection
          ? rowView(connection)
          : {
              name: '',
              kind: '',
              minutes: UNREAD,
              at,
              live: false,
              broken: type?.failed === true,
              status: { text: '' },
            },
      );
      const big = one === id;
      const { minutes } = connection ? { minutes: minutesOf(connection) } : { minutes: [] };
      const slides = big && !session && !activity.get(one)?.jobs && minutes.some(Boolean);
      row.root.className = `conn-row${big ? ' zoomed' : home ? '' : ' away'}${big && !slides ? ' low' : ''}${row.root.classList.contains('drawn') ? ' drawn' : ''}`;
      // What is folded away takes no focus and is not read out.
      row.root.inert = !home && !big;
      row.hit.tabIndex = home ? 0 : -1;
      row.slider.hidden = !slides;
      row.mark(home ? hover : -1);
    });
  }

  /** The marker follows the pointer over any line, and says what each had logged at that minute. */
  function listenTo(row: ReturnType<typeof createRow>, id: string): void {
    row.root.addEventListener('mousemove', (event) => {
      if (current() !== undefined || picking()) return;
      const box = row.chart.getBoundingClientRect();
      const index = Math.round(((event.clientX - box.left) / box.width) * 59);
      point(index < 0 || index > 59 ? -1 : index);
    });
    row.root.addEventListener('mouseleave', () => point(-1));
    row.slider.addEventListener('input', () => {
      moment = firstMinute(at) + Number(row.slider.value) * MINUTE_MS;
      if (find(id)) render();
    });
  }

  function point(index: number): void {
    if (index === hover) return;
    hover = index;
    for (const [id, row] of rows) {
      const connection = find(id);
      if (!connection) continue;
      row.mark(index);
      const view = rowView(connection);
      const minute = minutesOf(connection)[index];
      if (!minute || view.jobs || view.action) row.say(view.status, view.action);
      else
        row.say({
          text: `${count(minute[0], 'log')}${minute[1] ? `, ${count(minute[1], 'error')}` : ''}`,
          ...(minute[1] ? { tone: 'error' as const } : {}),
        });
    }
    renderAxis(true, undefined);
  }

  /** The minute the opened connection shows, kept within what was read. */
  function chosen(minutes: readonly Minute[]): number {
    if (moment === undefined) return worstMinute(minutes);
    const index = Math.max(0, Math.min(59, Math.round((moment - firstMinute(at)) / MINUTE_MS)));
    if (minutes[index]) return index;
    // The nearest minute that was read.
    let best = -1;
    minutes.forEach((minute, candidate) => {
      if (minute && (best < 0 || Math.abs(candidate - index) < Math.abs(best - index))) best = candidate;
    });
    return best;
  }

  function renderAxis(home: boolean, connection: ConnectionView | undefined): void {
    axis.hidden = !at || (home ? !connections.length : !connection || !!session);
    axis.classList.toggle('zoomed', !home);
    const from = firstMinute(at);
    let index = hover;
    if (!home) {
      const minutes = connection ? minutesOf(connection) : [];
      const plain = !connection || !!activity.get(connection.id)?.jobs;
      index = plain ? -1 : chosen(minutes);
      const row = connection && rows.get(connection.id);
      if (row && index >= 0) {
        row.slider.value = String(index);
        const minute = minutes[index]!;
        row.slider.setAttribute(
          'aria-valuetext',
          `${time(from + index * MINUTE_MS)}, ${count(minute[0], 'log')}, ${count(minute[1], 'error')}`,
        );
      }
    }
    chip.hidden = index < 0;
    if (index >= 0) {
      chip.textContent = time(from + index * MINUTE_MS);
      chip.style.left = `${across(index)}%`;
    }
    TICKS.forEach((tick, place) => {
      ticks[place].textContent = tick === 59 ? 'now' : time(from + tick * MINUTE_MS);
      // The chip covers the label it is over.
      ticks[place].style.visibility = index >= 0 && Math.abs(index - tick) < 6 ? 'hidden' : 'visible';
    });
  }

  function renderOffers(home: boolean): void {
    offers.hidden = !home || !found.length;
    fill(offers, found, () =>
      found.map(({ type, file }) =>
        h(
          'div',
          'conn-row offer',
          h('div', 'conn-name', h('b', {}, connectionKind(type).label)),
          h('span', 'conn-dim', `Found in ${file}`),
          h(
            'div',
            'conn-end',
            button('Connect', () => post({ type: 'addFoundConnection', store: type })),
          ),
        ),
      ),
    );
  }

  /** A heading, a sentence, and what to do, in place of logs there are none of. */
  const say = (title: string, text: string, ...buttons: Child[]) =>
    h('div', 'conn-say', h('h2', {}, title), h('p', {}, text), h('div', 'conn-bar', ...buttons));

  function renderEmpty(): void {
    fill(detail, 'empty', () => [
      say(
        'See your other logs here',
        'Connect a log service, a database, or CI. Logline only reads.',
        button('Add connection', () => post({ type: 'addConnection' }), 'primary'),
      ),
    ]);
  }

  function renderDetail(connection: ConnectionView): void {
    const { id } = connection;
    const view = activity.get(id);
    const minutes = minutesOf(connection);
    const wrong = trouble(connection);
    const index = view?.jobs ? -1 : chosen(minutes);
    const hasLogs = view?.jobs ? view.readAt !== undefined : index >= 0;
    if (index >= 0) askLogs(connection, index, minutes[index]);
    const fromMs = firstMinute(at) + index * MINUTE_MS;
    const minute = logs?.connectionId === id && logs.fromMs === fromMs ? logs : undefined;
    const reading = connection.last?.running === true;
    const key = [id, wrong, hasLogs, connection.mapped, connection.agents, reading, view?.facts, view?.jobs];
    fill(detail, [...key, index < 0 || fromMs, minute, page.timezone()], () => [
      wrong
        ? say(
            wrong.signIn ? `${connection.label} needs you to sign in` : `${connection.label} could not be read`,
            wrong.error,
            wrong.signIn ? button('Sign in', signIn(id), 'primary') : button('Try again', read(id), 'primary'),
          )
        : hasLogs
          ? undefined
          : !connection.mapped
            ? say(
                connection.language === 'mongo' ? 'This one runs your queries' : 'This one runs your SQL',
                'Choose which table holds its logs to see them here too.',
                button(
                  connection.language === 'mongo' ? 'Run query…' : 'Run SQL…',
                  () => post({ type: 'connectionSql', connectionId: id }),
                  'primary',
                ),
                button('Choose a table', edit(id)),
              )
            : reading
              ? say('Reading…', '')
              : say(
                  view?.readAt === undefined ? 'Nothing read yet' : 'Nothing read in the last hour',
                  'Logline reads this store only when you ask.',
                  button(
                    connectionKind(connection.type).ci ? 'Read the last day' : 'Read the last hour',
                    read(id),
                    'primary',
                  ),
                ),
      h(
        'div',
        `conn-two${hasLogs ? '' : ' alone'}`,
        hasLogs && (view?.jobs ? jobList(connection, view.jobs) : logList(connection, fromMs, minute)),
        settings(connection, view),
      ),
    ]);
  }

  const heading = (text: string, action: string, run: () => void) =>
    h('div', 'conn-bar', h('h2', {}, text), button(action, run, 'push'));

  const logLine = (clock: string, level: string, message: string) =>
    h(
      'li',
      {},
      h('span', 'conn-dim', clock),
      h('span', level === 'error' || level === 'fatal' ? 'conn-level error' : 'conn-level', level),
      h('span', { class: 'conn-message', title: message }, message),
    );

  function logList(connection: ConnectionView, fromMs: number, minute: LogsMessage | undefined): HTMLElement {
    const more = minute ? minute.total - minute.logs.length : 0;
    return h(
      'section',
      {},
      heading(`Logs at ${time(fromMs)}`, 'Open in Logs', () =>
        page.openLogs(connection.sourceId, minute?.sessionId, { from: fromMs, to: fromMs + MINUTE_MS - 1 }),
      ),
      h(
        'ul',
        'conn-logs',
        ...(minute?.logs ?? []).map((log) => logLine(clockIn(log.atMs, page.timezone()), log.level, log.message)),
      ),
      minute && !minute.total ? h('p', 'conn-dim', 'No logs in this minute.') : undefined,
      more > 0 ? h('p', 'conn-dim', `and ${numbers.format(more)} more`) : undefined,
    );
  }

  const jobList = (connection: ConnectionView, jobs: NonNullable<ConnectionActivityView['jobs']>) =>
    h(
      'section',
      {},
      heading('Failed jobs', 'Open in Logs', () => page.openLogs(connection.sourceId)),
      jobs.length
        ? h('ul', 'conn-logs jobs', ...jobs.map((job) => logLine(time(job.atMs), job.name, job.message)))
        : h('p', 'conn-dim', 'No failed jobs in what was read.'),
    );

  function settings(connection: ConnectionView, view: ConnectionActivityView | undefined): HTMLElement {
    const { id, agents } = connection;
    return h(
      'section',
      {},
      heading('Settings', 'Edit', edit(id)),
      h(
        'dl',
        'conn-facts',
        ...(view?.facts ?? []).map(([label, value]) => h('div', {}, h('dt', {}, label), h('dd', {}, value))),
        h(
          'div',
          {},
          h('dt', { id: 'conn-agents' }, 'Agents can read it'),
          h(
            'dd',
            {},
            h('button', {
              type: 'button',
              role: 'switch',
              class: 'conn-switch',
              'aria-checked': String(agents),
              'aria-labelledby': 'conn-agents',
              onclick: () => post({ type: 'connectionAgents', connectionId: id, enabled: !agents }),
            }),
          ),
        ),
      ),
    );
  }

  // ---- Moving about.

  function closeForm(): void {
    session = 0;
    form = undefined;
    editing = undefined;
    formRoot.replaceChildren();
  }

  /** Leave the form without saving; the extension's answer is for a form no longer here. */
  function dropForm(): void {
    if (!session) return;
    post({ type: 'connectionForm', session, request: { type: 'cancel' } });
    closeForm();
  }

  /** Open one connection, leaving the form if one is open. */
  function open(id: string): void {
    dropForm();
    zoomed = id;
    moment = undefined;
    hover = -1;
    render();
    focusZoomed();
  }

  /** Focus follows into the opened connection: to its marker, which arrow keys move, else to the way back. */
  function focusZoomed(): void {
    const slider = rows.get(current() ?? NEW)?.slider;
    (slider && !slider.hidden ? slider : top.querySelector<HTMLElement>('.conn-back'))?.focus({ preventScroll: true });
    elements.connectionView.scrollTop = 0;
  }

  /** Back to every connection. */
  function leave(): void {
    const from = zoomed ?? editing;
    dropForm();
    zoomed = undefined;
    render();
    if (from) rows.get(from)?.hit.focus({ preventScroll: true });
  }

  elements.connectionView.addEventListener('keydown', (event) => {
    // What was typed is not thrown away by a key pressed to close something else.
    if (event.key !== 'Escape' || event.defaultPrevented || (session ? form?.dirty() : zoomed === undefined)) return;
    event.preventDefault();
    leave();
  });

  return {
    /** The tab was opened. */
    show(): void {
      page.show('connection');
      render();
      ask();
    },
    /** The extension opened the form, to add a connection or change one. */
    openForm(next: { session: number; connectionId?: string }): void {
      if (next.session !== session || !form) {
        session = next.session;
        const root = h('div');
        formRoot.replaceChildren(root);
        form = createConnectionForm(
          { postMessage: (request) => post({ type: 'connectionForm', session: next.session, request }) },
          root,
          {
            changed: render,
            remove: () => {
              if (editing) post({ type: 'removeConnection', connectionId: editing });
            },
          },
        );
        post({ type: 'connectionForm', session, request: { type: 'ready' } });
      }
      editing = next.connectionId;
      zoomed = editing;
      page.show('connection');
      render();
      ask();
    },
    /** The saved connections, from each snapshot. */
    setConnections(next: ConnectionView[]): void {
      const changed = JSON.stringify(next) !== JSON.stringify(connections);
      connections = next;
      if (!session && zoomed !== undefined && !find(zoomed)) zoomed = undefined;
      if (fresh && !fresh.asked && find(fresh.id)) {
        fresh.asked = true;
        if (find(fresh.id)!.mapped) read(fresh.id)();
        else fresh = undefined;
      }
      if (changed) render();
      ask();
    },
    /** Ask for a form left open before this view started, which then comes back. */
    resume(): void {
      post({ type: 'connectionForm', session: 0, request: { type: 'resume' } });
    },
    /** An answer for the form; one meant for an earlier form is dropped. */
    receiveForm(message: { session: number; update: FormUpdate }): void {
      const { update } = message;
      if (message.session !== session || !form) return;
      if (update.type !== 'close') return form.receive(update);
      const added = !editing && update.saved;
      if (added) {
        zoomed = added;
        moment = undefined;
        fresh = { id: added, asked: false };
      }
      closeForm();
      render();
      if (update.saved && visible()) focusZoomed();
    },
    receive(message: ConnectionTabMessage): void {
      if (message.type === 'connectionLogs') {
        logs = message;
        render();
        return;
      }
      at = message.at;
      found = message.found;
      activity = new Map(message.connections.map((view) => [view.id, view]));
      render();
      if (fresh?.asked && activity.get(fresh.id)?.minutes.some(Boolean)) {
        rows.get(fresh.id)?.draw();
        fresh = undefined;
      }
    },
  };
}
