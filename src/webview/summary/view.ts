import type { AggregateGroup, AggregateResult } from '../../core/query/aggregate';
import { elapsed, plural, svgEl } from '../analysis/chart-parts';
import { create } from '../dom';
import { functionText, rangeText, valueText } from './text';

// How a summary is drawn: a table with a bar and a trend for each group, or one large number with its chart.

const WIDTH = 240;
const HEIGHT = 20;

/**
 * A group over time as one line, on its own scale from zero, broken where nothing was measured. A lone point is drawn
 * as a dot by its round cap.
 */
function trendPath(buckets: readonly (number | null)[]): string {
  const known = buckets.filter((value) => value !== null);
  const low = Math.min(0, ...known);
  const range = Math.max(0, ...known) - low || 1;
  const step = WIDTH / Math.max(1, buckets.length - 1);
  let path = '';
  let drawing = false;
  buckets.forEach((value, index) => {
    if (value === null) {
      drawing = false;
      return;
    }
    const x = (index * step).toFixed(1);
    const y = (HEIGHT - 2 - ((HEIGHT - 4) * (value - low)) / range).toFixed(1);
    path += drawing ? `L${x} ${y}` : `M${x} ${y}h0.01`;
    drawing = true;
  });
  return path;
}

/** What a chart of these values shows, for its label and tooltip. */
function extremes({ stage }: AggregateResult, buckets: readonly (number | null)[]): string[] {
  const known = buckets.filter((value) => value !== null);
  return known.length ? [Math.max(...known), Math.min(...known)].map((value) => valueText(value, stage)) : [];
}

/** The table of a summary with `by`. `why` says why a group's logs cannot be shown, or is undefined when they can. */
export function groupTable(
  result: AggregateResult,
  timezone: string,
  why: (group: AggregateGroup) => string | undefined,
): HTMLTableElement {
  const { stage, groups, series } = result;
  // A count's own column is its logs.
  const logs = stage.fn !== 'count';
  const table = create('table', 'summary-table');
  table.ariaLabel = stage.text;
  const head = create('tr');
  const heading = (text: string, className: string) => {
    const cell = create('th', className, text);
    cell.scope = 'col';
    cell.title = text;
    head.append(cell);
    return cell;
  };
  for (const field of stage.by) heading(field, 'summary-by');
  const value = heading(functionText(stage), 'summary-value');
  value.ariaSort = 'descending';
  const arrow = create('span', 'summary-sort', ' ▾');
  arrow.ariaHidden = 'true';
  value.append(arrow);
  if (logs) heading('Logs', 'summary-logs');
  const span = series && rangeText(series.from, series.to, timezone);
  if (span) heading(`Trend, ${span.join(' – ')}`, 'summary-trend');

  const top = Math.max(0, ...groups.map((group) => group.value ?? 0));
  const body = create('tbody');
  for (const [at, group] of groups.entries()) {
    const row = create('tr');
    row.dataset.group = String(at);
    const reason = why(group);
    group.values.forEach((text, index) => {
      const cell = create(index ? 'td' : 'th', 'summary-by');
      const shown = text || '(empty)';
      cell.title = shown + (group.truncated && text.length >= 200 ? '…' : '');
      if (index) cell.textContent = shown;
      else {
        (cell as HTMLTableCellElement).scope = 'row';
        const button = create('button', 'summary-group', shown);
        button.title = `${cell.title}\n${reason ?? 'Show these logs'}`;
        // Reachable all the same, so the keyboard meets the reason; the arrow keys go through the rows.
        button.ariaDisabled = reason ? 'true' : null;
        button.tabIndex = -1;
        cell.append(button);
      }
      row.append(cell);
    });
    if (!reason) row.className = 'summary-link';
    const number = create('td', 'summary-value');
    const measure = create('div', 'summary-measure');
    const text = create('span', 'summary-number', valueText(group.value, stage));
    if (group.value !== null) text.title = group.value.toLocaleString(undefined, { maximumFractionDigits: 6 });
    const track = create('span', 'summary-track');
    if (top && group.value !== null && group.value > 0) {
      const bar = create('span', 'summary-bar');
      bar.style.width = `${Math.max(2, (group.value / top) * 100).toFixed(1)}%`;
      track.append(bar);
    }
    measure.append(text, track);
    number.append(measure);
    row.append(number);
    if (logs) row.append(create('td', 'summary-logs', group.events.toLocaleString()));
    if (span) {
      const cell = create('td', 'summary-trend');
      if (group.buckets) {
        const [highest, lowest] = extremes(result, group.buckets);
        const svg = svgEl('svg', {
          viewBox: `0 0 ${WIDTH} ${HEIGHT}`,
          preserveAspectRatio: 'none',
          role: 'img',
          'aria-label': `${group.values.map((name) => name || '(empty)').join(' ')} over ${elapsed(series.to - series.from)}${highest === undefined ? '' : `, from ${lowest} to ${highest}`}`,
        });
        svg.append(svgEl('path', { d: trendPath(group.buckets) }));
        cell.append(svg);
        if (highest !== undefined) cell.title = `Highest\t${highest}\nLowest\t${lowest}`;
      }
      row.append(cell);
    }
    body.append(row);
  }
  const heads = create('thead');
  heads.append(head);
  table.append(heads, body);
  return table;
}

/** A summary without `by`: its number, and a bar for each part of the time range. */
export function singleValue(result: AggregateResult, timezone: string): HTMLElement {
  const { stage, groups, series } = result;
  const { value, buckets, events } = groups[0];
  const box = create('div', 'summary-single');
  const figure = create('div', 'summary-figure');
  const number = create('div', 'summary-big', valueText(value, stage));
  if (value !== null) number.title = value.toLocaleString(undefined, { maximumFractionDigits: 6 });
  figure.append(number, create('div', 'summary-name', stage.text));
  box.append(figure);
  if (!series || !buckets || !events) return box;
  const span = rangeText(series.from, series.to, timezone);
  const chart = create('div', 'summary-chart');
  const bars = create('div', 'summary-bars');
  bars.role = 'img';
  const [highest, lowest] = extremes(result, buckets);
  bars.ariaLabel = `${stage.text} over ${elapsed(series.to - series.from)}, from ${lowest} to ${highest}`;
  const top = Math.max(0, ...buckets.map((bucket) => bucket ?? 0));
  buckets.forEach((bucket, index) => {
    // The whole height of a part takes the pointer, however short its bar.
    const slot = create('span', 'summary-slot');
    const from = series.from + index * series.bucketMs;
    slot.title = `${rangeText(from, from + series.bucketMs, timezone).join(' – ')}\n${stage.text}\t${valueText(bucket, stage)}`;
    const bar = create('span');
    bar.style.height = `${top && bucket && bucket > 0 ? Math.max(2, (bucket / top) * 100).toFixed(1) : 0}%`;
    slot.append(bar);
    bars.append(slot);
  });
  const axis = create('div', 'summary-axis');
  axis.append(create('span', '', span[0]), create('span', '', span[1]));
  chart.append(bars, axis);
  box.append(chart);
  return box;
}

/** A sentence for screen readers once a summary asked for arrives; the ones that follow as logs arrive say nothing. */
export const spoken = ({ stage, groups, totalGroups }: AggregateResult): string =>
  stage.by.length
    ? `${stage.text}: ${plural(totalGroups, 'group')}`
    : `${stage.text}: ${valueText(groups[0].value, stage)}`;
