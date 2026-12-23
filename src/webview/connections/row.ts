import { firstMinute, MINUTE_MS, type FailedJob, type Minute } from '../../core/connections/connection-activity';
import { h } from '../connection-form/dom';
import { across, drawLine } from './line';

const SVG = 'http://www.w3.org/2000/svg';
/** The drawing takes the lower part of its box, so a tall line does not touch the row above. */
const down = (top: number) => `${22 + top * 0.78}%`;

export interface RowView {
  name: string;
  kind: string;
  minutes: readonly Minute[];
  /** A CI system's failed jobs, drawn as dots on a flat line instead. */
  jobs?: readonly FailedJob[];
  at: number;
  live: boolean;
  /** The line stops because the store could not be read. */
  broken: boolean;
  status: { text: string; tone?: 'ok' | 'error' };
  action?: { text: string; run(): void };
}

/** One connection's line of the last hour, which grows to fill the page when it is opened. */
export function createRow(open: () => void) {
  const name = h('b');
  const kind = h('i');
  const hit = h('button', { type: 'button', class: 'conn-hit', onclick: open }, name, ' ', kind);
  const paths = ['area', 'error-area', 'line', 'errors'].map((className) => {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('class', `conn-${className}`);
    path.setAttribute('vector-effect', 'non-scaling-stroke');
    return path;
  });
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 1000 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.append(...paths);
  const marks = h('div', { class: 'conn-marks', 'aria-hidden': 'true' });
  const marker = h('span', { class: 'conn-marker', hidden: true });
  const slider = h('input', {
    type: 'range',
    class: 'conn-slider',
    min: 0,
    max: 59,
    'aria-label': 'Minute to look at',
    hidden: true,
  });
  const chart = h('div', 'conn-chart', svg, marks, marker, slider);
  const status = h('span', 'conn-state');
  const root = h('div', 'conn-row', h('div', 'conn-name', hit), chart, h('div', 'conn-end', status));
  let drawn = '';

  function update(view: RowView): void {
    name.textContent = view.name;
    kind.textContent = view.kind;
    hit.setAttribute('aria-label', `${view.name} ${view.kind}, ${view.action?.text ?? view.status.text}`);
    say(view.status, view.action);
    const key = JSON.stringify([view.minutes, view.jobs, view.live, view.broken]);
    if (key === drawn) return;
    drawn = key;
    const from = firstMinute(view.at);
    const line = drawLine(view.jobs ? view.minutes.map((minute) => minute && [0, 0]) : view.minutes);
    // Job runs are not counted by the minute, so their line stays level.
    const level = view.jobs ? line.line.replace(/ 98\.0/g, ' 50.0') : line.line;
    const shapes = view.jobs ? ['', '', level, ''] : [line.area, line.errorArea, level, line.errors];
    shapes.forEach((shape, index) => paths[index].setAttribute('d', shape));
    const dot = (className: string, left: number, top: number) => {
      const element = h('span', `conn-dot ${className}`);
      element.style.left = `${left}%`;
      element.style.top = down(view.jobs ? 50 : top);
      return element;
    };
    marks.replaceChildren(
      ...line.gaps.map((gap) => {
        const element = h('span', 'conn-gap');
        element.style.left = `${gap.left}%`;
        element.style.width = `${gap.right - gap.left}%`;
        element.style.top = down(view.jobs ? 50 : gap.top);
        return element;
      }),
      ...(view.jobs ?? [])
        .map((job) => (job.atMs - from) / MINUTE_MS)
        .filter((minute) => minute >= 0 && minute < 60)
        .map((minute) => dot('error', across(Math.min(59, minute)), 50)),
      ...line.lone.map(({ left, top }) => dot('error small', left, top)),
      ...(line.end && (!view.jobs || view.broken)
        ? [dot(view.broken ? 'error' : view.live ? 'live' : '', line.end.left, line.end.top)]
        : view.broken
          ? [dot('error', 45, 50)]
          : []),
    );
  }

  let shown = '';
  /** What the row says at its end: one state, or the one thing to do. */
  function say({ text, tone }: RowView['status'], action?: RowView['action']): void {
    const key = JSON.stringify([text, tone, action?.text]);
    if (key === shown) return;
    shown = key;
    status.className = `conn-state${tone ? ` ${tone}` : ''}`;
    status.replaceChildren(
      action ? h('button', { type: 'button', class: 'conn-button', onclick: () => action.run() }, action.text) : text,
    );
  }

  return {
    root,
    hit,
    chart,
    slider,
    update,
    say,
    /** The line across the chart at a minute, shared by every row; none below 0. */
    mark(index: number): void {
      marker.hidden = index < 0;
      if (index >= 0) marker.style.left = `${across(index)}%`;
    },
    /** Draw the line in from the left, as when a store was just read for the first time. */
    draw(): void {
      root.classList.toggle('drawn', false);
      void root.offsetWidth;
      root.classList.toggle('drawn', true);
    },
  };
}
