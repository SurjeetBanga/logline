import { plural } from '../../core/counts';
import type { FlameFrame, FlameGraph } from '../../core/otel/flame-graph';
import type { Elements } from '../dom';
import { create } from '../dom';
import type { EventScope } from '../event-scope';
import type { WebviewApi } from '../types';
import { serviceColor } from './service-color';
import { formatDuration, spanDetails, type SpanAction, type SpanAnswer } from './span-details';

/** A row's height with the gap under it. */
const ROW_PX = 25;
/** A frame narrower than this part of the trace has no room for its name. */
const NAMED_WIDTH = 0.05;
/** One narrower than this is a line of color, with no room for a gap beside it. */
const THIN_WIDTH = 0.006;

const IN_WATERFALL: SpanAction = [
  'waterfall',
  'Show in waterfall',
  'Show this span among the spans and logs around it',
];

/** Round times to label along a trace, at most five of them, in ms. */
export function axisTicks(durationMs: number): number[] {
  if (!(durationMs > 0)) return [0];
  const rough = durationMs / 4;
  const unit = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((times) => times * unit).find((candidate) => candidate >= rough) ?? 10 * unit;
  const ticks: number[] = [];
  // Less than a step at the end leaves the last label room.
  for (let count = 0; count * step <= durationMs * 0.94; count++) ticks.push(count * step);
  return ticks;
}

/** What a merged frame stands for, or a frame's own name. */
const nameOf = ({ name, merged }: FlameFrame) =>
  merged ? `${plural(merged.spans, 'short span')}${name ? ` of ${name}` : ''}` : (name ?? '');

/** Everything a frame shows, in words. */
export function describeFrame(frame: FlameFrame): string {
  return [
    `${nameOf(frame)} ${formatDuration(frame.durationMs)}`,
    frame.service,
    `${formatDuration(frame.selfMs)} of it its own`,
    `starts at +${formatDuration(frame.offsetMs)}`,
    frame.merged?.errors ? `${frame.merged.errors.toLocaleString()} failed` : frame.error && 'failed',
    frame.shiftedMs && `moved ${formatDuration(Math.abs(frame.shiftedMs))} to fit inside its caller`,
    frame.orphan && 'its caller was not received',
  ]
    .filter(Boolean)
    .join(', ');
}

/**
 * An open trace as a flame graph: every span a frame under its caller, as wide as the time it took. Choosing a frame
 * opens the details the waterfall shows for the span, below the graph.
 */
