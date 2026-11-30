import type { AnalysisResult } from '../../core/log-analysis';
import { create } from '../dom';
import type { EventScope } from '../event-scope';
import { bucketTime, chartLegend, count, elapsed, plural, svgEl } from './chart-parts';
import type { createCrosshair, TooltipRow } from './crosshair';
import type { TimeWindow } from './zoom';

type Range = AnalysisResult['range'];
/** A range short enough that a time in it shows its seconds. */
const SECONDS: Range = { from: 0, to: 0 };

/** The Analyze tab's charts over time: volume by level, and latency, on one time axis with one crosshair. */
export function createTimeCharts(
  scope: EventScope | undefined,
  formatClock: (ms: number, range: Range) => string,
  crosshair: ReturnType<typeof createCrosshair>,
  /** Zoom Analyze into a window, such as one dragged out or a gap. */
  zoom?: (window: TimeWindow) => void,
  /** Contrast a window with the rest of the logs; none goes back to the errors. */
  compare?: (window?: TimeWindow) => void,
) {
  /** A time window is being dragged out or is waiting to be shown in Logs; drawing again would discard it. */
  let dragging = false;
  let windowSelected = false;

  function emptySection(title: string) {
    const section = create('section', 'chart-section chart-wide');
    const heading = create('h3', '', title);
    section.append(heading);
    const empty = create('p', '', 'No data in this range.');
    section.append(empty);
    return section;
  }

  /**
   * Times under a chart. They are HTML placed by share of the width, not SVG text,
   * which would grow and shrink with the chart and be unreadable in a narrow panel.
   */
  function xAxisTicks(bucketCount: number, range: Range, xFor: (index: number) => number, width: number): HTMLElement {
    const axis = create('div', 'chart-axis');
    axis.ariaHidden = 'true';
    const tickEvery = Math.max(1, Math.round(bucketCount / 6));
    for (let index = 0; index < bucketCount; index += tickEvery) {
      const time = bucketTime(range, bucketCount, index);
      if (time === undefined) continue;
      const label = create('span', 'chart-axis-label');
      label.style.left = `${((xFor(index) / width) * 100).toFixed(2)}%`;
      label.textContent = formatClock(time, range);
      axis.append(label);
    }
    return axis;
  }

  /** A chart's title, with its scale beside it in quieter text. */
  function chartHeading(title: string, scale: string): HTMLElement {
    const heading = create('h3', 'chart-heading', title);
    const note = create('span', 'chart-scale', scale);
    heading.append(note);
    return heading;
  }

  /** The box a chart is drawn in, which holds the crosshair's tooltip over it. */
  function plot(svg: SVGElement) {
    const box = create('div', 'chart-plot');
    box.append(svg);
    return box;
  }

  // Log volume over time, stacked by level: errors, then warnings, then the rest, so a
  // spike or an error-heavy period is visible at a glance. Dragging across the bars
  // selects a window to show in Logs or zoom into; clicking one bar shows its own.
  // Silences in the logs are hatched, and listed under the chart.
  function volumeChart(
    rate: AnalysisResult['rate'],
    errors: AnalysisResult['errors'],
    range: Range,
    warnings: NonNullable<AnalysisResult['warnings']> = [],
    gaps: NonNullable<AnalysisResult['gaps']> = [],
  ) {
    const bucketCount = rate.length;
    if (!bucketCount || !rate.some((item) => item.count > 0)) return emptySection('Volume by level');
    const section = create('section', 'chart-section chart-wide');
    const max = Math.max(1, ...rate.map((item) => item.count));
    section.append(chartHeading('Volume by level', `up to ${count(max)} a bar`));
    const width = 720,
      height = 116,
      padTop = 10,
      padBottom = 0;
    const plotHeight = height - padTop - padBottom;
    const barGap = 2;
    const barWidth = Math.max(1, width / bucketCount - barGap);
    const svg = svgEl('svg', {
      viewBox: `0 0 ${width} ${height}`,
      class: 'volume-chart',
      role: 'img',
      'aria-label': 'Event volume over time, with errors highlighted. Arrow keys move through the bars.',
    });
    const levels = rate.map((item, index) => {
      const errorCount = Math.min(item.count, errors[index]?.count ?? 0);
      const warnCount = Math.min(item.count - errorCount, warnings[index]?.count ?? 0);
      return { errorCount, warnCount, okCount: item.count - errorCount - warnCount };
    });
    rate.forEach((item, index) => {
      const { errorCount, warnCount, okCount } = levels[index];
      const x = index * (barWidth + barGap);
      const okHeight = (okCount / max) * plotHeight;
      const warnHeight = (warnCount / max) * plotHeight;
      const errorHeight = (errorCount / max) * plotHeight;
      const anomalous = item.anomalous || errors[index]?.anomalous;
      const group = svgEl('g', { class: anomalous ? 'volume-bar anomalous' : 'volume-bar', 'data-bucket': index });
      const time = bucketTime(range, bucketCount, index);
      if (time !== undefined && item.count && range.to !== undefined && range.from !== undefined) {
        const end = time + Math.max(1, (range.to - range.from) / bucketCount);
        group.dataset.term = `timestamp:[${new Date(time).toISOString()} TO ${new Date(end).toISOString()}]`;
        group.setAttribute('tabindex', '0');
        group.role = 'button';
        group.setAttribute(
          'aria-label',
          `${time !== undefined ? formatClock(time, range) + ': ' : ''}${plural(item.count, 'event')}${errorCount ? `, ${plural(errorCount, 'error')}` : ''}${warnCount ? `, ${plural(warnCount, 'warning')}` : ''}. Show these events.`,
        );
        // The whole column is the target, not just the visible bar.
        group.append(
          svgEl('rect', { x, width: barWidth + barGap, y: 0, height: padTop + plotHeight, class: 'volume-hit' }),
        );
      }
      const bar = (y: number, barHeight: number, className: string) =>
        group.append(svgEl('rect', { x, width: barWidth, y, height: barHeight, class: className }));
      if (okHeight > 0) bar(padTop + plotHeight - okHeight - warnHeight - errorHeight, okHeight, 'volume-bar-ok');
      if (warnHeight > 0)
        bar(padTop + plotHeight - warnHeight - errorHeight, Math.max(1, warnHeight), 'volume-bar-warn');
      if (errorHeight > 0) bar(padTop + plotHeight - errorHeight, Math.max(1, errorHeight), 'volume-bar-error');
      if (anomalous)
        group.append(svgEl('circle', { cx: x + barWidth / 2, cy: padTop - 5, r: 2.5, class: 'anomaly-marker' }));
      svg.append(group);
    });
    // An image's parts are hidden from assistive technology, so a chart whose bars can be clicked is a group of them.
    if (svg.querySelector('[role="button"]')) svg.role = 'group';
    const axis = xAxisTicks(bucketCount, range, (index) => index * (barWidth + barGap) + barWidth / 2, width);
    const selection = create('div', 'volume-selection-bar');
    selection.hidden = true;
    brush(svg, selection, { rate, errors, range, barWidth, barGap, plotBottom: padTop + plotHeight });
    const host = plot(svg);
    const span = range.from !== undefined && range.to !== undefined ? range.to - range.from : 0;
    if (!span) gaps = [];
    for (const gap of gaps) {
      const band = create('div', 'gap-band swatch-gap');
      band.style.left = `${((gap.from - range.from!) / span) * 100}%`;
      band.style.width = `${(gap.durationMs / span) * 100}%`;
      host.append(band);
    }
    /** The gaps a bucket is in part of, for the tooltip. */
    const gapsAt = (index: number) => {
      const from = bucketTime(range, bucketCount, index)!;
      const to = bucketTime(range, bucketCount, index + 1)!;
      return gaps
        .filter((gap) => gap.from < to && gap.to > from)
        .map((gap) => ({ label: 'No logs for', value: elapsed(gap.durationMs), swatch: 'swatch-gap' }));
    };
    crosshair.register({
      svg,
      host,
      width,
      height,
      buckets: bucketCount,
      x: (index) => index * (barWidth + barGap) + barWidth / 2,
      indexAt: (share) => Math.floor(share * bucketCount),
      rows: (index) => [
        { label: 'Errors', value: count(levels[index].errorCount), swatch: 'swatch-error' },
        { label: 'Warnings', value: count(levels[index].warnCount), swatch: 'swatch-warn' },
        { label: 'Other', value: count(levels[index].okCount), swatch: 'swatch-ok' },
        ...(rate[index].anomalous || errors[index]?.anomalous
          ? [{ label: 'Unusually high for this range', value: '' }]
          : []),
        ...gapsAt(index),
      ],
      hint: 'Click to show these logs, or drag across bars to choose a window',
    });
    section.append(
      host,
      axis,
      chartLegend([
        ['ok', 'info and others'],
        ['warn', 'warnings'],
        ['error', 'errors'],
        ...(gaps.length ? [['gap', 'no logs'] as const] : []),
      ]),
      selection,
    );
    if (gaps.length && zoom) {
      // Longest first; each zooms in to its gap, with a little on either side of it.
      const list = create('div', 'gap-list');
      for (const gap of gaps) {
        const item = create(
          'button',
          'link-button',
          `No logs for ${elapsed(gap.durationMs)} at ${formatClock(gap.from, SECONDS)}`,
        );
        item.dataset.gap = String(gap.from);
        item.title = 'Zoom in to this gap';
        const pad = Math.max(1000, gap.durationMs / 10);
        scope?.click(item, () => zoom({ from: gap.from - pad, to: gap.to + pad }));
        list.append(item);
      }
      section.append(list);
    }
    return section;
  }

  /** Drag across volume bars to choose a window: it is outlined, and the bar below offers it to Logs. */
  function brush(
    svg: SVGElement,
    bar: HTMLElement,
    chart: {
      rate: AnalysisResult['rate'];
      errors: AnalysisResult['errors'];
      range: Range;
      barWidth: number;
      barGap: number;
      plotBottom: number;
    },
  ) {
    const { rate, range } = chart;
    const bucketCount = rate.length;
    if (range.from === undefined || range.to === undefined || !scope) return;
    const step = chart.barWidth + chart.barGap;
    const outline = svgEl('rect', { y: 0, height: chart.plotBottom, class: 'volume-selection', visibility: 'hidden' });
    svg.append(outline);
    let start: number | undefined;
    let dragged = false;
    const bucketAt = (event: PointerEvent) => {
      const box = svg.getBoundingClientRect();
      const share = box.width ? (event.clientX - box.left) / box.width : 0;
      return Math.max(0, Math.min(bucketCount - 1, Math.floor(share * bucketCount)));
    };
    /** Outlines the buckets from `first` to `last`, and says under the chart when they are, how long, and their logs. */
    const show = (first: number, last: number) => {
      const low = Math.min(first, last);
      const high = Math.max(first, last);
      outline.setAttribute('x', String(low * step));
      outline.setAttribute('width', String((high - low + 1) * step));
      outline.setAttribute('visibility', 'visible');
      const from = bucketTime(range, bucketCount, low)!;
      const to = bucketTime(range, bucketCount, high + 1)!;
      const logs = rate.slice(low, high + 1).reduce((sum, item) => sum + item.count, 0);
      const errorCount = chart.errors.slice(low, high + 1).reduce((sum, item) => sum + item.count, 0);
      bar.replaceChildren(
        create(
          'span',
          '',
          `${formatClock(from, range)} – ${formatClock(to, range)} selected · ${elapsed(to - from)} · ${plural(logs, 'log')}${errorCount ? `, ${plural(errorCount, 'error')}` : ''}`,
        ),
      );
      bar.hidden = false;
      return { from, to };
    };
    const hide = () => {
      windowSelected = false;
      bar.hidden = true;
      outline.setAttribute('visibility', 'hidden');
    };
    scope.listen(svg, 'pointerdown', (event) => {
      if (event.button !== 0) return;
      start = bucketAt(event);
      dragged = false;
      dragging = true;
      // The release then reaches the chart even past its edge, ending the drag there.
      svg.setPointerCapture?.(event.pointerId);
    });
    scope.listen(svg, 'pointercancel', () => {
      dragging = false;
      if (start === undefined) return;
      start = undefined;
      if (dragged) hide();
    });
    scope.listen(svg, 'pointermove', (event) => {
      if (start === undefined) return;
      const here = bucketAt(event);
      if (here !== start) dragged = true;
      if (dragged) show(start, here);
    });
    scope.listen(svg, 'pointerup', (event) => {
      dragging = false;
      if (start === undefined) return;
      const first = start;
      start = undefined;
      if (!dragged) return;
      const window = show(first, bucketAt(event));
      const showLogs = create('button', '', 'Show in Logs');
      showLogs.dataset.term = `timestamp:[${new Date(window.from).toISOString()} TO ${new Date(window.to).toISOString()}]`;
      bar.append(showLogs);
      if (zoom) {
        const zoomIn = create('button', '', 'Zoom');
        zoomIn.title = 'Analyze only this window';
        scope.click(zoomIn, () => {
          hide();
          zoom(window);
        });
        bar.append(zoomIn);
      }
      if (compare) {
        const contrast = create('button', '', 'Compare window');
        contrast.title = 'Show what sets this window apart from the rest of the logs';
        scope.click(contrast, () => {
          hide();
          compare(window);
        });
        bar.append(contrast);
      }
      const clear = create('button', '', 'Clear');
      scope.click(clear, () => {
        hide();
        compare?.();
      });
      bar.append(clear);
      windowSelected = true;
    });
    // A drag ends with a click on the bar it ended on, which must not filter to that one bar.
    scope.listen(
      svg,
      'click',
      (event) => {
        if (!dragged) return;
        dragged = false;
        event.stopPropagation();
      },
      { capture: true },
    );
  }

  /**
   * Lines over the shared time axis, as wide as the volume chart so they line up with it, in a box that has the
   * crosshair. A line breaks where its value is undefined; the last line has a point at each value, larger where
   * that bucket is `anomalous`. Returns the box, the largest value, and the times to put under it.
   */
  function lineChart(
    range: Range,
    lines: { values: (number | undefined)[]; className: string }[],
    anomalous: boolean[],
    height: number,
    className: string,
    label: string,
    rows: (index: number) => TooltipRow[],
  ) {
    const bucketCount = anomalous.length;
    const max = Math.max(1, ...lines.flatMap((line) => line.values.map((value) => value ?? 0)));
    const width = 720;
    // 6 above the lines and 4 below.
    const plotHeight = height - 10;
    const step = bucketCount > 1 ? width / (bucketCount - 1) : 0;
    const x = (index: number) => index * step;
    const y = (value: number) => 6 + plotHeight - (value / max) * plotHeight;
    const svg = svgEl('svg', { viewBox: `0 0 ${width} ${height}`, class: className, role: 'img', 'aria-label': label });
    for (const line of lines) {
      let d = '';
      let drawing = false;
      line.values.forEach((value, index) => {
        if (value !== undefined) d += `${drawing ? ' L' : ' M'} ${x(index)} ${y(value)}`;
        drawing = value !== undefined;
      });
      svg.append(svgEl('path', { d: d.trim(), class: `latency-line ${line.className}` }));
    }
    lines.at(-1)!.values.forEach((value, index) => {
      if (value !== undefined)
        svg.append(
          svgEl('circle', {
            cx: x(index),
            cy: y(value),
            r: anomalous[index] ? 2.5 : 1.5,
            class: anomalous[index] ? 'latency-point anomalous' : 'latency-point',
          }),
        );
    });
    const host = plot(svg);
    crosshair.register({
      svg,
      host,
      width,
      height,
      buckets: bucketCount,
      x,
      indexAt: (share) => Math.round(share * (bucketCount - 1)),
      rows,
    });
    return { host, max, axis: () => xAxisTicks(bucketCount, range, x, width) };
  }

  // Average + p95 latency over the same time axis as the volume chart, rather than two
  // separate bar lists: a mean line beside a percentile line shows tail latency
  // next to the average.
  function latencyChart(latency: AnalysisResult['latency'], range: Range) {
    if (!latency.some((item) => item.count > 0)) return emptySection('Latency');
    const section = create('section', 'chart-section chart-wide');
    const ms = (value: number) => `${count(Math.round(value))} ms`;
    const values = (key: 'average' | 'p95') => latency.map((item) => (item.count ? item[key] : undefined));
    const chart = lineChart(
      range,
      [
        { values: values('p95'), className: 'latency-p95' },
        { values: values('average'), className: 'latency-average' },
      ],
      latency.map((item) => item.anomalous),
      96,
      'latency-chart',
      'Average and p95 latency over time. Arrow keys move through the times.',
      (index) => {
        const item = latency[index];
        if (!item?.count) return [{ label: 'Latency', value: 'none timed' }];
        return [
          { label: 'Average', value: ms(item.average), swatch: 'swatch-average' },
          { label: 'p95', value: ms(item.p95), swatch: 'swatch-p95' },
        ];
      },
    );
    section.append(
      chartHeading('Latency', `up to ${ms(chart.max)}`),
      chart.host,
      chart.axis(),
      chartLegend([
        ['average', 'average'],
        ['p95', 'p95'],
      ]),
    );
    return section;
  }

  /** A new draw replaces the charts, and any window being chosen on them. */
  function redrawn() {
    dragging = false;
    windowSelected = false;
  }
  /** Whether drawing again now would discard a time window the reader is choosing. */
  const busy = () => dragging || windowSelected;
  return { volumeChart, latencyChart, lineChart, redrawn, busy, dragging: () => dragging };
}
