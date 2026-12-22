import { plural } from '../../core/counts';
import type {
  CompareCandidates,
  ComparedCause,
  ComparedRow,
  ComparedSide,
  TraceComparison,
} from '../../core/otel/trace-compare';
import type { RequestEntry } from '../../core/request-list';
import type { Elements } from '../dom';
import { cell, create } from '../dom';
import type { EventScope } from '../event-scope';
import type { WebviewApi } from '../types';
import { formatDuration } from './span-details';

type Candidate = CompareCandidates['candidates'][number];
type Reason = Candidate['reasons'][number];

/** The reasons that get a button of their own; the others are first in the list of other traces. */
const SUGGESTED: Partial<Record<Reason, string>> = { median: 'Median', fastest: 'Fastest', slowest: 'Slowest' };
const LISTED: Partial<Record<Reason, string>> = { previous: 'Previous', noErrors: 'Newest without errors' };
const MAX_OTHERS = 50;
/** A change below this part of the longer trace is one that repeated runs show too. */
const SMALL = 0.01;

const signed = (ms: number) => `${ms < 0 ? '−' : '+'}${formatDuration(Math.abs(ms))}`;
const failures = (errors: number) => (errors ? plural(errors, 'error') : '');

/** `Median and fastest`: why a trace is suggested. */
function reasonsOf({ reasons }: Candidate, names: Partial<Record<Reason, string>>): string {
  const named = reasons.map((reason) => names[reason]).filter((name): name is string => !!name);
  return named.map((name, index) => (index ? name.toLowerCase() : name)).join(' and ');
}

/** What changed in one cause, in the words of the table. */
export function describeCause(cause: ComparedCause, row: ComparedRow | undefined): string {
  const { kind, countA, countB } = cause;
  if (kind === 'gap') return 'time in which no span ran';
  if (kind === 'added') return `only in this trace, ${plural(countB, 'call')}`;
  if (kind === 'removed') return `not in this trace, ${plural(countA, 'call')} in the other`;
  if (kind === 'moreCalls' || kind === 'fewerCalls') return `${plural(countA, 'call')}, now ${countB.toLocaleString()}`;
  const { a, b } = row ?? {};
  if (!a || !b) return kind;
  const times = countB > 1 ? ` in ${plural(countB, 'call')}` : '';
  return a.selfMs === a.durationMs && b.selfMs === b.durationMs
    ? `${formatDuration(a.durationMs)}, now ${formatDuration(b.durationMs)}${times}`
    : `its own work, ${formatDuration(a.selfMs)}, now ${formatDuration(b.selfMs)}${times}`;
}

/** Which rows to show at first: those that changed, and the ones above them. */
export function changedRows({ rows, a, b }: TraceComparison): { shown: Set<ComparedRow>; exact: boolean } {
  const small = Math.max(a.durationMs, b.durationMs) * SMALL;
  const shown = new Set<ComparedRow>();
  const above: ComparedRow[] = [];
  for (const row of rows) {
    above.length = row.depth;
    above[row.depth] = row;
    const changed =
      row.in !== 'both' ||
      row.a?.count !== row.b?.count ||
      row.a?.errors !== row.b?.errors ||
      Math.abs(row.durationDeltaMs) > small ||
      Math.abs(row.selfDeltaMs) > small;
    // An ancestor left out for lack of room leaves a hole.
    if (changed) for (const ancestor of above) if (ancestor) shown.add(ancestor);
  }
  const exact = rows.every((row) => shown.has(row) || (!row.durationDeltaMs && !row.selfDeltaMs));
  return { shown, exact };
}

/**
 * An open trace beside another of the same operation: suggested ones to compare it with, the difference in total time,
 * what explains it, and the operations that changed.
 */
