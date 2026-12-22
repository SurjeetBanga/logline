import type { SpanDetail, TraceHotspot, TraceLog, TraceRow, TraceView } from '../../core/otel/traces';
import type { Elements } from '../dom';
import { create, cell } from '../dom';
import { icon } from './details';
import { formatDuration, spanDetails, type SpanAnswer } from './span-details';
import type { EventScope } from '../event-scope';
import type { WebviewApi } from '../types';

export { formatDuration };

const REFRESH_MS = 5000;

/**
 * How an open request shows: its spans with their logs interleaved, its spans as wide as the time they took, its logs
 * alone in time order, or beside another trace.
 */
export type TraceMode = 'waterfall' | 'flame' | 'timeline' | 'compare';
export const TRACE_MODES: readonly TraceMode[] = ['waterfall', 'flame', 'timeline', 'compare'];

/** A view of an open trace drawn by a module of its own, which asks the host for what it shows. */
export interface TracePane {
  show(traceId: string): void;
  hide(): void;
  /** Asks again, once the trace has changed. */
  refresh(): void;
}

const shortId = (id: string) => (id.length > 12 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id);

/**
 * One request in the inspector beside the Requests list: a trace's waterfall, spans across services with their
 * logs interleaved, or a log timeline, the logs of a trace or of a request id in time order with their offsets. Its
 * flame graph and its comparison with another trace are panes of their own.
 */
