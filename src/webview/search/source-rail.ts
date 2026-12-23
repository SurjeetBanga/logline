import { connectionKind } from '../../core/connections/connection-types';
import { connectionIdOf } from '../../core/connections/connections';
import type { AgentHintView, ConnectionView, Snapshot } from '../../protocol/messages';
import type { Elements } from '../dom';
import type { EventScope } from '../event-scope';
import type { ViewerState } from '../state';
import { timeZoneOption } from '../time';
import type { WebviewApi } from '../types';
import { create } from '../dom';

type Server = Snapshot['servers'][number];
type Session = Snapshot['sessions'][number];
type RailElements = Pick<Elements, 'sourceRail' | 'railList' | 'railToggle' | 'railStopAll'>;

/** Below this width the rail starts collapsed, unless it was opened or collapsed by hand. */
export const NARROW_PANEL = 520;

const ICONS: Record<string, string> = {
  all: 'M8 2.5l5.5 3L8 8.5 2.5 5.5zM2.5 8.5l5.5 3 5.5-3M2.5 11.2l5.5 3 5.5-3',
  terminal: 'M2.5 4l3.5 3.5L2.5 11M8 12h5.5',
  task: 'M2.5 4.5l1.5 1.5 2.5-2.5M8.5 5h5M2.5 10.5l1.5 1.5 2.5-2.5M8.5 11h5',
  debug:
    'M5.5 6h5v4a2.5 2.5 0 0 1-5 0zM6.5 6V5a1.5 1.5 0 0 1 3 0v1M2.5 8.5h3M10.5 8.5h3M3 12.5l2.6-1.3M13 12.5l-2.6-1.3M3 4.5l2.6 1.5M13 4.5l-2.6 1.5',
  file: 'M4 2.5h5l3 3v8H4zM9 2.5v3h3',
  otel: 'M2 3.5h7M4 7.5h8M7 11.5h7',
  browser: 'M2.5 3.5h11v9h-11zM2.5 6h11M4.5 4.75h.01M6.5 4.75h.01',
  system: 'M2.5 3h11v7.5h-11zM6 13.5h4M8 10.5v3',
  container: 'M8 2l5.5 3v6L8 14l-5.5-3V5zM2.5 5L8 8l5.5-3M8 8v6',
  agent: 'M7 2.5l1.2 3.3 3.3 1.2-3.3 1.2L7 11.5 5.8 8.2 2.5 7l3.3-1.2zM12 10.5v3M10.5 12h3',
  cloud: 'M4.5 12.5h7a2.5 2.5 0 0 0 .4-5A3.6 3.6 0 0 0 5 6.7a2.9 2.9 0 0 0-.5 5.8z',
  database:
    'M3 4c0-1 2.2-1.8 5-1.8s5 .8 5 1.8-2.2 1.8-5 1.8S3 5 3 4zM3 4v8c0 1 2.2 1.8 5 1.8s5-.8 5-1.8V4M3 8c0 1 2.2 1.8 5 1.8s5-.8 5-1.8',
  run: 'M5 3l7 5-7 5z',
  stop: 'M4.5 4.5h7v7h-7z',
  add: 'M8 3v10M3 8h10',
  edit: 'M10.5 2.5l3 3-8 8h-3v-3zM9 4l3 3',
  remove: 'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M7 7v4M9 7v4',
  dismiss: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
  watch: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 6a2 2 0 1 0 .01 0',
  servers: 'M2.5 3.5h11v3.5h-11zM2.5 9h11v3.5h-11zM5 5.2h.01M5 10.7h.01',
  import: 'M8 2.5v8M5 7.5l3 3 3-3M3 13.5h10',
  ci: 'M4 5.5v5M5.5 4.5c3.5 0 5 .8 5.5 2.5M4 2.5a1.5 1.5 0 1 0 .01 0M4 11a1.5 1.5 0 1 0 .01 0M11.5 6.5a1.5 1.5 0 1 0 .01 0',
  reload: 'M12.8 6.5A5 5 0 1 0 13 9M13 3v3.5H9.5',
  fix: 'M10.5 2.5a3 3 0 0 0-2.7 4l-5.3 5.3 1.7 1.7 5.3-5.3a3 3 0 0 0 4-2.7l-2 2-1.8-.5-.5-1.8z',
  share:
    'M4 6.3a1.7 1.7 0 1 0 .01 0M12 2.3a1.7 1.7 0 1 0 .01 0M12 10.3a1.7 1.7 0 1 0 .01 0M5.5 7.2l5-2.4M5.5 8.8l5 2.4',
  chat: 'M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z',
};