export function createFlameGraph(
  elements: Elements,
  api: WebviewApi,
  scope: EventScope,
  actions: {
    /** Opens a span's details, or with none closes them. */
    select(spanId: string | undefined): void;
  },
) {
  let traceId: string | undefined;
  let graph: FlameGraph | undefined;
  let shown: string | undefined;
  /** The frame whose details show: a span's id, or a merged frame, which has none. */
  let selected: string | undefined;
  let merged: FlameFrame | undefined;
  /** What the host said of the open span, and whether the waterfall has a row for it. */
  let answer: { detail: SpanAnswer; inWaterfall: boolean } = { detail: 'loading', inWaterfall: false };

  const message = create('p', 'view-status');
  message.role = 'status';
  const axis = create('div', 'flame-axis');
  axis.ariaHidden = 'true';
  const chart = create('div', 'flame-chart');
  chart.role = 'tree';
  chart.ariaLabel = 'Flame graph: spans under the spans that called them';
  const scroll = create('div', 'flame-scroll');
  scroll.append(axis, chart);
  const legend = create('div', 'flame-legend');
  const notes = create('p', 'flame-notes');
  const details = create('section', 'flame-details');
  details.ariaLabel = 'Chosen span';
  elements.traceFlame.append(message, scroll, legend, notes, details);

  const frames = () => [...chart.querySelectorAll<HTMLElement>('.flame-frame')];
  const frameOf = (element: HTMLElement | undefined) => graph?.frames[Number(element?.dataset.index)];

  function load() {
    if (traceId) api.postMessage({ type: 'flameGraph', traceId });
  }

  function show(id: string) {
    clear();
    traceId = id;
    elements.traceFlame.hidden = false;
    say('Loading…');
    load();
  }

  /** One line in place of the graph, or none. */
  function say(text: string) {
    message.textContent = text;
    message.hidden = !text;
    scroll.hidden = legend.hidden = !!text;
    if (text) notes.hidden = details.hidden = true;
  }

  function clear() {
    traceId = graph = shown = selected = merged = undefined;
    chart.replaceChildren();
    details.replaceChildren();
    details.hidden = true;
  }

  function hide() {
    clear();
    elements.traceFlame.hidden = true;
  }

  function receive(next: FlameGraph) {
    if (!traceId || next.traceId !== traceId) return;
    const signature = JSON.stringify(next);
    if (signature === shown) return;
    shown = signature;
    graph = next;
    // A merged frame has no id to find it by among the new ones.
    if (merged) closeMerged();
    draw();
  }

  function fail(id: string | undefined, text: string) {
    if (!traceId || id !== traceId) return;
    shown = undefined;
    say(`Could not load the flame graph: ${text}`);
  }

  function draw() {
    if (!graph) return;
    if (!graph.frames.length) return say('No spans are retained for this trace.');
    say('');
    const total = graph.durationMs;
    axis.replaceChildren(
      ...axisTicks(total).map((ms) => {
        const tick = create('span', '', ms ? formatDuration(ms) : '0');
        tick.style.left = `${total ? (ms / total) * 100 : 0}%`;
        return tick;
      }),
    );
    const held = document.activeElement as HTMLElement | null;
    const refocus = held && chart.contains(held) ? (held.dataset.spanId ?? '') : undefined;
    chart.style.height = `${graph.rows * ROW_PX}px`;
    const drawn = graph.frames.map(frameElement);
    chart.replaceChildren(...drawn);
    showSelected();
    if (refocus !== undefined) (drawn.find((frame) => frame.dataset.spanId === refocus) ?? drawn[0]).focus();
    legend.replaceChildren(
      ...graph.services.map((service) => {
        const entry = create('span', 'flame-service');
        const dot = create('span', 'service-dot');
        dot.style.background = serviceColor(service);
        entry.append(dot, create('span', '', service));
        return entry;
      }),
    );
    notes.textContent = notesOf(graph);
    notes.hidden = !notes.textContent;
  }

  /** Marks the open frame, which is the tab stop, and otherwise the first. */
  function pick() {
    const drawn = frames();
    const open = drawn.find((element) =>
      merged ? frameOf(element) === merged : selected !== undefined && element.dataset.spanId === selected,
    );
    for (const element of drawn) {
      element.ariaSelected = String(element === open);
      element.tabIndex = element === (open ?? drawn[0]) ? 0 : -1;
    }
    return open;
  }

  /** The host's answer for the open span, or that none is open. */
  function mark(spanId: string | undefined, detail: SpanAnswer, inWaterfall: boolean) {
    answer = { detail, inWaterfall };
    if (spanId) merged = undefined;
    if (!merged) selected = spanId;
    if (graph) showSelected();
  }

  function showSelected() {
    const open = pick();
    if (merged) return;
    const frame = frameOf(open);
    details.hidden = !frame;
    if (!frame) return details.replaceChildren();
    details.replaceChildren(
      create('h3', 'flame-chosen', `${frame.error ? '⚠ ' : ''}${nameOf(frame)}`),
      ...marksOf(frame),
      ...spanDetails(
        { ...frame, service: frame.service ?? '' },
        answer.detail,
        answer.inWaterfall ? [IN_WATERFALL] : [],
      ),
    );
  }

  function closeMerged() {
    merged = undefined;
    details.replaceChildren();
    details.hidden = true;
    pick();
  }

  /** Opens a frame, or closes the one that is open. */
  function toggle(element: HTMLElement) {
    const frame = frameOf(element);
    if (!frame) return;
    if (frame.spanId) {
      const next = frame.spanId === selected ? undefined : frame.spanId;
      merged = undefined;
      actions.select(next);
    } else if (frame === merged) closeMerged();
    else {
      if (selected) actions.select(undefined);
      merged = frame;
      pick();
      details.hidden = false;
      details.replaceChildren(
        create('h3', 'flame-chosen', nameOf(frame)),
        create('p', 'trace-detail-facts', describeFrame(frame)),
        create('p', 'trace-detail-note', 'These spans are too short to draw apart. The waterfall lists each of them.'),
      );
    }
    if (!details.hidden) details.scrollIntoView({ block: 'nearest' });
  }

  scope.click(chart, (event) => {
    const element = (event.target as HTMLElement).closest<HTMLElement>('.flame-frame');
    if (!element) return;
    focus(element);
    toggle(element);
  });

  function focus(element: HTMLElement) {
    for (const other of frames()) other.tabIndex = other === element ? 0 : -1;
    element.focus();
  }

  // One frame is a tab stop. Up leads to its caller, Down to its first call, and Left and Right along the calls as deep
  // as it, by when they started, so calls that ran at once are reached though they are drawn in other rows.
  scope.listen(chart, 'keydown', (event) => {
    const { key } = event as KeyboardEvent;
    const element = (event.target as HTMLElement).closest<HTMLElement>('.flame-frame');
    if (!element || !graph) return;
    if (key === 'Enter' || key === ' ') {
      event.preventDefault();
      toggle(element);
      return;
    }
    const index = Number(element.dataset.index);
    const next = nextFrame(graph.frames, index, key);
    if (next === undefined) return;
    event.preventDefault();
    focus(frames()[next]);
  });
  // Escape closes the open frame first, and the inspector after it.
  scope.listen(elements.traceFlame, 'keydown', (event) => {
    if ((event as KeyboardEvent).key !== 'Escape' || (!selected && !merged)) return;
    event.stopPropagation();
    const open = pick();
    if (merged) closeMerged();
    else actions.select(undefined);
    if (open) focus(open);
  });

  function frameElement(frame: FlameFrame, index: number): HTMLElement {
    const element = create(
      'div',
      [
        'flame-frame',
        frame.width < THIN_WIDTH && 'thin',
        frame.error && 'failed',
        frame.merged && 'merged',
        frame.shiftedMs && 'shifted',
        frame.orphan && 'orphan',
      ]
        .filter(Boolean)
        .join(' '),
    );
    element.role = 'treeitem';
    element.dataset.index = String(index);
    if (frame.spanId) element.dataset.spanId = frame.spanId;
    element.setAttribute('aria-level', String(frame.depth + 1));
    element.ariaLabel = describeFrame(frame);
    element.dataset.tip = tipOf(frame);
    // Positions and colors are set through the CSSOM, which the webview's style policy allows.
    element.style.left = `${frame.start * 100}%`;
    element.style.width = `${frame.width * 100}%`;
    element.style.top = `${frame.row * ROW_PX}px`;
    if (frame.service) element.style.setProperty('--service', serviceColor(frame.service));
    if (frame.width >= NAMED_WIDTH)
      element.textContent = `${frame.error ? '⚠ ' : ''}${nameOf(frame)} ${formatDuration(frame.durationMs)}`;
    return element;
  }

  return { show, hide, refresh: load, receive, fail, mark };
}