export function createTraceView(
  elements: Elements,
  api: WebviewApi,
  scope: EventScope,
  actions: {
    showContext(id: number): void;
    applyQuery(query: string): void;
    openAiCall(traceId: string, spanId: string): void;
    /** Shows the waterfall of a trace in the inspector, under a title; `key` names it in the Requests list. */
    inspect(title: string, key: string): void;
    /** Whether the inspector shows a trace. */
    inspecting(): boolean;
    flame: TracePane & {
      /** Shows a span as open, with what the host said of it, and whether the waterfall has a row for it. */
      mark(spanId: string | undefined, detail: SpanAnswer, inWaterfall: boolean): void;
    };
    compare: TracePane;
    /** The view chosen last, which the next trace opens in. */
    remembered: { mode?: TraceMode; choose(mode: TraceMode): void };
  },
) {
  let current: string | undefined;
  /** What `current` is: a trace id, or a request id whose logs make a timeline. */
  let by: 'requestId' | undefined;
  /** The view drawn by a pane now, and of which trace. */
  let paned: string | undefined;
  /** What the retained spans and logs were when the host last described them; a change means the waterfall is behind. */
  let basis: string | undefined;
  let pending = false;
  let loadedAt = -Infinity;
  let refresh: ReturnType<typeof setTimeout> | undefined;
  /** What the rows on screen were drawn from, so an unchanged trace is not drawn again. */
  let shown: string | undefined;
  /** The trace on screen, drawn again when a span opens or closes. */
  let trace: TraceView | undefined;
  /** The span whose details show under its row, and what the host said of it: nothing yet, the span, or that it is gone. */
  let selected: string | undefined;
  let detail: SpanAnswer = 'loading';
  /** A span to bring into view once its trace arrives. */
  let sought: string | undefined;

  function load() {
    if (!current) return;
    pending = true;
    loadedAt = Date.now();
    api.postMessage({ type: 'trace', traceId: current, ...(by ? { by } : {}) });
  }

  /**
   * Opens a trace: its waterfall, or its log timeline when it has no spans; or with `kind`, the log timeline of the
   * logs that share a request id. `name` is what it served.
   */
  function show(traceId: string, name?: string, kind?: 'requestId') {
    const id = kind ? traceId : traceId.toLowerCase();
    const what = kind ? 'request' : 'trace';
    current = id;
    by = kind;
    sought = undefined;
    shown = undefined;
    trace = undefined;
    selected = undefined;
    elements.traceStatus.textContent = 'Loading…';
    elements.traceRows.replaceChildren();
    elements.traceHotspots.hidden = true;
    elements.traceFilter.textContent = `Show this ${what}’s logs`;
    elements.traceFilter.title = `Show every retained event with this ${what} id`;
    elements.traceCopyId.hidden = !!kind;
    modes();
    actions.inspect(`${name ? `${name} · ` : kind ? 'Request ' : 'Trace '}${shortId(id)}`, kind ? `request:${id}` : id);
    load();
  }

  /** Opens a trace at one of its spans, in a view that shows it. */
  function showSpan(traceId: string, spanId: string, name?: string) {
    const { mode = 'waterfall' } = actions.remembered;
    if (mode !== 'waterfall' && mode !== 'flame') actions.remembered.choose('waterfall');
    show(traceId, name);
    sought = spanId;
    select(spanId);
  }

  /** The view shown: the one chosen last, and for a request without spans its timeline. */
  const mode = (): TraceMode =>
    by || (trace && !trace.spans.length) ? 'timeline' : (actions.remembered.mode ?? 'waterfall');

  const buttons = [
    [elements.traceWaterfall, 'waterfall'],
    [elements.traceFlameGraph, 'flame'],
    [elements.traceTimeline, 'timeline'],
    [elements.traceCompareWith, 'compare'],
  ] as const;

  /** The switch between views, and the parts of the page the shown one uses. */
  function modes() {
    const shownMode = mode();
    const spanless = !!by || (!!trace && !trace.spans.length);
    elements.traceWaterfall.disabled = !!trace && spanless;
    // What a request known only from its logs has nothing to show in is not offered.
    elements.traceFlameGraph.hidden = elements.traceCompareWith.hidden = spanless;
    for (const [button, value] of buttons) button.ariaPressed = String(value === shownMode);
    // A timeline's rows are logs, and its last column how long after the request began each came.
    const timeline = shownMode === 'timeline';
    const heads = elements.traceView.querySelectorAll('th');
    if (heads[3]) {
      heads[0].textContent = timeline ? 'Log' : 'Operation';
      heads[3].textContent = timeline ? 'After start' : 'Duration';
    }
    elements.traceTable.hidden = shownMode === 'flame' || shownMode === 'compare';
    elements.traceStatus.hidden = shownMode === 'compare';
    if (elements.traceTable.hidden) elements.traceHotspots.hidden = true;
    const next = elements.traceTable.hidden && current ? `${shownMode}:${current}` : undefined;
    if (next === paned) return;
    paned = next;
    for (const name of ['flame', 'compare'] as const)
      if (next && name === shownMode) actions[name].show(current!);
      else actions[name].hide();
  }

  function choose(next: TraceMode) {
    if (mode() === next) return;
    actions.remembered.choose(next);
    modes();
    draw();
  }
  for (const [button, next] of buttons) scope.click(button, () => !button.disabled && choose(next));

  /** Follows the retained spans and logs: an open trace loads again once they change, as its later spans arrive. */
  function update(next: string) {
    const changed = basis !== undefined && next !== basis;
    basis = next;
    if (!changed || !current || refresh) return;
    refresh = setTimeout(
      () => {
        refresh = undefined;
        if (actions.inspecting() && !pending) load();
      },
      Math.max(0, loadedAt + REFRESH_MS - Date.now()),
    );
  }

  /** The host could not read the trace: say so in place of a waterfall that would never load. */
  function fail(traceId: string | undefined, message: string) {
    if (!actions.inspecting() || traceId !== current) return;
    pending = false;
    shown = undefined;
    elements.traceStatus.hidden = false;
    elements.traceStatus.textContent = `Could not load this trace: ${message}`;
  }

  scope.track(() => clearTimeout(refresh));

  /** Forgets the trace when the inspector closes, so a late reply for it is ignored. */
  function hide() {
    current = undefined;
    shown = undefined;
    trace = undefined;
    selected = undefined;
    pending = false;
    clearTimeout(refresh);
    refresh = undefined;
    elements.traceRows.replaceChildren();
    elements.traceHotspotList.replaceChildren();
    elements.traceHotspots.hidden = true;
    paned = undefined;
    actions.flame.hide();
    actions.compare.hide();
  }

  // A hotspot leads to the first span of its operation in the waterfall.
  scope.click(elements.traceHotspotList, (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('.trace-hotspot');
    const span =
      button &&
      trace?.spans.find((span) => span.service === button.dataset.service && span.name === button.dataset.name);
    if (!span) return;
    // The span opens too, so what took the time can be read where the hotspot leads.
    if (selected !== span.spanId) select(span.spanId);
    reveal(span.spanId);
  });
  /** Brings a span's row into view and points it out. */
  function reveal(spanId: string) {
    const row = spanRows().find((row) => row.dataset.spanId === spanId);
    if (!row) return;
    row.scrollIntoView({ block: 'center' });
    row.classList.remove('trace-flash');
    void row.offsetWidth; // restart the animation when the same hotspot is chosen again
    row.classList.add('trace-flash');
  }
  scope.click(elements.traceFilter, () => {
    if (!current) return;
    actions.applyQuery(by ? `requestId:${JSON.stringify(current)}` : `traceId:${current}`);
  });
  scope.click(elements.traceRows, (event) => {
    const chip = (event.target as HTMLElement).closest<HTMLElement>('.trace-genai');
    if (chip?.dataset.spanId && current) {
      actions.openAiCall(current, chip.dataset.spanId);
      return;
    }
    const button = (event.target as HTMLElement).closest<HTMLElement>('.trace-log-button');
    if (button) {
      actions.showContext(Number(button.dataset.id));
      return;
    }
    if (spanAction(event)) return;
    // Text in a span's details can be selected and copied without closing them.
    if ((event.target as HTMLElement).closest('.trace-detail')) return;
    const row = (event.target as HTMLElement).closest<HTMLElement>('.trace-span');
    if (row?.dataset.spanId) toggle(row.dataset.spanId);
  });
  /** Runs a button of the open span's details; whether the click was on one. */
  function spanAction(event: Event): boolean {
    const action = (event.target as HTMLElement).closest<HTMLElement>('[data-span-action]')?.dataset.spanAction;
    if (!action || !current || !selected) return false;
    if (action === 'logs') actions.applyQuery(`traceId:${current} spanId:${selected}`);
    else if (action === 'waterfall') {
      const spanId = selected;
      choose('waterfall');
      reveal(spanId);
      spanRows()
        .find((row) => row.dataset.spanId === spanId)
        ?.focus({ preventScroll: true });
    } else api.postMessage({ type: 'copySpan', traceId: current, spanId: selected, whole: action === 'copy' });
    return true;
  }
  scope.click(elements.traceFlame, spanAction);
  scope.click(elements.traceCopyId, () => {
    if (current) api.postMessage({ type: 'copySpan', traceId: current });
  });
  // One span row is a tab stop; the arrow keys move between them and Enter or Space opens one.
  scope.listen(elements.traceRows, 'keydown', (event) => {
    const key = (event as KeyboardEvent).key;
    const row = event.target as HTMLElement;
    if (!row.classList?.contains('trace-span')) return;
    if (key === 'Enter' || key === ' ') {
      event.preventDefault();
      if (row.dataset.spanId) toggle(row.dataset.spanId);
      return;
    }
    const rows = spanRows();
    const index = rows.indexOf(row);
    const next =
      key === 'ArrowDown'
        ? rows[index + 1]
        : key === 'ArrowUp'
          ? rows[index - 1]
          : key === 'Home'
            ? rows[0]
            : key === 'End'
              ? rows.at(-1)
              : undefined;
    if (!next) return;
    event.preventDefault();
    row.tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  });

  const spanRows = () => [...elements.traceRows.querySelectorAll<HTMLElement>('.trace-span')];

  /** Opens a span's details under its row, asking the host for all of its attributes and events. */
  function select(spanId: string | undefined) {
    selected = spanId;
    detail = 'loading';
    if (spanId && current) api.postMessage({ type: 'span', traceId: current, spanId });
    draw(spanId);
  }

  /** Opens a span, or closes the one that is open. */
  function toggle(spanId: string) {
    const reopen = spanId !== selected;
    select(reopen ? spanId : undefined);
    if (!reopen)
      spanRows()
        .find((row) => row.dataset.spanId === spanId)
        ?.focus();
  }

  function receiveSpan(message: { traceId: string; spanId: string; detail?: SpanDetail }) {
    if (!actions.inspecting() || message.traceId !== current || message.spanId !== selected) return;
    detail = message.detail ?? 'missing';
    draw();
  }

  /** The host could not read the span: say so where its details would be. */
  function failSpan(traceId: string | undefined, spanId: string | undefined, message: string) {
    if (!actions.inspecting() || traceId !== current || spanId !== selected) return;
    detail = { error: message };
    draw();
  }

  function receive(next: TraceView, kind?: 'requestId') {
    if (!actions.inspecting() || next.traceId !== current || kind !== by) return;
    pending = false;
    // Most refreshes find the trace as it was; leaving the rows alone keeps tooltips, focus, and scroll steady.
    const signature = `${next.traceId}:${next.spans.length}:${next.omitted}:${next.errors}:${next.durationMs}:${next.logs.length}:${next.logs.at(-1)?.id ?? ''}:${next.logsLimited ?? ''}`;
    if (signature === shown) return;
    shown = signature;
    // A pane asked for its part when it was shown; it asks again for a trace that has changed since.
    const changed = !!trace;
    trace = next;
    // A span that has left the trace, as the oldest do when the store is full, takes its details with it.
    if (selected && mode() !== 'flame' && !next.spans.some((span) => span.spanId === selected)) selected = undefined;
    const before = paned;
    modes();
    draw();
    if (changed && paned && paned === before) actions[mode() === 'flame' ? 'flame' : 'compare'].refresh();
    if (sought && !paned) reveal(sought);
    sought = undefined;
  }

  /** Draws the trace; `focus` names a span row to focus, and otherwise the row holding focus keeps it. */
  function draw(focus?: string) {
    if (!trace) return;
    const held = (document.activeElement as HTMLElement | null)?.closest?.<HTMLElement>('.trace-span');
    const focusId = focus ?? (held && elements.traceRows.contains(held) ? held.dataset.spanId : undefined);
    const shownMode = mode();
    elements.traceStatus.textContent = summary(trace, by, shownMode);
    if (shownMode === 'compare') return;
    if (shownMode === 'flame') {
      const inWaterfall = trace.spans.some((span) => span.spanId === selected);
      return actions.flame.mark(selected, detail, inWaterfall);
    }
    if (shownMode === 'timeline') {
      elements.traceHotspots.hidden = true;
      elements.traceRows.replaceChildren(...timelineRows(trace));
      return;
    }
    // With one span, self time says nothing the waterfall does not.
    const shownHotspots = trace.spans.length + trace.omitted > 1 ? trace.hotspots : [];
    const top = shownHotspots[0]?.selfMs ?? 0;
    elements.traceHotspotList.replaceChildren(...shownHotspots.map((hotspot) => hotspotItem(hotspot, top)));
    elements.traceHotspots.hidden = !shownHotspots.length;
    const total = Math.max(trace.durationMs, 0.001);
    const logsBySpan = new Map<string, TraceLog[]>();
    const unattached: TraceLog[] = [];
    const omittedSpans: TraceLog[] = [];
    const spanIds = new Set(trace.spans.map((span) => span.spanId));
    for (const log of trace.logs) {
      if (log.spanId && spanIds.has(log.spanId))
        logsBySpan.set(log.spanId, [...(logsBySpan.get(log.spanId) ?? []), log]);
      else if (log.spanOmitted) omittedSpans.push(log);
      else unattached.push(log);
    }
    const rows: HTMLTableRowElement[] = [];
    // The open span is the tab stop, and otherwise the first.
    const tabStop = selected && spanIds.has(selected) ? selected : trace.spans[0]?.spanId;
    for (const span of trace.spans) {
      const row = spanRow(span, total);
      row.tabIndex = span.spanId === tabStop ? 0 : -1;
      row.ariaExpanded = String(span.spanId === selected);
      if (span.spanId === selected) row.classList.add('selected');
      rows.push(row);
      if (span.spanId === selected) rows.push(detailRow(span, detail));
      for (const log of logsBySpan.get(span.spanId) ?? []) rows.push(logRow(log, total, span.depth + 1));
    }
    const section = (title: string, logs: TraceLog[]) => {
      if (!logs.length) return;
      if (trace!.spans.length) {
        const heading = create('tr', 'trace-section');
        const label = cell(title);
        label.colSpan = 5;
        heading.append(label);
        rows.push(heading);
      }
      for (const log of logs) rows.push(logRow(log, total, 0));
    };
    section('Logs of spans not shown', omittedSpans);
    section('Logs not linked to a received span', unattached);
    elements.traceRows.replaceChildren(...rows);
    if (focusId) rows.find((row) => row.dataset.spanId === focusId)?.focus();
  }

  return {
    show,
    showSpan,
    /** Opens a span's details, or with none closes them, as choosing a frame of the flame graph does. */
    select,
    showRequest: (requestId: string, name?: string) => show(requestId, name, 'requestId'),
    hide,
    update,
    fail,
    receive,
    receiveSpan,
    failSpan,
    get open() {
      return actions.inspecting();
    },
  };
}

