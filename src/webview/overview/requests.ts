import type { OverviewRequests, OverviewRequestStat } from '../../protocol/overview';
import { section, shortCount, type Ctx } from './dom';
import { icons } from './menu';

// The Requests section: what the local app served, newest first, with its status, how often, and how long it took;
// narrowed to the failed or slow ones with a chip, and a click from its logs or its trace.

export type RequestFilter = 'all' | 'failed' | 'slow';

/** The most requests listed before **Show more**. */
export const REQUESTS_SHOWN = 5;

/** How long a request took: 38ms, 1.2s. */
export function msText(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
}

/** What a status is coloured as: success, a client error, or failed. */
export function statusKind(request: OverviewRequestStat): 'ok' | 'warn' | 'bad' {
  if (request.failed) return 'bad';
  return request.status !== undefined && request.status >= 400 ? 'warn' : 'ok';
}

export function filterRequests(requests: OverviewRequests, filter: RequestFilter): OverviewRequestStat[] {
  if (filter === 'failed') return requests.list.filter((request) => request.failed);
  if (filter === 'slow') return requests.list.filter((request) => request.slow);
  return requests.list;
}

export function requestsSection(ctx: Ctx, requests: OverviewRequests) {
  const { dom, host, state, ui } = ctx;
  const { el, text, keyed, svg } = dom;
  const filter = state.requestsFilter;

  const chip = (value: RequestFilter, name: string, count: number) => {
    const button = keyed(
      el(
        'button',
        `chip${value === 'failed' ? ' chip-failed' : ''}`,
        text('', name),
        text('chip-count', shortCount(count)),
      ),
      `requests:${value}`,
    );
    button.setAttribute('aria-pressed', String(filter === value));
    button.title =
      value === 'all'
        ? 'Every request'
        : value === 'failed'
          ? 'Requests that failed'
          : 'Requests that took a second or longer';
    button.addEventListener('click', () => {
      state.requestsFilter = value;
      ui.requestsAll = false;
      ctx.persist();
      ctx.draw();
    });
    return button;
  };

  const shown = filterRequests(requests, filter);
  const listed = ui.requestsAll ? shown : shown.slice(0, REQUESTS_SHOWN);
  const more = shown.length - listed.length;
  const traced = listed.some((request) => request.trace);

  const row = (request: OverviewRequestStat) => {
    const open = keyed(
      el(
        'button',
        'row-main',
        text(`req-status ${statusKind(request)}`, request.status !== undefined ? String(request.status) : '—'),
        text('grow label req-operation', request.operation),
        request.count > 1 && text('req-count', `×${shortCount(request.count)}`),
        request.ms !== undefined && text(`req-ms${request.slow ? ' slow' : ''}`, msText(request.ms)),
      ),
      `request:${request.operation}`,
    );
    open.title = [
      request.operation,
      [
        request.status !== undefined && `status ${request.status}`,
        request.ms !== undefined && msText(request.ms),
        `${request.count.toLocaleString()} ${request.count === 1 ? 'time' : 'times'}`,
      ]
        .filter(Boolean)
        .join(' · '),
      'Show its logs',
    ].join('\n');
    open.addEventListener('click', () => host.post({ type: 'showRequest', operation: request.operation }));
    const line = el('div', 'row source', open);
    if (request.trace) {
      const trace = keyed(el('button', 'run-action', svg('', ...icons.trace)), `trace:${request.operation}`);
      trace.title = 'Open its newest trace';
      trace.setAttribute('aria-label', `Open the trace of ${request.operation}`);
      trace.addEventListener('click', () =>
        host.post({ type: 'showRequest', operation: request.operation, trace: true }),
      );
      line.append(trace);
    } else if (traced) line.append(el('span', 'trace-space'));
    return line;
  };

  const toggle =
    shown.length > REQUESTS_SHOWN &&
    dom.linkButton('requests-more', more > 0 ? `Show ${more} more` : 'Show fewer', () => {
      ui.requestsAll = more > 0;
      ctx.draw();
    });
  const empty = filter === 'failed' ? 'No failed requests' : filter === 'slow' ? 'No slow requests' : 'No requests';

  const chips = el(
    'div',
    'chips',
    chip('all', 'All', requests.total),
    chip('failed', 'Failed', requests.failed),
    chip('slow', 'Slow', requests.slow),
  );
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-label', 'Show requests');
  return section(
    ctx,
    { id: 'requests', title: 'Requests', badge: shortCount(requests.total) },
    chips,
    ...(listed.length === 0 ? [el('div', 'note', empty)] : listed.map(row)),
    toggle && el('div', 'requests-more', toggle),
  );
}
