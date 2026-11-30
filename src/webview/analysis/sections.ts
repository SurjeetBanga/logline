import { ANALYSIS_CAPS, ANALYSIS_PAGES } from '../../core/analysis-limits';
import type { AnalysisResult, ErrorGroup, FieldValues, LogPattern } from '../../core/log-analysis';
import { create } from '../dom';
import { iso } from './analysis-copy';
import { count, percent } from './chart-parts';
import type { createChrome } from './section-chrome';
import type { createFilters } from './section-filter';
import type { createPaging } from './show-more';

type Range = AnalysisResult['range'];

/** Status codes listed at first, of all the analysis sends. */
const STATUS_PAGE = 8;

/**
 * The Analyze tab's lists: error groups, status codes, top field values, and log patterns. Each row is a
 * way into its logs, and each long list shows a page at a time.
 */
export function createSections(
  formatClock: (ms: number, range: Range) => string,
  paging: ReturnType<typeof createPaging>,
  /** Asks the host for the rows that Show more needs. */
  more: () => void,
  investigate: boolean,
  chrome: ReturnType<typeof createChrome>,
  filters: ReturnType<typeof createFilters>,
) {
  function section(title: string, className = 'chart-section') {
    const element = create('section');
    element.className = className;
    const heading = create('h3');
    heading.textContent = title;
    element.append(heading);
    return element;
  }

  function empty(text: string) {
    const element = create('p');
    element.className = 'analysis-empty';
    element.textContent = text;
    return element;
  }

  function sparkline(values: number[]) {
    const el = create('span');
    el.className = 'sparkline';
    el.setAttribute('aria-hidden', 'true');
    const max = Math.max(1, ...values);
    for (const value of values) {
      const bar = create('span');
      bar.className = value ? 'sparkline-bar' : 'sparkline-bar empty';
      bar.style.height = `${Math.max(8, (value / max) * 100)}%`;
      el.append(bar);
    }
    return el;
  }

  /** A row with a proportional bar, for status codes and field values; a plain row when it has no way into the logs. */
  function barRow(
    label: string,
    value: number,
    total: number,
    max: number,
    target: { term?: string; source?: string },
    tone = '',
  ) {
    const interactive = target.source !== undefined || !!target.term;
    const row = create(interactive ? 'button' : 'div');
    if (interactive) (row as HTMLButtonElement).type = 'button';
    row.className = interactive ? 'bar-row' : 'bar-row static';
    if (target.source !== undefined) row.dataset.source = target.source;
    else if (target.term) row.dataset.term = target.term;
    row.title = `${label}: ${count(value)} (${percent(value, total)})${interactive ? '. Click to show these events.' : ''}`;
    const name = create('span');
    name.className = 'bar-label';
    name.textContent = label;
    const track = create('span');
    track.className = 'bar-track';
    const fill = create('span');
    fill.className = `bar-fill${tone ? ` ${tone}` : ''}`;
    fill.style.width = `${Math.max(1, (value / Math.max(1, max)) * 100)}%`;
    track.append(fill);
    const amount = create('span');
    amount.className = 'bar-count';
    amount.textContent = count(value);
    row.append(name, track, amount);
    return row;
  }

  function statusSection(statusCodes: AnalysisResult['statusCodes']) {
    const element = section('Status codes');
    const done = () =>
      chrome.decorate(element, 'status', 'Status codes', () => ({
        head: ['Status', 'Count'],
        rows: statusCodes.map((item) => [item.code, item.count]),
      }));
    if (!statusCodes.length) {
      element.append(empty('No status codes in these logs.'));
      return done();
    }
    const total = statusCodes.reduce((sum, item) => sum + item.count, 0);
    const max = Math.max(...statusCodes.map((item) => item.count));
    paging.pagedList(element, {
      id: 'status',
      items: statusCodes,
      page: STATUS_PAGE,
      render: (item) => {
        const tone = item.code.startsWith('5') ? 'tone-error' : item.code.startsWith('4') ? 'tone-warn' : '';
        const term = /^\d{3}$/.test(item.code) ? `status:${item.code}` : undefined;
        return barRow(item.code, item.count, total, max, { term }, tone);
      },
    });
    return done();
  }

  function facetSection(facet: FieldValues) {
    const title = facet.label === facet.field ? `Top ${facet.label}` : `Top ${facet.label.toLowerCase()}s`;
    const element = section(title);
    const max = Math.max(1, ...facet.values.map((item) => item.count));
    paging.pagedList(element, {
      id: `values:${facet.field}`,
      items: facet.values,
      page: ANALYSIS_PAGES.values,
      total: facet.distinct,
      cap: ANALYSIS_CAPS.values,
      onMore: more,
      render: (item) => {
        const target =
          facet.field === 'serverId'
            ? { source: item.value }
            : /^[A-Za-z_][A-Za-z0-9_.]*$/.test(facet.field)
              ? { term: `${facet.field}:${JSON.stringify(item.value)}` }
              : {};
        return barRow(item.label ?? item.value, item.count, facet.total, max, target);
      },
    });
    return chrome.decorate(element, `values:${facet.field}`, title, () => ({
      head: [facet.label, 'Count'],
      rows: facet.values.map((item) => [item.label ?? item.value, item.count]),
    }));
  }

  function newBadge() {
    const badge = create('span');
    badge.className = 'new-pattern';
    badge.textContent = 'New';
    badge.title = 'First seen in the last quarter of this range';
    return badge;
  }

  /** One pattern or error group: share, text, trend, and a way to its events. */
  function groupRow(
    item: LogPattern | ErrorGroup,
    total: number,
    max: number,
    extra: { level?: string; detail?: string },
  ) {
    const row = create(item.query ? 'button' : 'div');
    if (item.query) (row as HTMLButtonElement).type = 'button';
    row.className = item.query ? 'group-row' : 'group-row static';
    if (item.query) row.dataset.term = item.query;
    row.title = `${item.pattern && item.pattern !== item.message ? `Example: ${item.message}` : item.message}${item.query ? '\nClick to show these events' : ''}`;
    if (extra.level) {
      const level = create('span');
      level.className = `level ${extra.level}`;
      level.textContent = extra.level;
      row.append(level);
    }
    const amount = create('span');
    amount.className = 'group-count';
    amount.textContent = count(item.count);
    const share = create('span');
    share.className = 'group-share';
    share.textContent = percent(item.count, total);
    const shareBar = create('span');
    shareBar.className = 'group-share-bar';
    shareBar.style.width = `${Math.max(2, (item.count / Math.max(1, max)) * 100)}%`;
    share.append(shareBar);
    const body = create('span');
    body.className = 'group-body';
    const text = create('span');
    text.className = 'group-text';
    text.textContent = item.pattern ?? item.message;
    body.append(text);
    if (extra.detail) {
      const detail = create('span');
      detail.className = 'group-detail';
      detail.textContent = extra.detail;
      body.append(detail);
    }
    row.append(amount, share, body);
    if (item.isNew) row.append(newBadge());
    row.append(sparkline(item.trend ?? []));
    return row;
  }

  function seen(group: ErrorGroup, range: Range) {
    const parts = [group.location];
    if (group.first !== undefined && group.last !== undefined)
      parts.push(
        group.first === group.last
          ? `at ${formatClock(group.first, range)}`
          : `${formatClock(group.first, range)} – ${formatClock(group.last, range)}`,
      );
    return parts.filter(Boolean).join(' · ');
  }

  function errorSection(analysis: AnalysisResult) {
    const errorGroups = analysis.errorGroups ?? [];
    const groups = Math.max(errorGroups.length, analysis.totals?.errorGroups ?? 0);
    const element = section(`Error groups${groups ? ` · ${count(groups)}` : ''}`, 'chart-section chart-wide');
    if (!errorGroups.length) {
      element.append(empty('No errors in these logs.'));
      return chrome.decorate(element, 'errors', 'Error groups');
    }
    const errorTotal = errorGroups.reduce((sum, item) => sum + item.count, 0);
    const errorMax = Math.max(1, ...errorGroups.map((item) => item.count));
    const errorRow = (item: ErrorGroup) => {
      const row = groupRow(item, errorTotal, errorMax, { detail: seen(item, analysis.range) });
      const sample = item.sampleIds[item.sampleIds.length - 1];
      if (sample === undefined || !investigate) return row;
      // The row is itself a button, so Investigate sits beside it rather than in it.
      const entry = create('div');
      entry.className = 'group-item';
      const button = create('button');
      button.type = 'button';
      button.className = 'group-investigate';
      button.textContent = 'Investigate';
      button.title =
        'Hand this error to an agent, such as Copilot, Claude Code, or Codex, and check whether its fix works';
      button.setAttribute('aria-label', `Investigate ${item.message} with an agent`);
      button.dataset.id = String(sample);
      if (item.query) button.dataset.query = item.query;
      entry.append(row, button);
      return entry;
    };
    const rows = groupList(element, 'errors', 'error groups', errorGroups, analysis.totals?.errorGroups, errorRow);
    return chrome.decorate(element, 'errors', 'Error groups', () => ({
      head: ['Count', 'Error', 'Location', 'First seen', 'Last seen'],
      rows: rows.map((item) => [
        item.count,
        item.pattern ?? item.message,
        item.location ?? '',
        iso(item.first),
        iso(item.last),
      ]),
    }));
  }

  function patternSection(analysis: AnalysisResult, total: number) {
    const element = section('Log patterns', 'chart-section chart-wide');
    const patterns = analysis.patterns ?? [];
    if (!patterns.length) {
      element.append(empty('No data in this range.'));
      return chrome.decorate(element, 'patterns', 'Log patterns');
    }
    const patternMax = Math.max(1, ...patterns.map((item) => item.count));
    const rows = groupList(element, 'patterns', 'patterns', patterns, analysis.totals?.patterns, (item) =>
      groupRow(item, total, patternMax, { level: item.level }),
    );
    return chrome.decorate(element, 'patterns', 'Log patterns', () => ({
      head: ['Count', 'Level', 'Pattern', 'Example'],
      rows: rows.map((item) => [item.count, item.level, item.pattern ?? item.message, item.message]),
    }));
  }

  /**
   * A list of error groups or patterns with a filter box and sort switch over it. The filter looks at the rows
   * loaded; with it on, the list stops asking the host for more, and keeps its own place apart from the whole list's.
   */
  function groupList<T extends ErrorGroup | LogPattern>(
    element: HTMLElement,
    id: 'errors' | 'patterns',
    noun: string,
    items: T[],
    total: number | undefined,
    render: (item: T) => Node,
  ) {
    const filtering = filters.active(id);
    if (items.length > 1 || filtering) element.append(filters.tools(id, `Filter ${noun}…`));
    const rows = filters.apply(
      id,
      items,
      (item) =>
        `${item.pattern ?? ''} ${item.message} ${(item as ErrorGroup).location ?? ''} ${(item as LogPattern).level ?? ''}`,
    );
    if (filtering && !rows.length) element.append(empty(`No ${noun} match.`));
    else
      paging.pagedList(element, {
        id: filtering ? `${id}~` : id,
        items: rows,
        page: ANALYSIS_PAGES[id === 'errors' ? 'errorGroups' : 'patterns'],
        total: filtering ? undefined : total,
        cap: ANALYSIS_CAPS[id === 'errors' ? 'errorGroups' : 'patterns'],
        onMore: filtering ? undefined : more,
        render,
      });
    return rows;
  }

  return { errorSection, patternSection, statusSection, facetSection, empty };
}