/** A request's logs in time order, each with its offset from the first; a log without a time comes last. */
function timelineRows(trace: TraceView): HTMLTableRowElement[] {
  const total = Math.max(trace.durationMs, 0.001);
  return [...trace.logs]
    .sort((a, b) => (a.offsetMs ?? Infinity) - (b.offsetMs ?? Infinity) || a.id - b.id)
    .map((log) => logRow(log, total, 0));
}

function summary(trace: TraceView, by: 'requestId' | undefined, mode: TraceMode): string {
  const limited = trace.logsLimited ? ` · Newest ${trace.logs.length} logs shown` : '';
  const what = by ? 'request' : 'trace';
  if (!trace.spans.length && !trace.logs.length) {
    return by
      ? 'No retained logs have this request id.'
      : 'No spans or retained logs have this trace id. Choose Receive OpenTelemetry in Add logs, or turn the receiver on from the status icon, to collect spans from instrumented apps.';
  }
  if (!trace.spans.length) {
    return `${trace.logs.length} retained log${trace.logs.length === 1 ? '' : 's'} with this ${what} id over ${formatDuration(trace.durationMs)}.${by ? '' : ' No spans were received for it.'}${trace.logsLimited ? ` Newest ${trace.logs.length} logs shown.` : ''}`;
  }
  const spans = trace.spans.length + trace.omitted;
  const parts = [
    `${trace.services.length} service${trace.services.length === 1 ? '' : 's'}`,
    `${spans} span${spans === 1 ? '' : 's'}`,
    formatDuration(trace.durationMs),
    trace.errors ? `${trace.errors} error${trace.errors === 1 ? '' : 's'}` : 'no errors',
    `${trace.logs.length} log${trace.logs.length === 1 ? '' : 's'}`,
  ];
  return `${parts.join(' · ')}${mode === 'waterfall' ? ' · Highlighted spans are the critical path' : ''}${trace.omitted && mode !== 'flame' ? ` · First ${trace.spans.length} spans shown` : ''}${limited}`;
}