export function createTraceCompare(
  elements: Elements,
  api: WebviewApi,
  scope: EventScope,
  actions: {
    formatTime(ms: number): string;
    /** Requests that can be compared with, newest first. */
    others(): readonly RequestEntry[];
    /** Asks for the newest of them; `othersChanged` follows. */
    loadOthers(): void;
  },
) {
  /** The trace being explained, and the one it is compared with. */
  let subject: string | undefined;
  let other: string | undefined;
  let suggested: CompareCandidates | undefined;
  let comparison: TraceComparison | undefined;
  let shown: string | undefined;
  let choosing = false;
  let showAll = false;

  const container = elements.traceCompare;
  const choices = create('div', 'compare-with');
  const list = create('ul', 'compare-others');
  list.ariaLabel = 'Other traces to compare with';
  const message = create('p', 'view-status');
  message.role = 'status';
  const result = create('div', 'compare-result');
  container.append(choices, list, message, result);

  function loadCandidates() {
    if (subject) api.postMessage({ type: 'compareCandidates', traceId: subject });
  }
  function load() {
    if (subject && other) api.postMessage({ type: 'compareTraces', a: other, b: subject });
  }

  function show(traceId: string) {
    clear();
    subject = traceId;
    container.hidden = false;
    say('Loading…');
    renderChoices();
    loadCandidates();
  }

  function say(text: string) {
    message.textContent = text;
    message.hidden = !text;
  }

  function clear() {
    subject = other = suggested = comparison = shown = undefined;
    choosing = showAll = false;
    result.replaceChildren();
  }

  function hide() {
    clear();
    container.hidden = true;
    choices.replaceChildren();
    list.replaceChildren();
  }

  function refresh() {
    loadCandidates();
    load();
  }

  function receiveCandidates(next: CompareCandidates) {
    if (!subject || next.traceId !== subject) return;
    suggested = next;
    if (!other) {
      const first = next.candidates.find(({ reasons }) => reasons.includes('median')) ?? next.candidates[0];
      if (first) choose(first.traceId);
      else {
        say('No other trace of this operation is retained. Choose another trace to compare it with.');
        openOthers(true);
      }
    }
    renderChoices();
  }

  function receive(next: TraceComparison) {
    if (!subject || next.b.traceId !== subject || next.a.traceId !== other) return;
    const signature = JSON.stringify(next);
    if (signature === shown) return;
    shown = signature;
    comparison = next;
    say('');
    draw();
  }

  /** The host could not suggest traces, or compare two. */
  function fail(traceId: string | undefined, text: string) {
    if (!subject || traceId !== subject) return;
    shown = undefined;
    result.replaceChildren();
    say(`Could not compare: ${text}`);
  }

  function choose(traceId: string) {
    other = traceId;
    comparison = shown = undefined;
    showAll = false;
    result.replaceChildren();
    say('Loading…');
    load();
  }

  function openOthers(open: boolean) {
    choosing = open;
    if (open) actions.loadOthers();
  }

  function renderChoices() {
    const focused = document.activeElement as HTMLElement | null;
    const held = focused && container.contains(focused) ? focused.dataset.compare : undefined;
    const buttons: HTMLElement[] = [];
    const add = (key: string, label: string, title: string, pressed: boolean) => {
      const button = create('button', '', label);
      button.dataset.compare = key;
      button.title = title;
      button.ariaPressed = String(pressed);
      buttons.push(button);
      return button;
    };
    let named = false;
    for (const candidate of suggested?.candidates ?? []) {
      const reasons = reasonsOf(candidate, SUGGESTED);
      if (!reasons) continue;
      named ||= candidate.traceId === other;
      add(
        candidate.traceId,
        [reasons, formatDuration(candidate.durationMs), failures(candidate.errors)].filter(Boolean).join(', '),
        `Compare with ${candidate.startMs === undefined ? candidate.traceId : `the trace of ${actions.formatTime(candidate.startMs)}`}`,
        candidate.traceId === other,
      );
    }
    const more = add('', 'Another trace…', 'Choose from the requests listed in the Requests tab', !!other && !named);
    more.className = 'compare-more';
    more.ariaExpanded = String(choosing);
    choices.replaceChildren(create('span', 'compare-label', 'Compare with'), ...buttons);
    list.hidden = !choosing;
    const entries = choosing ? otherTraces() : [];
    list.replaceChildren(
      ...entries.map(({ traceId, text }) => {
        const item = create('li');
        const button = create('button', 'link-button', text);
        button.dataset.compare = traceId;
        if (traceId === other) button.ariaCurrent = 'true';
        item.append(button);
        return item;
      }),
    );
    if (choosing && !entries.length)
      list.append(create('li', 'compare-none', 'No other request with spans is listed.'));
    if (held !== undefined)
      [...buttons, ...list.querySelectorAll<HTMLElement>('.link-button')]
        .find((button) => button.dataset.compare === held)
        ?.focus();
  }

  /** The other suggestions, and then the listed requests with spans, those of the same operation first. */
  function otherTraces(): { traceId: string; text: string }[] {
    const requests = actions.others().filter(({ traceId, spans }) => traceId && spans && traceId !== subject);
    const own = suggested?.name;
    const found = new Map<string, string>();
    for (const candidate of suggested?.candidates ?? []) {
      const reasons = reasonsOf(candidate, LISTED);
      if (reasons) found.set(candidate.traceId, textOf(reasons, candidate));
    }
    for (const same of [true, false])
      for (const request of requests)
        if ((request.name === own) === same && !found.has(request.traceId!))
          found.set(request.traceId!, textOf(request.name, request));
    return [...found].slice(0, MAX_OTHERS).map(([traceId, text]) => ({ traceId, text }));
  }
  const textOf = (name: string, trace: { startMs?: number; durationMs?: number; errors: number }) =>
    [
      name,
      trace.startMs !== undefined && actions.formatTime(trace.startMs),
      trace.durationMs !== undefined && formatDuration(trace.durationMs),
      failures(trace.errors),
    ]
      .filter(Boolean)
      .join(', ');

  scope.click(container, (event) => {
    const { compare } = (event.target as HTMLElement).closest<HTMLElement>('[data-compare]')?.dataset ?? {};
    if (compare === undefined) return;
    if (!compare) openOthers(!choosing);
    else {
      choosing = false;
      if (compare !== other) choose(compare);
    }
    renderChoices();
    // The list of other traces closes with the one chosen in it, so focus goes to the button that opened it.
    if (compare && !choices.contains(document.activeElement))
      choices.querySelector<HTMLElement>('.compare-more')?.focus();
  });
  scope.listen(container, 'keydown', (event) => {
    if ((event as KeyboardEvent).key !== 'Escape' || !choosing) return;
    event.stopPropagation();
    choosing = false;
    renderChoices();
    choices.querySelector<HTMLElement>('.compare-more')?.focus();
  });

  function draw() {
    if (!comparison) return;
    const { a, b, durationDeltaMs, common, omitted } = comparison;
    const parts: HTMLElement[] = [];
    if (common.note) parts.push(create('p', 'compare-note', common.note));
    if (a.spans && b.spans) {
      const total = create('p', 'compare-total');
      const small = Math.abs(durationDeltaMs) < 0.005;
      total.append(
        create(
          'strong',
          '',
          small
            ? 'The same time'
            : `${formatDuration(Math.abs(durationDeltaMs))} ${durationDeltaMs > 0 ? 'slower' : 'faster'}`,
        ),
        create('span', 'compare-dim', ` ${formatDuration(b.durationMs)} against ${formatDuration(a.durationMs)}`),
      );
      parts.push(total);
      const causes = causeList(comparison);
      if (causes) parts.push(causes);
      parts.push(...rowTable(comparison));
      const left = [
        omitted.rows && plural(omitted.rows, 'operation'),
        omitted.spans && `${plural(omitted.spans, 'span')} not read`,
      ].filter(Boolean);
      if (left.length)
        parts.push(create('p', 'flame-notes', `Left out, because the traces are large: ${left.join(', ')}.`));
    }
    // A newer answer redraws an open comparison, which must not take the keyboard's place in it away.
    const held = document.activeElement?.closest?.<HTMLElement>('.compare-scroll, .link-button');
    const place = held && result.contains(held) ? `.${held.className}` : '';
    result.replaceChildren(...parts);
    if (place) result.querySelectorAll<HTMLElement>(place)[0]?.focus();
  }

  function rowTable(compared: TraceComparison): HTMLElement[] {
    const { shown: changed, exact } = changedRows(compared);
    const rows = showAll ? compared.rows : compared.rows.filter((row) => changed.has(row));
    const same = compared.rows.length - changed.size;
    const parts: HTMLElement[] = [];
    if (rows.length) {
      const table = create('table', 'span-table');
      table.ariaLabel = 'Operations in both traces';
      const head = create('tr');
      for (const title of ['Operation', 'Compared with', 'This trace', 'Difference']) {
        const heading = create('th', '', title);
        heading.scope = 'col';
        head.append(heading);
      }
      const thead = create('thead');
      thead.append(head);
      const body = create('tbody');
      body.append(...rows.map(comparedRow));
      table.append(thead, body);
      const box = create('div', 'compare-scroll');
      // A narrow inspector scrolls the table sideways, which the keyboard can do once it has the focus.
      box.role = 'group';
      box.ariaLabel = 'Operations in both traces';
      box.tabIndex = 0;
      box.append(table);
      parts.push(box);
    }
    if (same) {
      const what = exact ? plural(same, 'unchanged operation') : `${plural(same, 'operation')} with little change`;
      const toggle = create('button', 'link-button', `${showAll ? 'Hide' : 'Show'} ${what}`);
      toggle.ariaExpanded = String(showAll);
      scope.click(toggle, () => {
        showAll = !showAll;
        draw();
      });
      parts.push(toggle);
    }
    return parts;
  }

  return { show, hide, refresh, receiveCandidates, receive, fail, othersChanged: () => choosing && renderChoices() };
}

