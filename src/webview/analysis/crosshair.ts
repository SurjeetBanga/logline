import { create } from '../dom';
import type { EventScope } from '../event-scope';
import { svgEl } from './chart-parts';

/** Pixels between the crosshair and its tooltip. */
const GAP = 10;

/** One line of the crosshair's tooltip: a name, its value, and a colour key such as `swatch-error`. */
export interface TooltipRow {
  label: string;
  value: string;
  swatch?: string;
}

/** A chart over the Analyze tab's time axis, which shows the crosshair with the others. */
export interface TimeChart {
  /** The chart, which takes the pointer and focus. */
  svg: SVGElement;
  /** A positioned box around the chart, where the tooltip sits while this chart has it. */
  host: HTMLElement;
  /** The chart's size in its own units, its viewBox. */
  width: number;
  height: number;
  /** How many buckets its time axis has. */
  buckets: number;
  /** Where bucket `index` sits across the chart, in its own units. */
  x(index: number): number;
  /** The bucket nearest a point `share` of the way across the chart, from 0 to 1. */
  indexAt(share: number): number;
  /** What the chart says of a bucket in the tooltip. */
  rows(index: number): TooltipRow[];
  /** A note at the foot of the tooltip while this chart has it, such as what clicking does. */
  hint?: string;
}

/**
 * One vertical line through the same bucket of every time chart, with a tooltip of what each says
 * of it. The pointer moves it; so do the arrow keys on a focused chart, and Escape hides it.
 */
export function createCrosshair(scope: EventScope | undefined, paused: () => boolean) {
  let charts: { chart: TimeChart; line: SVGElement }[] = [];
  let title: (index: number) => string = () => '';
  /** The bucket under the crosshair, and the chart holding its tooltip, while it is shown. */
  let index: number | undefined;
  let active: TimeChart | undefined;
  /** The chart that had it before a redraw, by its class, to show it again on the new one. */
  let kept: string | undefined;
  const tooltip = create('div');
  tooltip.className = 'chart-tooltip';
  tooltip.setAttribute('role', 'status');
  tooltip.hidden = true;

  function show(at: number, chart: TimeChart): void {
    index = Math.max(0, Math.min(chart.buckets - 1, at));
    active = chart;
    for (const entry of charts) {
      const x = String(entry.chart.x(Math.min(index, entry.chart.buckets - 1)));
      entry.line.setAttribute('x1', x);
      entry.line.setAttribute('x2', x);
      entry.line.setAttribute('visibility', 'visible');
    }
    const heading = create('div');
    heading.className = 'chart-tooltip-time';
    heading.textContent = title(index);
    const lines = charts.flatMap(({ chart: each }) => each.rows(Math.min(index!, each.buckets - 1)));
    tooltip.replaceChildren(
      heading,
      ...lines.map((row) => {
        const line = create('div');
        line.className = 'chart-tooltip-row';
        const swatch = create('span');
        swatch.className = `chart-legend-swatch ${row.swatch ?? ''}`;
        const label = create('span');
        label.textContent = row.label;
        const value = create('strong');
        value.textContent = row.value;
        line.append(swatch, label, value);
        return line;
      }),
    );
    if (chart.hint) {
      const hint = create('div');
      hint.className = 'chart-tooltip-hint';
      hint.textContent = chart.hint;
      tooltip.append(hint);
    }
    if (tooltip.parentNode !== chart.host) chart.host.append(tooltip);
    tooltip.hidden = false;
    // Beside the line, so it hides none of the bucket: right of it, or left where that has no room, and
    // always inside the chart, so the panel never scrolls sideways.
    const room = chart.host.clientWidth;
    const width = tooltip.offsetWidth || 0;
    const x = (chart.x(index) / chart.width) * room;
    const left = x + GAP + width <= room ? x + GAP : x - GAP - width;
    tooltip.style.left = `${Math.max(0, Math.min(room - width, left))}px`;
  }

  function hide(): void {
    active = undefined;
    tooltip.hidden = true;
    for (const { line } of charts) line.setAttribute('visibility', 'hidden');
  }

  function register(chart: TimeChart): void {
    const { svg } = chart;
    const line = svgEl('line', { y1: 0, y2: chart.height, class: 'crosshair-line', visibility: 'hidden' });
    svg.append(line);
    charts.push({ chart, line });
    svg.setAttribute('tabindex', '0');
    const shareOf = (event: PointerEvent) => {
      const box = svg.getBoundingClientRect();
      return box.width ? (event.clientX - box.left) / box.width : 0;
    };
    scope?.listen(svg, 'pointermove', (event) => {
      if (paused()) hide();
      else show(chart.indexAt(shareOf(event)), chart);
    });
    scope?.listen(svg, 'pointerdown', hide);
    scope?.listen(svg, 'pointerleave', () => {
      if (!svg.contains(document.activeElement)) hide();
    });
    scope?.listen(svg, 'focusin', (event) => {
      if (paused()) return;
      const bar = (event.target as Element | null)?.getAttribute?.('data-bucket');
      show(bar ? Number(bar) : (index ?? chart.buckets - 1), chart);
    });
    scope?.listen(svg, 'focusout', (event) => {
      // A chart a redraw removed hands the crosshair to its replacement instead.
      if (svg.isConnected !== false && !svg.contains(event.relatedTarget as Node | null)) hide();
    });
    scope?.listen(svg, 'keydown', (event) => {
      const at = index ?? chart.buckets - 1;
      const to =
        event.key === 'ArrowLeft'
          ? at - 1
          : event.key === 'ArrowRight'
            ? at + 1
            : event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? chart.buckets - 1
                : undefined;
      if (to !== undefined) {
        event.preventDefault();
        show(to, chart);
      } else if (event.key === 'Escape' && active) {
        event.stopPropagation();
        hide();
      }
    });
  }

  /** A new draw: forget the old charts, keeping where the crosshair was to show it again with `restore`. */
  function reset(bucketTitle: (index: number) => string): void {
    kept =
      active && document.activeElement && active.svg.contains(document.activeElement) ? className(active) : undefined;
    hide();
    charts = [];
    title = bucketTitle;
  }

  /** After a redraw, the crosshair a focused chart showed comes back on the new chart. */
  function restore(): void {
    const chart = kept && charts.find((entry) => className(entry.chart) === kept)?.chart;
    kept = undefined;
    if (!chart || index === undefined) return;
    // Focus put back on a bar of the chart already showed the crosshair at that bar.
    if (!chart.svg.contains(document.activeElement)) chart.svg.focus();
    show(index, chart);
  }

  const className = (chart: TimeChart) => chart.svg.getAttribute('class') ?? '';
  return { register, reset, restore, hide, show };
}
