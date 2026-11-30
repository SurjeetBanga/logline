import type { AnalysisResult } from '../../core/log-analysis';
import { create } from '../dom';
import { percent } from './chart-parts';
import type { createChrome } from './section-chrome';

/**
 * What sets errors apart, or a window compared with the rest: the field values far more common there than in the
 * other logs, each with its two shares in one track, the focus over the rest. A row shows its logs.
 */
export function contrastSection(
  analysis: AnalysisResult,
  chrome: ReturnType<typeof createChrome>,
): HTMLElement | undefined {
  const contrast = analysis.contrast;
  if (!contrast?.items.length) return undefined;
  const errors = contrast.focus === 'errors';
  const focus = errors ? 'errors' : 'the window';
  const title = `What sets ${errors ? 'errors' : 'this window'} apart`;
  const element = create('section', 'chart-section chart-wide');
  const legend = create('div', 'chart-legend');
  for (const [swatch, label] of [
    [errors ? 'error' : 'warn', focus],
    ['ok', 'other logs'],
  ]) {
    const entry = create('span', 'chart-legend-item');
    entry.append(create('span', `chart-legend-swatch swatch-${swatch}`), document.createTextNode(label));
    legend.append(entry);
  }
  element.append(create('h3', '', title), legend);
  const shares = (item: (typeof contrast.items)[number]) =>
    [percent(item.focusShare, 1), percent(item.restShare, 1)] as const;
  for (const item of contrast.items) {
    const name = `${item.label} = ${item.valueLabel ?? item.value}`;
    const row = create(item.query ? 'button' : 'div', item.query ? 'bar-row' : 'bar-row static');
    if (item.field === 'serverId') row.dataset.source = item.value;
    else if (item.query) row.dataset.term = item.query;
    const [inside, outside] = shares(item);
    row.title = `${name}: ${inside} of ${focus}, ${outside} of other logs${item.query ? '. Click to show these events.' : ''}`;
    const track = create('span', 'bar-track pair');
    for (const [share, tone] of [
      [item.focusShare, errors ? ' tone-error' : ' tone-warn'],
      [item.restShare, ''],
    ] as const) {
      const fill = create('span', `bar-fill${tone}`);
      fill.style.width = `${Math.max(1, share * 100)}%`;
      track.append(fill);
    }
    const lift = item.restShare ? `${item.lift}× more common` : `only in ${errors ? 'errors' : 'window'}`;
    row.append(create('span', 'bar-label', name), track, create('span', 'bar-count', lift));
    element.append(row);
  }
  return chrome.decorate(element, 'contrast', title, () => ({
    head: ['Field', 'Value', `Share of ${focus}`, 'Share of other logs', 'Lift'],
    rows: contrast.items.map((item) => [item.label, item.valueLabel ?? item.value, ...shares(item), item.lift]),
  }));
}