function hotspotItem(hotspot: TraceHotspot, top: number): HTMLLIElement {
  const item = create('li');
  const button = create('button', `trace-hotspot${hotspot.errors ? ' trace-hotspot-error' : ''}`);
  button.dataset.service = hotspot.service;
  button.dataset.name = hotspot.name;
  const percent = Math.round(hotspot.share * 100);
  const calls = hotspot.count > 1 ? ` across ${hotspot.count} spans` : '';
  button.title =
    `${hotspot.name} in ${hotspot.service} spent ${formatDuration(hotspot.selfMs)} itself${calls}, ${percent}% of all self time` +
    `${hotspot.errors ? `. ${hotspot.errors} failed` : ''}. Show in waterfall.`;
  const name = create('span', 'trace-hotspot-name');
  const service = create(
    'span',
    'trace-hotspot-service',
    ` · ${hotspot.service}${hotspot.count > 1 ? ` · ×${hotspot.count}` : ''}`,
  );
  name.append(document.createTextNode(`${hotspot.errors ? '⚠ ' : ''}${hotspot.name}`), service);
  const track = create('span', 'trace-track');
  const bar = create('span', 'trace-bar');
  bar.style.width = `${Math.max(1, (hotspot.selfMs / Math.max(top, 0.001)) * 100)}%`;
  track.append(bar);
  const time = create('span', 'trace-hotspot-time', `${formatDuration(hotspot.selfMs)} · ${percent}%`);
  button.append(name, track, time);
  item.append(button);
  return item;
}