/** Where an arrow key leads from a frame, by its place in `frames`. */
export function nextFrame(frames: readonly FlameFrame[], index: number, key: string): number | undefined {
  const { depth, offsetMs } = frames[index];
  if (key === 'Home') return 0;
  if (key === 'End') return frames.length - 1;
  if (key === 'ArrowDown') return frames[index + 1]?.depth === depth + 1 ? index + 1 : undefined;
  if (key === 'ArrowUp') {
    // Each frame comes after its caller, and after what its caller called before it.
    let above = index - 1;
    while (above >= 0 && frames[above].depth >= depth) above--;
    return above < 0 ? undefined : above;
  }
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return undefined;
  const row = frames
    .map((frame, place) => ({ frame, place }))
    .filter(({ frame }) => frame.depth === depth)
    .sort((a, b) => a.frame.offsetMs - b.frame.offsetMs || a.place - b.place);
  const here = row.findIndex(({ place, frame }) => place === index && frame.offsetMs === offsetMs);
  return row[here + (key === 'ArrowRight' ? 1 : -1)]?.place;
}

const tipOf = (frame: FlameFrame) =>
  [
    nameOf(frame),
    ...(frame.service ? [`Service\t${frame.service}`] : []),
    `Duration\t${formatDuration(frame.durationMs)}`,
    `Self\t${formatDuration(frame.selfMs)}`,
    `Starts\t+${formatDuration(frame.offsetMs)}`,
    ...marksText(frame),
  ].join('\n');

/** What was done to a frame, or is wrong with it, a sentence each. */
function marksText(frame: FlameFrame): string[] {
  const { shiftedMs, orphan, merged, error } = frame;
  return [
    merged?.errors ? `${merged.errors.toLocaleString()} of these failed.` : !merged && error ? 'This call failed.' : '',
    shiftedMs
      ? `Moved ${formatDuration(Math.abs(shiftedMs))} ${shiftedMs > 0 ? 'later' : 'earlier'}, to fit inside its caller: their clocks disagree.`
      : '',
    orphan ? 'Its caller was not received, so it starts a row of its own.' : '',
  ].filter(Boolean);
}
const marksOf = (frame: FlameFrame) => marksText(frame).map((text) => create('p', 'trace-detail-note', text));

/** What the graph leaves out or changed, and how those frames are drawn. */
function notesOf({ merged, shifted, orphans, omitted }: FlameGraph): string {
  return [
    merged && `Hatched: ${plural(merged, 'span')} too short to draw apart, merged.`,
    shifted && `Dashed edge: ${plural(shifted, 'span')} moved to fit inside ${shifted === 1 ? 'its' : 'their'} caller.`,
    orphans && `Dotted edge: ${plural(orphans, 'span')} whose caller was not received.`,
    omitted && `${plural(omitted, 'span')} left out, because the trace has too many.`,
  ]
    .filter(Boolean)
    .join(' ');
}
