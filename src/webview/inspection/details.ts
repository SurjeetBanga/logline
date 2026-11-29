import type { LogEvent } from '../../core/types';
import type { ExceptionBlock } from '../../core/errors/exceptions';
import type { DetailLinks } from '../../protocol/messages';
import { DOCTOR_ACTION_TITLES, doctorButton } from './doctor';
import { displayText } from '../../core/display-text';

type IconPart = [tag: string, attributes: Record<string, string>];

const ICONS: Record<string, IconPart[]> = {
  context: [['path', { d: 'M4 3.5h8M2 8h12M4 12.5h8' }]],
  trace: [['path', { d: 'M2 3.5h6M5 8h7M9 12.5h5' }]],
  code: [['path', { d: 'M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5' }]],
  terminal: [['path', { d: 'M2.5 4l3.5 3.5L2.5 11M8 12h5.5' }]],
  breakpoint: [['circle', { cx: '8', cy: '8', r: '4', fill: 'currentColor', stroke: 'none' }]],
  copy: [
    ['rect', { x: '5.5', y: '5.5', width: '8', height: '8.5', rx: '1' }],
    ['path', { d: 'M3 10.5v-7a1 1 0 0 1 1-1h6' }],
  ],
  agent: [['path', { d: 'M8 2l1.4 4.6L14 8l-4.6 1.4L8 14l-1.4-4.6L2 8l4.6-1.4z' }]],
  // The AI calls tab's icon.
  aiCall: [
    ['path', { d: 'M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z' }],
    ['path', { d: 'M5.5 7h.01M8 7h.01M10.5 7h.01', 'stroke-width': '1.8' }],
  ],
  warning: [
    ['path', { d: 'M8 2.5 14.5 13.5h-13zM8 6.5v3' }],
    ['circle', { cx: '8', cy: '11.6', r: '.4', fill: 'currentColor' }],
  ],
  attached: [['path', { d: 'M4 2.5v6h8M9.5 6 12 8.5 9.5 11' }]],
  // A thumb and its cuff; down is up mirrored.
  thumbsUp: [
    ['path', { d: 'M2.5 7h2.5v6.5H2.5z' }],
    ['path', { d: 'M5 7l2.6-4.5c.9 0 1.6.8 1.4 1.7L8.6 6.5h3.9c.8 0 1.4.8 1.2 1.6l-1 4.4c-.2.6-.7 1-1.3 1H5' }],
  ],
  thumbsDown: [
    ['path', { d: 'M2.5 2.5h2.5V9H2.5z' }],
    ['path', { d: 'M5 9l2.6 4.5c.9 0 1.6-.8 1.4-1.7L8.6 9.5h3.9c.8 0 1.4-.8 1.2-1.6l-1-4.4c-.2-.6-.7-1-1.3-1H5' }],
  ],
  information: [
    ['circle', { cx: '8', cy: '8', r: '6' }],
    ['path', { d: 'M8 7.5v4' }],
    ['circle', { cx: '8', cy: '5', r: '.4', fill: 'currentColor' }],
  ],
  hint: [
    [
      'path',
      {
        d: 'M6 12.5h4M6.5 14.5h3M8 1.8a4.2 4.2 0 0 0-2.5 7.6c.5.4.8 1 .8 1.6h3.4c0-.6.3-1.2.8-1.6A4.2 4.2 0 0 0 8 1.8z',
      },
    ],
  ],
};
export type IconName = keyof typeof ICONS;

// Each icon is built once and cloned after that; rows rebuild while scrolling.
const iconTemplates = new Map<IconName, Element>();

export function icon(name: IconName): Element {
  let template = iconTemplates.get(name);
  if (!template) iconTemplates.set(name, (template = buildIcon(name)));
  return template.cloneNode(true) as Element;
}

