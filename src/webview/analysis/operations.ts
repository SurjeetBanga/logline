import { ANALYSIS_CAPS, ANALYSIS_PAGES } from '../../core/analysis-limits';
import type { AnalysisResult, OperationStat } from '../../core/log-analysis';
import { create } from '../dom';
import { count, duration, percent } from './chart-parts';
import type { createChrome } from './section-chrome';
import type { createPaging } from './show-more';

/** The fewest operations worth a table. */
export const MIN_OPERATIONS = 3;

/** A column: its key, heading, and the number rows are sorted by. */
export const COLUMNS: [string, string, (stat: OperationStat) => number | string][] = [
  ['operation', 'Operation', (stat) => stat.operation],
  ['count', 'Count', (stat) => stat.count],
  ['errors', 'Errors %', (stat) => stat.errors / stat.count],
  ['p50', 'p50', (stat) => stat.p50 ?? -1],
  ['p95', 'p95', (stat) => stat.p95 ?? -1],
  ['share', '% time', (stat) => stat.share],
];

/** Which column the rows are sorted by, and whether the largest come first. */
export type OperationSort = [string, boolean];

/**
 * The headings of an operations table: buttons that sort by their column, or reverse it when it is already
 * the one sorted by. Analyze and the Requests tab share it.
 */
export function operationHead(sort: OperationSort, sorted: (next: OperationSort) => void): HTMLElement {
  const row = create('div', 'op-head op-grid');
  row.role = 'row';
  for (const [key, label] of COLUMNS) {
    const cell = create('span', 'op-cell');
    cell.role = 'columnheader';
    const on = sort[0] === key;
    if (on) cell.ariaSort = sort[1] ? 'descending' : 'ascending';
    const button = create('button', 'op-sort', label);
    button.dataset.sort = `operations|${key}`;
    button.addEventListener('click', () => sorted([key, on ? !sort[1] : key !== 'operation']));
    cell.append(button);
    row.append(cell);
  }
  return row;
}

/** Operations in the order a heading chose. */
export function sortOperations(stats: readonly OperationStat[], [key, descending]: OperationSort): OperationStat[] {
  const by = COLUMNS.find((column) => column[0] === key)?.[2] ?? COLUMNS[5][2];
  return [...stats].sort((a, b) => {
    const [x, y] = [by(a), by(b)];
    return (x < y ? -1 : x > y ? 1 : 0) * (descending ? -1 : 1);
  });
}

/** An operation's cells: its name, count, errors, p50, p95, and share of request time as a number and a bar. */
export function operationCells(stat: OperationStat): HTMLElement[] {
  const cell = (text: string, className = '') => create('span', `op-cell ${className}`.trim(), text);
  const time = cell(percent(stat.share, 1), 'op-share');
  const bar = create('span', 'group-share-bar');
  bar.style.width = `${Math.max(2, stat.share * 100)}%`;
  time.append(bar);
  return [
    cell(stat.operation, 'op-name'),
    cell(count(stat.count)),
    cell(percent(stat.errors, stat.count), stat.errors ? 'op-errors' : ''),
    cell(stat.p50 === undefined ? '–' : duration(stat.p50)),
    cell(stat.p95 === undefined ? '–' : duration(stat.p95)),
    time,
  ];
}

/**
 * The Requests table of the Analyze tab: latency and errors for each operation, such as `GET /orders/*`, the
 * one with the most request time first. Clicking a column heading sorts the rows loaded; a row shows its logs.
 */
export function createOperations(
  paging: ReturnType<typeof createPaging>,
  chrome: ReturnType<typeof createChrome>,
  /** Asks the host for the rows that Show more needs. */
  more: () => void,
  /** Draws the Analyze tab again. */
  redraw: () => void,
) {
  let sort: OperationSort = ['share', true];

  const head = () =>
    operationHead(sort, (next) => {
      sort = next;
      redraw();
    });

  function row(stat: OperationStat) {
    const item = create('div', 'group-item');
    item.role = 'row';
    const line = create(stat.query ? 'button' : 'div', stat.query ? 'op-row op-grid' : 'op-row op-grid static');
    if (stat.query) line.dataset.term = stat.query;
    const { ok, client, server } = stat.status;
    line.title = `${stat.operation}\n2xx ${count(ok)} · 4xx ${count(client)} · 5xx ${count(server)}${stat.query ? '\nClick to show these events' : ''}`;
    line.append(...operationCells(stat));
    // Every operation has its requests in the Requests tab; one whose slowest request has a trace opens it there too.
    const requests = create('button', 'op-trace', 'Requests');
    requests.dataset.operation = stat.operation;
    if (stat.slowest?.traceId) requests.dataset.trace = stat.slowest.traceId;
    requests.title = `Show the recent requests of ${stat.operation} in the Requests tab${stat.slowest?.traceId ? `, with its slowest trace (${duration(stat.slowest.ms)})` : ''}`;
    requests.ariaLabel = `Show requests of ${stat.operation}`;
    const cells = [line, requests];
    for (const content of cells) {
      const wrap = create('span');
      wrap.role = 'cell';
      wrap.append(content);
      item.append(wrap);
    }
    return item;
  }

  /** The section, or nothing when the analysis has too few operations to compare. */
  function section(analysis: AnalysisResult): HTMLElement | undefined {
    const stats = analysis.operations ?? [];
    if (stats.length < MIN_OPERATIONS) return undefined;
    const total = Math.max(stats.length, analysis.totals?.operations ?? 0);
    const element = create('section', 'chart-section chart-wide');
    element.append(create('h3', '', `Requests · ${count(total)}`));
    const rows = sortOperations(stats, sort);
    const table = create('div', 'op-table');
    table.role = 'table';
    table.ariaLabel = 'Requests by operation';
    table.append(head());
    element.append(table);
    paging.pagedList(table, {
      id: 'operations',
      items: rows,
      page: ANALYSIS_PAGES.operations,
      total,
      cap: ANALYSIS_CAPS.operations,
      onMore: more,
      render: row,
    });
    return chrome.decorate(element, 'operations', 'Requests', () => ({
      head: ['Operation', 'Count', 'Errors', 'p50 ms', 'p95 ms', 'Total ms', 'Share'],
      rows: rows.map((stat) => [
        stat.operation,
        stat.count,
        stat.errors,
        stat.p50 ?? '',
        stat.p95 ?? '',
        Math.round(stat.totalMs),
        percent(stat.share, 1),
      ]),
    }));
  }

  return { section };
}