function causeList({ causes, rows, otherMs }: TraceComparison): HTMLElement | undefined {
  if (!causes.length) return undefined;
  const list = create('ol', 'compare-causes');
  list.ariaLabel = 'What explains the difference, the largest first';
  const most = Math.max(...causes.map((cause) => Math.abs(cause.deltaMs)));
  const add = (deltaMs: number, name: string, text: string) => {
    const item = create('li');
    const track = create('span', 'compare-bar');
    const bar = create('span', deltaMs < 0 ? 'faster' : '');
    bar.style.width = `${Math.min(100, (Math.abs(deltaMs) / most) * 100)}%`;
    track.append(bar);
    const what = create('span', 'compare-cause');
    if (name) what.append(create('span', 'compare-name', name), document.createTextNode(' '));
    what.append(create('span', 'compare-dim', text));
    item.append(create('span', 'compare-delta', signed(deltaMs)), track, what);
    list.append(item);
  };
  for (const cause of causes) {
    const name = cause.name === undefined ? '' : `${cause.service}: ${cause.name}`;
    add(cause.deltaMs, name, describeCause(cause, cause.row === undefined ? undefined : rows[cause.row]));
  }
  if (Math.abs(otherMs) >= most * SMALL) add(otherMs, '', 'everything else');
  return list;
}

function comparedRow(row: ComparedRow): HTMLTableRowElement {
  const item = create('tr');
  const name = create('th');
  name.scope = 'row';
  name.style.paddingInlineStart = `${8 + Math.min(row.depth, 24) * 16}px`;
  name.title = `${row.name} in ${row.service}`;
  name.append(
    create('span', 'compare-name', row.name),
    document.createTextNode(' '),
    create('span', 'compare-dim', row.service),
  );
  item.append(
    name,
    cell(sideText(row.a), 'compare-dim'),
    cell(sideText(row.b)),
    cell(row.durationDeltaMs ? signed(row.durationDeltaMs) : 'None'),
  );
  return item;
}

const sideText = (side: ComparedSide | undefined) =>
  side
    ? `${formatDuration(side.durationMs)}${side.count > 1 ? ` in ${plural(side.count, 'call')}` : ''}${side.errors ? `, ${side.errors.toLocaleString()} failed` : ''}`
    : 'Not called';