function buildIcon(name: IconName): Element {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  for (const [key, value] of Object.entries({
    viewBox: '0 0 16 16',
    width: '14',
    height: '14',
    'aria-hidden': 'true',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.3',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  }))
    svg.setAttribute(key, value);
  for (const [tag, attributes] of ICONS[name]) {
    const part = document.createElementNS(namespace, tag);
    for (const [key, value] of Object.entries(attributes)) part.setAttribute(key, value);
    svg.append(part);
  }
  return svg;
}

/**
 * One action on an open event. An action that does not apply to this
 * event stays visible but disabled, with the reason as its tooltip, so the
 * feature can be discovered from any event.
 */
export function eventAction(
  className: string,
  iconName: keyof typeof ICONS,
  label: string,
  title: string,
  unavailable?: string,
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `event-action ${className}`;
  const text = document.createElement('span');
  text.className = 'event-action-label';
  text.textContent = label;
  button.append(icon(iconName), text);
  button.title = unavailable ?? title;
  if (unavailable) {
    button.dataset.unavailable = unavailable;
    button.setAttribute('aria-disabled', 'true');
  }
  return button;
}

/** An agent's tool call: the app's logs while it ran, the session's transcript, and its command in a terminal. */
export function agentCallActions(id: number, event: Pick<LogEvent, 'fields'> | undefined): HTMLButtonElement[] {
  const fields = event?.fields;
  if (fields?.kind !== 'agent') return [];
  const action = (call: string, iconName: IconName, label: string, title: string) => {
    const button = eventAction('agent-call-button', iconName, label, title);
    button.dataset.id = String(id);
    button.dataset.call = call;
    return button;
  };
  const buttons: HTMLButtonElement[] = [];
  if (fields.action === 'tool')
    buttons.push(
      action(
        'logs',
        'context',
        'Logs during this call',
        "Show your app's logs from the time this call ran, from every source",
      ),
    );
  buttons.push(
    action(
      'transcript',
      'code',
      'Open transcript',
      "Open the session's transcript, the file the agent keeps on this machine",
    ),
  );
  // A command cut short in the log, ending in …, is not all the agent ran: the transcript has the rest.
  if (typeof fields.command === 'string' && fields.command && !fields.command.endsWith('…'))
    buttons.push(
      action(
        'terminal',
        'terminal',
        'Run in terminal',
        'Paste this command in a new terminal, in the folder the agent worked in, without running it',
      ),
    );
  return buttons;
}

function attachment(label: string, message: string, id: number, action: string, title: string): HTMLElement {
  const note = document.createElement('div');
  note.className = 'event-attachment';
  note.setAttribute('role', 'note');
  const text = document.createElement('p');
  const strong = document.createElement('strong');
  strong.textContent = label;
  text.append(strong, document.createTextNode(message));
  const show = eventAction('context-button', 'context', action, title);
  show.dataset.id = String(id);
  note.append(icon('attached'), text, show);
  return note;
}

/** One exception's frames; `id` is the event the frames belong to, so a click opens the right source. */
function exceptionSection(id: number, exception: ExceptionBlock, blockIndex: number): HTMLElement {
  const section = document.createElement('section');
  section.className = 'exception-block';
  const title = document.createElement('strong');
  title.textContent = exception.title;
  const stack = document.createElement('div');
  stack.className = 'exception-stack';
  exception.lines.forEach((line, lineIndex) => {
    const element = document.createElement(line.source ? 'button' : 'div');
    element.textContent = line.text || ' ';
    if (line.source) {
      element.className = 'source-link';
      element.dataset.id = String(id);
      element.dataset.block = String(blockIndex);
      element.dataset.line = String(lineIndex);
      element.title = `Open ${line.source.file}:${line.source.line}`;
    }
    stack.append(element);
  });
  section.append(title, stack);
  return section;
}

export function buildEventDetails(
  id: number,
  text: string | undefined,
  exceptions: ExceptionBlock[],
  links: DetailLinks = {},
  leadingActions: HTMLElement[] = [],
  /** Shown above the raw event, such as its fields as a list. */
  beforeRaw?: Node,
) {
  const container = document.createElement('div');
  container.className = 'event-details';
  const actions = document.createElement('div');
  actions.className = 'event-actions';
  const investigate = document.createElement('div');
  investigate.className = 'event-action-group';
  investigate.setAttribute('role', 'group');
  investigate.setAttribute('aria-label', 'Investigate this event');
  const output = document.createElement('div');
  output.className = 'event-action-group event-action-output';
  output.setAttribute('role', 'group');
  output.setAttribute('aria-label', 'Copy or share this event');
  actions.append(investigate, output);
  container.append(actions);
  // Links arrive with the event's text; until then nothing is known to be missing.
  const loading = text === undefined ? 'Checking this event…' : undefined;
  const trace = eventAction(
    'trace-button',
    'trace',
    'Trace',
    'Show every span and log in this request across services',
    links.traceId
      ? undefined
      : (loading ?? 'No trace id in this event. Events that carry a traceId show their whole request across services.'),
  );
  if (links.traceId) trace.dataset.traceId = links.traceId;
  const noSite =
    loading ??
    'No code location found for this event. Logline links an event to code when it reports its file and line, or when a log lens matches its message.';
  const siteName = links.site?.split(/[\\/]/).pop();
  const site = eventAction(
    'log-site-button',
    'code',
    siteName ? `Open code · ${siteName}` : 'Open code',
    `Open ${links.site}, the line of code that logged this event`,
    links.site ? undefined : noSite,
  );
  const breakpoint = eventAction(
    'break-on-log-button',
    'breakpoint',
    'Break here',
    'Add a debugger breakpoint on the statement that logged this event, so the debugger stops the next time it logs',
    links.site ? undefined : noSite,
  );
  site.dataset.id = breakpoint.dataset.id = String(id);
  investigate.append(...leadingActions, trace, site, breakpoint);
  const copy = eventAction('copy-button', 'copy', 'Copy', 'Copy the original event to the clipboard');
  const share = eventAction(
    'share-source-button',
    'agent',
    'Share with agent',
    "Share the logs of this event's source with agents, such as Copilot, Claude Code, or Codex, so they can read them",
  );
  const investigateAction = eventAction(
    'investigate-button',
    'agent',
    'Investigate',
    'Hand this error to an agent, such as Copilot, Claude Code, or Codex, to find the cause and fix it; Logline then checks whether the fix works',
    links.error
      ? undefined
      : (loading ??
          'This event is not an error. Investigate hands an error to an agent: an event logged at error or fatal, or with an HTTP status of 500 or more.'),
  );
  copy.dataset.id = share.dataset.id = investigateAction.dataset.id = String(id);
  output.append(copy, share, investigateAction);
  for (const finding of links.findings ?? []) {
    // What log doctor found on the statement behind this event, with the same actions as the toolbar list.
    const banner = document.createElement('div');
    banner.className = `event-finding severity-${finding.severity}`;
    banner.setAttribute('role', 'note');
    const message = document.createElement('p');
    const label = document.createElement('strong');
    label.textContent = 'Log doctor: ';
    message.append(label, document.createTextNode(finding.message));
    const actions = document.createElement('div');
    actions.className = 'doctor-actions';
    actions.append(
      doctorButton('fix', 'Fix…', DOCTOR_ACTION_TITLES.fix, finding.siteId),
      doctorButton('showEvents', 'Show events', DOCTOR_ACTION_TITLES.showEvents, finding.siteId),
    );
    banner.append(icon(finding.severity), message, actions);
    container.append(banner);
  }
  // A crash and the JSON error it followed stay separate events; each links to the other.
  if (links.attachedTo)
    container.append(
      attachment(
        'This crash followed a JSON error: ',
        links.attachedTo.message,
        links.attachedTo.id,
        'Show error',
        'Show the JSON error this crash followed, with the logs around it',
      ),
    );
  exceptions.forEach((exception, blockIndex) => container.append(exceptionSection(id, exception, blockIndex)));
  if (links.crash) {
    container.append(
      attachment(
        'A crash followed this error: ',
        links.crash.message,
        links.crash.id,
        'Show crash',
        'Show the crash that followed this error, with the logs around it',
      ),
    );
    links.crash.exceptions.forEach((exception, blockIndex) =>
      container.append(exceptionSection(links.crash!.id, exception, blockIndex)),
    );
  }
  if (beforeRaw) container.append(beforeRaw);
  const pre = document.createElement('pre');
  pre.textContent = text ?? 'Loading…';
  if (exceptions.length || links.crash) {
    const raw = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Original event';
    raw.append(summary, pre);
    container.append(raw);
  } else container.append(pre);
  return container;
}

/**
 * An event's top-level fields as a list, each value with buttons that add it to the search or exclude it.
 * Undefined when the event's text is not a JSON object, which has no fields to list.
 */
export function buildEventFields(text: string | undefined): HTMLElement | undefined {
  return renderEventFields(eventFieldEntries(text));
}

/** The top-level fields of an event's JSON details, or undefined when they are not a JSON object. */
export function eventFieldEntries(text: string | undefined): [string, unknown][] | undefined {
  if (!text?.trimStart().startsWith('{')) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const entries = Object.entries(parsed as Record<string, unknown>);
  return entries.length ? entries : undefined;
}

/** The fields list for entries from `eventFieldEntries`. */
export function renderEventFields(
  entries: [string, unknown][] | undefined,
  /** A list of something other than an event's fields names itself and has no filter buttons. */
  other?: { label: string },
): HTMLElement | undefined {
  if (!entries) return undefined;
  const list = document.createElement('div');
  list.className = 'event-fields';
  list.setAttribute('role', 'list');
  list.setAttribute('aria-label', other?.label ?? 'Fields');
  for (const [name, value] of entries) {
    const row = document.createElement('div');
    row.className = 'event-field';
    row.setAttribute('role', 'listitem');
    const key = document.createElement('span');
    key.className = 'event-field-name';
    key.textContent = name;
    const shown = document.createElement('span');
    shown.className = 'event-field-value';
    const scalar = value === null || typeof value !== 'object';
    shown.textContent = displayText(value, 'null');
    shown.title = shown.textContent;
    row.append(key, shown);
    // A nested value has no single term to search for.
    if (!other && scalar && value !== null && value !== '') {
      const filters = document.createElement('span');
      filters.className = 'event-field-filters';
      for (const exclude of [false, true]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'field-filter';
        button.textContent = exclude ? '−' : '+';
        const label = exclude ? `Exclude ${name}: ${displayText(value)}` : `Show only ${name}: ${displayText(value)}`;
        button.title = label;
        button.setAttribute('aria-label', label);
        button.dataset.field = name;
        button.dataset.value = displayText(value);
        if (exclude) button.dataset.exclude = 'true';
        filters.append(button);
      }
      row.append(filters);
    }
    list.append(row);
  }
  return list;
}
