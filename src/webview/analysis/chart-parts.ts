import type { AnalysisResult } from '../../core/log-analysis';
import { create } from '../dom';

// Small pieces the Analyze tab's charts and sections share.

const numberFormat = new Intl.NumberFormat();
export const count = (value: number) => numberFormat.format(value);

export function percent(part: number, whole: number) {
  if (!whole || !part) return '0%';
  const share = (part / whole) * 100;
  return share < 0.1 ? '<0.1%' : share < 10 ? `${share.toFixed(1)}%` : `${Math.round(share)}%`;
}

export function duration(ms: number) {
  return ms >= 10000 ? `${(ms / 1000).toFixed(ms >= 100000 ? 0 : 1)} s` : `${count(Math.round(ms))} ms`;
}

/** A stretch of time as people say it: `850 ms`, `42s`, `5m 12s`, `2h 5m`. */
export function elapsed(ms: number) {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = Math.round(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const [whole, part] = hours
    ? [`${hours}h`, minutes % 60 && `${minutes % 60}m`]
    : minutes
      ? [`${minutes}m`, seconds % 60 && `${seconds % 60}s`]
      : [`${seconds}s`];
  return part ? `${whole} ${part}` : whole;
}

/** `n thing` or `n things`. */
export const plural = (value: number, noun: string) => `${count(value)} ${noun}${value === 1 ? '' : 's'}`;

/** A chart's key: a swatch, such as `swatch-error` for `error`, and a name for each colour. */
export function chartLegend(items: readonly (readonly [swatch: string, label: string])[]) {
  const legend = create('div', 'chart-legend');
  for (const [swatch, label] of items) {
    const entry = create('span', 'chart-legend-item');
    entry.append(create('span', `chart-legend-swatch swatch-${swatch}`), document.createTextNode(label));
    legend.append(entry);
  }
  return legend;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
export function svgEl(tag: string, attrs: Record<string, string | number> = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
}

// Real clock time for a bucket, so the x-axis reads like a timeline instead of an
// abstract 1..30 index - that's what made the previous version illegible.
export function bucketTime(range: AnalysisResult['range'], bucketCount: number, index: number) {
  if (range?.from === undefined || range?.to === undefined || !bucketCount) return undefined;
  const bucketSize = Math.max(1, (range.to - range.from) / bucketCount);
  return range.from + index * bucketSize;
}