function timeline(
  offset: number,
  duration: number | undefined,
  total: number,
  className: string,
): HTMLTableCellElement {
  const container = cell('', 'trace-timeline');
  const track = create('div', 'trace-track');
  const mark = create('div', className);
  // Positions are set through the CSSOM, which the webview's style policy allows.
  mark.style.left = `${Math.min(100, Math.max(0, (offset / total) * 100))}%`;
  if (duration !== undefined) mark.style.width = `${Math.max(0.4, Math.min(100, (duration / total) * 100))}%`;
  track.append(mark);
  container.append(track);
  return container;
}

function spanRow(span: TraceRow, total: number): HTMLTableRowElement {
  const row = create('tr', `trace-span${span.error ? ' trace-error' : ''}${span.critical ? ' trace-critical' : ''}`);
  row.dataset.service = span.service;
  row.dataset.name = span.name;
  row.dataset.spanId = span.spanId;
  const name = cell('', 'trace-name');
  const label = create('span', 'trace-indent');
  label.style.paddingInlineStart = `${Math.min(span.depth, 24) * 14}px`;
  label.textContent = `${span.error ? '⚠ ' : ''}${span.name}`;
  name.append(label);
  // A GenAI span opens its conversation from a chip marked with the AI calls icon. The chip adds what the
  // row leaves out: the model or tool when the name does not say it, a call's tokens, and an agent run's
  // model calls; a tool run's chip is the icon alone.
  if (span.genAi) {
    const content = create('div', 'trace-name-content');
    const chip = create('button', 'trace-genai');
    chip.dataset.spanId = span.spanId;
    const { label: subjectLabel, modelCalls } = span.genAi;
    const subject = subjectLabel.replace(/^tool · /, '');
    const details = [
      modelCalls && `${modelCalls.calls} ${modelCalls.calls === 1 ? 'call' : 'calls'}`,
      tokenUsage(modelCalls ?? span.genAi),
    ].filter((fact): fact is string => !!fact);
    const facts = [...(span.name.includes(subject) ? [] : [subjectLabel]), ...details];
    const text = create('span', 'trace-genai-text', facts.join(' · '));
    chip.append(icon('aiCall'), ...(facts.length ? [text] : []));
    if (!facts.length) chip.classList.add('icon-only');
    chip.ariaLabel = `Open ${subjectLabel} in AI calls`;
    chip.title = `${[subjectLabel, ...details].join(', ')}. Open this call in AI calls.`;
    content.append(label, chip);
    name.replaceChildren(content);
  }
  // The name is often cut to fit; the rest of the span is in its details, a click away.
  name.title = `${span.name} (${span.kind}). Show this span's attributes and events.`;
  const bar = timeline(span.offsetMs, span.durationMs, total, 'trace-bar');
  bar.ariaLabel = `Starts at +${formatDuration(span.offsetMs)}`;
  row.append(
    name,
    cell(span.service, 'trace-service'),
    bar,
    cell(formatDuration(span.durationMs), 'trace-duration'),
    cell(formatDuration(span.selfMs), 'trace-duration trace-self'),
  );
  return row;
}