export function icon(name: string, size = 14): SVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.4');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.ariaHidden = 'true';
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name] ?? ICONS.terminal);
  svg.append(path);
  return svg as SVGElement;
}

function span(className: string, text = ''): HTMLElement {
  const element = create('span', className, text);
  return element;
}

function iconFor(server: Server): string {
  if (server.taskName || server.kind === 'task') return 'task';
  if (server.kind === 'debug') return 'debug';
  if (server.kind === 'import' || server.kind === 'file') return 'file';
  if (server.kind === 'otel') return 'otel';
  if (server.kind === 'browser') return 'browser';
  if (server.kind === 'agent') return 'agent';
  if (server.id.startsWith('system:')) return 'system';
  return 'terminal';
}

/** A source's name in the rail: its task, else its label. Status and details go in the tooltip. */
function sourceName(server: Server): string {
  return server.taskName ? `Task: ${server.taskName}` : server.label;
}

function sourceTitle(server: Server): string {
  return [
    sourceName(server),
    server.status === 'idle' ? undefined : server.status,
    server.taskType ? `Task type ${server.taskType}` : undefined,
    server.dependencies?.length
      ? `Dependencies: ${server.dependencies.join(', ')} (${server.dependencyState || 'unknown'})`
      : undefined,
    server.exitReason ? `Exit: ${server.exitReason}` : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
}

const noun = (connection: ConnectionView, count: number) =>
  `${connection.language === 'mongo' ? 'document' : connection.sql ? 'row' : 'log'}${count === 1 ? '' : 's'}`;

/** One line under a connection's name: what it is doing, or what it last fetched. */
export function connectionStatus(connection: ConnectionView, format: (value: number) => string): string {
  const last = connection.last;
  if (connection.tailing)
    return last?.error
      ? 'Tail interrupted'
      : `Tailing · ${format(last?.kept ?? 0)} ${noun(connection, last?.kept ?? 0)}`;
  if (last?.running) return 'Fetching…';
  if (last?.error) return 'Last fetch failed';
  if (last) return `${format(last.kept)} ${noun(connection, last.kept)}`;
  return connection.mapped
    ? 'Not fetched yet'
    : connection.language === 'mongo'
      ? 'No log collection · queries only'
      : 'No log table · SQL only';
}

/** What a run is called: its command, else its task or source, never its internal id. */
export function runName(session: Session): string {
  return session.command || (session.taskName ? `Task: ${session.taskName}` : '') || session.server || 'Run';
}

/**
 * The Sources rail: every local source and connection, with its status and
 * the runs of the selected one. Hovering a row offers Run and Stop; the
 * header has Stop all and collapses the rail to a strip of icons.
 */
export function createSourceRail(
  elements: RailElements,
  state: ViewerState,
  api: WebviewApi,
  scope: EventScope,
  actions: {
    selectSource(id: string): void;
    selectRun(id: string): void;
    saveState(): void;
    /** The current filter, sent with a tail that is stopped. */
    query(): string;
    /** The rail was collapsed or opened, so the tabs' rail follows. */
    collapsedChanged?(): void;
  },
) {
  // Shorter than `api.postMessage` at each of this module's many requests, once minified.
  const post: WebviewApi['postMessage'] = (request) => api.postMessage(request);
  const numbers = new Intl.NumberFormat();
  const format = (value: number) => numbers.format(value);
  let servers: Server[] = [];
  let sessions: Session[] = [];
  let connections: ConnectionView[] = [];
  let hints: AgentHintView[] = [];
  let signature = '';
  /** The selected source's runs were hidden by clicking it again. */
  let runsHidden = false;
  // Each row's remove action by source id, for the Delete key.
  const removers = new Map<string, () => void>();

  function collapsed(): boolean {
    return state.railCollapsed ?? window.innerWidth < NARROW_PANEL;
  }

  function applyCollapsed(): void {
    const value = collapsed();
    elements.sourceRail.classList[value ? 'add' : 'remove']('collapsed');
    elements.railToggle.ariaExpanded = String(!value);
    const label = value ? 'Expand sources' : 'Collapse sources';
    elements.railToggle.ariaLabel = label;
    elements.railToggle.title = label;
  }

  function actionButton(
    kind: 'run' | 'stop' | 'edit' | 'remove' | 'reload',
    label: string,
    onClick: () => void,
  ): HTMLButtonElement {
    const button = create('button', `rail-action rail-${kind}`);
    button.ariaLabel = label;
    button.title = label;
    button.append(icon(kind, 13));
    scope.click(button, (event) => {
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  function row(options: {
    id: string;
    name: string;
    icon: string;
    title: string;
    meta?: string;
    status?: string;
    statusClass?: string;
    dot?: string;
    agents?: boolean;
    actions?: HTMLElement[];
    /** A text button that stays shown beside the row's name, such as a database's SQL. */
    primary?: HTMLElement;
  }): HTMLElement {
    const selected = options.id === state.selectedServer;
    const wrapper = create('div', `rail-row${selected ? ' selected' : ''}`);
    wrapper.dataset.sourceId = options.id;
    const select = create('button', 'rail-select rail-focusable');
    select.dataset.sourceId = options.id;
    select.title = options.title;
    select.tabIndex = selected ? 0 : -1;
    select.ariaCurrent = String(selected);
    // The selected source's runs show under it; clicking it again hides them, and again shows them.
    const hasRuns = selected && options.id !== '' && sessions.length > 0;
    if (hasRuns) select.ariaExpanded = String(!runsHidden);
    const glyph = span('rail-glyph');
    glyph.append(icon(options.icon));
    select.append(glyph);
    const text = span('rail-text');
    text.append(span('rail-name', options.name));
    if (options.status)
      text.append(span(`rail-status${options.statusClass ? ` ${options.statusClass}` : ''}`, options.status));
    select.append(text);
    if (options.agents) {
      const badge = span('rail-agents', '✦');
      badge.title = 'Agents may fetch from this connection';
      select.append(badge);
    }
    if (options.meta) select.append(span('rail-meta', options.meta));
    if (options.dot) {
      const dot = span(`rail-dot ${options.dot}`);
      dot.ariaLabel = options.dot;
      select.append(dot);
    }
    scope.click(select, () => {
      if (!hasRuns) {
        actions.selectSource(options.id);
        return;
      }
      runsHidden = !runsHidden;
      // A run hidden from view no longer narrows the logs: the whole source is shown.
      if (runsHidden && state.selectedSession) actions.selectRun('');
      refresh(true);
    });
    wrapper.append(select);
    if (options.primary) wrapper.append(options.primary);
    if (options.actions?.length) {
      wrapper.classList.add('has-actions');
      const group = span('rail-actions');
      group.append(...options.actions);
      wrapper.append(group);
    }
    return wrapper;
  }

  function serverRow(server: Server): HTMLElement {
    const running = server.status === 'running' || server.status === 'stopping';
    const rowActions: HTMLElement[] = [];
    if (server.configured && !running)
      rowActions.push(
        actionButton('run', `Run ${sourceName(server)}`, () => post({ type: 'run', serverId: server.id })),
      );
    if (running && server.canStop)
      rowActions.push(
        actionButton('stop', `Stop ${sourceName(server)}`, () => post({ type: 'stop', serverId: server.id })),
      );
    // An agent's sessions can be read again from their start, such as after a run was removed.
    if (server.kind === 'agent')
      rowActions.push(
        actionButton('reload', `Read ${sourceName(server)}'s sessions again from their start`, () =>
          post({ type: 'reloadAgentSessions', serverId: server.id }),
        ),
      );
    const remove = () => post({ type: 'removeSource', serverId: server.id });
    removers.set(server.id, remove);
    rowActions.push(
      actionButton(
        'remove',
        running && server.canStop
          ? `Stop and remove ${sourceName(server)}`
          : `Remove ${sourceName(server)} and its logs`,
        remove,
      ),
    );
    return row({
      id: server.id,
      name: sourceName(server),
      icon: iconFor(server),
      title: sourceTitle(server),
      meta: server.activeSessions > 1 ? `${server.activeSessions} active` : undefined,
      dot:
        server.status === 'running'
          ? 'running'
          : server.status === 'stopping'
            ? 'stopping'
            : server.status === 'failed'
              ? 'failed'
              : server.configured || server.status === 'exited'
                ? 'stopped'
                : undefined,
      actions: rowActions,
    });
  }

  function connectionRow(connection: ConnectionView): HTMLElement {
    const rowActions: HTMLElement[] = [];
    if (connection.tailing)
      rowActions.push(
        actionButton('stop', `Stop tailing ${connection.label}`, () =>
          post({
            type: 'connectionTail',
            connectionId: connection.id,
            query: actions.query(),
            enabled: false,
          }),
        ),
      );
    rowActions.push(
      actionButton('edit', `Edit connection ${connection.label}…`, () =>
        post({ type: 'editConnection', connectionId: connection.id }),
      ),
    );
    const remove = () => post({ type: 'removeConnection', connectionId: connection.id });
    removers.set(connection.sourceId, remove);
    rowActions.push(actionButton('remove', `Remove connection ${connection.label}…`, remove));
    const status = connectionStatus(connection, format);
    // A database is queried by typing, so its row leads with that rather than with a tail.
    let primary: HTMLElement | undefined;
    if (connection.sql) {
      const query = connection.language === 'mongo' ? 'Query' : 'SQL';
      primary = create('button', 'rail-text-action');
      primary.textContent = query;
      primary.ariaLabel = `${connection.language === 'mongo' ? 'Run query' : 'Run SQL'} on ${connection.label}…`;
      primary.title = primary.ariaLabel;
      scope.click(primary, (event) => {
        event.stopPropagation();
        post({ type: 'connectionSql', connectionId: connection.id });
      });
    }
    return row({
      primary,
      id: connection.sourceId,
      name: connection.label,
      icon: connectionKind(connection.type).icon,
      title: `${connection.label} · ${status}`,
      status,
      statusClass: connection.tailing ? 'live' : connection.last?.error ? 'error' : undefined,
      dot: connection.tailing ? 'tailing' : undefined,
      agents: connection.agents,
      actions: rowActions,
    });
  }

  /**
   * A connection's source whose connection is not in this workspace's settings,
   * because it was removed or saved elsewhere: its fetched runs stay until removed.
   */
  function detachedRow(server: Server): HTMLElement {
    const remove = () => post({ type: 'removeSource', serverId: server.id });
    removers.set(server.id, remove);
    const status = 'Not connected · fetched logs kept';
    return row({
      id: server.id,
      name: server.label,
      icon: server.label.startsWith('Datadog') ? 'cloud' : 'database',
      title: `${server.label} · not in this workspace's logline.connections. Its fetched logs stay until you remove them.`,
      status,
      statusClass: 'muted',
      actions: [actionButton('remove', `Remove ${server.label} and its fetched logs`, remove)],
    });
  }

  function runRows(): HTMLElement {
    const group = create('div', 'rail-runs');
    group.role = 'group';
    group.ariaLabel = 'Runs';
    const all = runButton('', sessions.length ? `All runs · ${sessions.length}` : 'All runs', '');
    // Several finished runs, such as searches of a connection, can go at once; the source and running runs stay.
    const finished = sessions.filter((session) => session.status !== 'running' && session.status !== 'stopping');
    if (finished.length > 1) {
      const wrapper = create('div', 'run-option-row');
      const serverId = state.selectedServer;
      const remove = actionButton('remove', `Remove the ${finished.length} finished runs and their logs`, () => {
        if (finished.some((session) => session.id === state.selectedSession)) actions.selectRun('');
        post({ type: 'removeFinishedRuns', serverId });
      });
      remove.classList.add('run-remove');
      wrapper.append(all, remove);
      group.append(wrapper);
    } else group.append(all);
    // Runs of one command, the usual case, are told apart by when they started; the
    // source's row above already names the command. Different commands keep their names,
    // and so do a connection's or an import's runs, which are named by what they fetched.
    const byTime =
      new Set(sessions.map(runName)).size <= 1 &&
      !sessions.some(
        (session) =>
          session.sourceKind === 'remote' || session.sourceKind === 'import' || session.sourceKind === 'agent',
      );
    // Newest first, as the run wanted is usually the latest; runs arrive as they were registered, not as they started.
    const ordered = [...sessions].sort((a, b) => b.startedAt - a.startedAt);
    for (const session of ordered) {
      const wrapper = create('div', 'run-option-row');
      const started = session.startedAt ? startTime(session.startedAt, byTime) : '';
      const stateText = session.status === 'running' ? 'running' : session.exitReason || session.status;
      // A run named by what it fetched or imported has a long name, so its time and status go on a line of their own.
      const button = byTime
        ? runButton(session.id, started || runName(session), stateText)
        : runButton(
            session.id,
            runName(session),
            [started, session.detail || stateText].filter(Boolean).join(' · '),
            session.sourceKind === 'remote' || session.sourceKind === 'import' || session.sourceKind === 'agent',
          );
      // The tooltip adds only what the row leaves out, as a table of `Label\tvalue` lines,
      // and the name when the row shows the start time instead or cuts the name short.
      const fact = (label: string, value: string | undefined) => (value ? `${label}\t${value}` : '');
      const hidden = [
        !byTime && session.detail ? fact('Status', stateText) : '',
        byTime ? fact('Activity', session.detail) : '',
        session.tooltip,
        fact('Folder', session.cwd),
        fact('Capture', session.captureStatus),
        session.captureReason,
      ].filter(Boolean);
      const tipFor = (cut: boolean) => (cut ? [fact('Name', runName(session)), ...hidden] : hidden).join('\n');
      const named = byTime && Boolean(started);
      if (hidden.length || named) button.title = tipFor(named);
      // Checked as the pointer arrives, before the tooltip takes the title, since the width can change.
      scope.listen(button, 'pointerover', () => {
        const name = button.querySelector<HTMLElement>('.rail-name');
        const title = tipFor(named || Boolean(!byTime && name && name.scrollWidth > name.clientWidth));
        if (title !== (button.dataset.tip ?? button.title)) button.title = title;
      });
      wrapper.append(button);
      if (session.sourceKind === 'agent') {
        // An agent session's transcript can be read again from its start.
        const reload = actionButton('reload', 'Read this session again from its start', () =>
          post({ type: 'reloadAgentSessions', sessionId: session.id }),
        );
        reload.classList.add('run-reload');
        reload.dataset.runId = session.id;
        wrapper.append(reload);
      }
      if ((session.status === 'running' || session.status === 'stopping') && session.canStop === true) {
        const stop = actionButton(
          'stop',
          session.status === 'stopping'
            ? 'This run is stopping'
            : session.sourceKind === 'file'
              ? 'Stop following this file'
              : session.sourceKind === 'debug'
                ? 'Stop this debug session'
                : 'Stop this run',
          () => post({ type: 'stop', serverId: session.serverId, sessionId: session.id }),
        );
        stop.classList.add('run-stop');
        stop.dataset.runId = session.id;
        stop.disabled = session.status !== 'running';
        wrapper.append(stop);
      } else if (session.status !== 'running' && session.status !== 'stopping') {
        // A finished run, such as a fetch no longer needed, can go with its logs; the source stays.
        const remove = actionButton('remove', 'Remove this run and its logs', () => {
          if (state.selectedSession === session.id) actions.selectRun('');
          post({ type: 'removeRun', sessionId: session.id });
        });
        remove.classList.add('run-remove');
        remove.dataset.runId = session.id;
        wrapper.append(remove);
      }
      group.append(wrapper);
    }
    return group;
  }

  function runButton(id: string, label: string, meta: string, stacked = false): HTMLButtonElement {
    const selected = id === state.selectedSession;
    const button = create('button', `run-select rail-focusable${stacked ? ' stacked' : ''}`);
    button.dataset.runId = id;
    button.tabIndex = -1;
    button.ariaCurrent = String(selected);
    if (stacked) {
      const text = span('rail-text');
      text.append(span('rail-name', label));
      if (meta) text.append(span('rail-status', meta));
      button.append(text);
    } else {
      button.append(span('rail-name', label));
      if (meta) button.append(span('rail-meta', meta));
    }
    scope.click(button, () => actions.selectRun(id));
    return button;
  }

  /**
   * While agent sessions are off, an agent that worked in this folder is
   * offered as a quiet row: Show turns them on (after asking), and the x stops
   * offering it here. Delete dismisses it too.
   */
  function hintRow(hint: AgentHintView): HTMLElement {
    const id = `hint:${hint.agent}`;
    const wrapper = create('div', 'rail-row rail-hint has-actions');
    wrapper.dataset.sourceId = id;
    const select = create('button', 'rail-select rail-focusable');
    select.dataset.sourceId = id;
    select.tabIndex = -1;
    select.title = `See what ${hint.label} did here: each prompt, tool call, and reply as logs beside your app's. Read on this machine only.`;
    const glyph = span('rail-glyph');
    glyph.append(icon('agent'));
    const text = span('rail-text');
    text.append(
      span('rail-name', hint.label),
      span('rail-status muted', `${hint.sessions} session${hint.sessions === 1 ? '' : 's'} in this folder`),
    );
    select.append(glyph, text, span('rail-hint-show', 'Show'));
    scope.click(select, () => post({ type: 'agentHint', action: 'show', agent: hint.agent }));
    const dismiss = () => post({ type: 'agentHint', action: 'dismiss', agent: hint.agent });
    removers.set(id, dismiss);
    const close = create('button', 'rail-action rail-hint-dismiss');
    const label = `Stop offering ${hint.label} sessions in this folder`;
    close.ariaLabel = label;
    close.title = label;
    close.append(icon('dismiss', 12));
    scope.click(close, (event) => {
      event.stopPropagation();
      dismiss();
    });
    const actionsGroup = span('rail-actions');
    actionsGroup.append(close);
    wrapper.append(select, actionsGroup);
    return wrapper;
  }

  function group(label: string, extra?: HTMLElement): HTMLElement {
    const heading = create('div', 'rail-group');
    heading.append(span('rail-group-label', label));
    if (extra) heading.append(extra);
    return heading;
  }

  /** The Remote group's +; while there is no connection, the quiet row below it carries the id the tour points at. */
  function addButton(withId: boolean): HTMLButtonElement {
    const button = create('button');
    if (withId) button.id = 'railAddConnection';
    button.className = 'rail-action rail-add';
    button.ariaLabel = 'Add connection';
    button.title = 'Add a connection to a log service or a database';
    button.append(icon('add', 13));
    scope.click(button, () => post({ type: 'addConnection' }));
    return button;
  }

  function render(): void {
    removers.clear();
    const focusedSource = (document.activeElement as HTMLElement | undefined)?.dataset?.sourceId;
    const focusedRun = (document.activeElement as HTMLElement | undefined)?.dataset?.runId;
    const connectionIds = new Set(connections.map((connection) => connection.sourceId));
    const unlisted = servers.filter((server) => !connectionIds.has(server.id));
    // A connection's source stays a connection when its settings are gone, rather than passing for a local one.
    const detached = unlisted.filter((server) => connectionIdOf(server.id) !== undefined);
    const local = unlisted.filter((server) => connectionIdOf(server.id) === undefined);
    const active = servers.reduce((sum, server) => sum + (server.activeSessions || 0), 0);
    const children: HTMLElement[] = [
      row({
        id: '',
        name: 'All sources',
        icon: 'all',
        title: 'Show logs from every source',
        meta: active ? `${active} active` : undefined,
      }),
    ];
    const withRuns = (element: HTMLElement, id: string) => {
      children.push(element);
      if (id && id === state.selectedServer && sessions.length && !runsHidden) children.push(runRows());
    };
    if (local.length || hints.length) children.push(group('Local'));
    for (const server of local) withRuns(serverRow(server), server.id);
    for (const hint of hints) children.push(hintRow(hint));
    const none = !connections.length && !detached.length;
    children.push(group('Remote', addButton(!none)));
    for (const connection of connections) withRuns(connectionRow(connection), connection.sourceId);
    for (const server of detached) withRuns(detachedRow(server), server.id);
    if (none) {
      const empty = create('div', 'rail-empty');
      const button = create('button');
      // The tour and the guide's Show me point here while the + is not shown.
      button.id = 'railAddConnection';
      button.className = 'rail-empty-add';
      button.textContent = '+ Connect a log service, CI, or database';
      button.title =
        'Search Datadog, CloudWatch, Loki, Splunk, Elasticsearch, Cloud Logging, Azure Monitor, GitHub Actions, GitLab CI, Azure Pipelines, or a database next to your local runs.';
      scope.click(button, () => post({ type: 'addConnection' }));
      empty.append(button);
      children.push(empty);
    }
    elements.railList.replaceChildren(...children);
    const running =
      servers.some((server) => server.canStop && (server.status === 'running' || server.status === 'stopping')) ||
      connections.some((connection) => connection.tailing);
    elements.railStopAll.hidden = !running;
    const focus = [...elements.railList.querySelectorAll<HTMLElement>('.rail-focusable')].find((node) =>
      focusedRun !== undefined ? node.dataset.runId === focusedRun : node.dataset.sourceId === focusedSource,
    );
    if (focusedSource !== undefined || focusedRun !== undefined) focus?.focus();
  }

  /** When a run started, in the zone the table shows; a zone the runtime does not know falls back to the machine's. */
  function startTime(ms: number, seconds: boolean): string {
    const options: Intl.DateTimeFormatOptions = {
      hour: 'numeric',
      minute: '2-digit',
      ...(seconds ? { second: '2-digit' } : {}),
    };
    try {
      return new Date(ms).toLocaleTimeString([], { ...options, ...timeZoneOption(state.displayTimezone) });
    } catch {
      return new Date(ms).toLocaleTimeString([], options);
    }
  }

  function key(): string {
    return JSON.stringify([
      state.displayTimezone,
      state.selectedServer,
      state.selectedSession,
      servers.map((server) => [
        server.id,
        server.label,
        server.status,
        server.activeSessions,
        server.taskName,
        server.taskType,
        server.dependencies,
        server.dependencyState,
        server.exitReason,
        server.configured,
        server.kind,
        server.canStop,
      ]),
      sessions.map((session) => [
        session.id,
        session.command,
        session.status,
        session.startedAt,
        session.exitReason,
        session.captureStatus,
        session.captureReason,
        session.canStop,
        // A run's line and tooltip fill in as its session is read, such as after a reload.
        session.detail,
        session.tooltip,
        session.cwd,
      ]),
      hints.map((hint) => [hint.agent, hint.label, hint.sessions]),
      connections.map((connection) => [
        connection.sourceId,
        connection.label,
        connection.type,
        connection.mapped,
        connection.agents,
        connection.tailing,
        connection.last?.kept,
        connection.last?.running,
        connection.last?.error,
      ]),
    ]);
  }

  /** Render again only when something the rail shows changed. */
  function refresh(force = false): void {
    const next = key();
    if (!force && next === signature) return;
    signature = next;
    render();
  }

  scope.click(elements.railToggle, () => {
    state.railCollapsed = !collapsed();
    applyCollapsed();
    actions.saveState();
    actions.collapsedChanged?.();
  });
  scope.click(elements.railStopAll, () => {
    post({ type: 'stop' });
    for (const connection of connections)
      if (connection.tailing)
        post({
          type: 'connectionTail',
          connectionId: connection.id,
          query: actions.query(),
          enabled: false,
        });
  });
  scope.listen(elements.railList, 'keydown', (event) => {
    // Delete removes the focused source, like the terminal list.
    if (event.key === 'Delete') {
      const id = (document.activeElement as HTMLElement | undefined)?.dataset?.sourceId;
      if (id) removers.get(id)?.();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    const items = [...elements.railList.querySelectorAll<HTMLElement>('.rail-focusable')];
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (index < 0) return;
    event.preventDefault();
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
    items[next].focus();
  });
  // An automatic choice follows the panel's width; one made by hand stays.
  scope.listen(window, 'resize', () => {
    if (state.railCollapsed === undefined) applyCollapsed();
  });
  applyCollapsed();

  return {
    /** The rail's data from a snapshot; sessions are those of the selected source. */
    update(next: {
      servers?: Server[];
      sessions?: Session[];
      connections?: ConnectionView[];
      hints?: AgentHintView[];
    }): void {
      if (next.servers) servers = next.servers;
      if (next.hints) hints = next.hints;
      if (next.sessions) sessions = next.sessions;
      if (next.connections) connections = next.connections;
      refresh();
    },
    /** The selection changed: show it, and the runs of the newly selected source. */
    selectionChanged(nextSessions?: Session[]): void {
      if (nextSessions) {
        sessions = nextSessions;
        // Another source was chosen: its runs show.
        runsHidden = false;
      }
      refresh();
    },
    servers: () => servers,
    sessions: () => sessions,
    collapsed,
    applyCollapsed,
  };
}