/** A span's details, in a row under its own: what the waterfall has no room for. */
function detailRow(span: TraceRow, detail: SpanAnswer): HTMLTableRowElement {
  const row = create('tr', 'trace-detail');
  const content = cell('', 'trace-detail-cell');
  content.colSpan = 5;
  content.append(...spanDetails(span, detail));
  row.append(content);
  return row;
}

const tokenFormat = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const compactTokens = (value: number | undefined) => (value === undefined ? '–' : tokenFormat.format(value));

/** `1.2K → 86 tok`; a call that failed before answering has input tokens only. */
function tokenUsage({ inputTokens, outputTokens }: { inputTokens?: number; outputTokens?: number }): string {
  if (inputTokens !== undefined && outputTokens !== undefined)
    return `${compactTokens(inputTokens)} → ${compactTokens(outputTokens)} tok`;
  if (inputTokens !== undefined) return `${compactTokens(inputTokens)} tok in`;
  if (outputTokens !== undefined) return `${compactTokens(outputTokens)} tok out`;
  return '';
}

function logRow(log: TraceLog, total: number, depth: number): HTMLTableRowElement {
  const row = create('tr', 'trace-log');
  const name = cell('', 'trace-name');
  const button = create('button', 'trace-log-button');
  button.dataset.id = String(log.id);
  const indent = Math.min(depth, 24) * 14;
  button.style.marginInlineStart = `${indent}px`;
  // The message is cut to what is left of the cell after its indent, so the button never runs past it.
  button.style.maxWidth = `calc(100% - ${indent}px)`;
  button.title = 'Show surrounding logs';
  const level = create('span', `level ${log.level}`, log.level);
  button.append(level, document.createTextNode(` ${log.message}`));
  name.append(button);
  row.append(
    name,
    cell(log.server ?? '', 'trace-service'),
    timeline(log.offsetMs ?? 0, undefined, total, 'trace-log-mark'),
    cell(
      log.offsetMs === undefined ? '' : `${log.offsetMs < 0 ? '−' : '+'}${formatDuration(Math.abs(log.offsetMs))}`,
      'trace-duration',
    ),
    cell('', 'trace-self'),
  );
  return row;
}
