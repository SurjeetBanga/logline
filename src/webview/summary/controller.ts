import type { AggregateGroup, AggregateResult } from '../../core/query/aggregate';
import { stageIndex } from '../../core/query/stage';
import type { AggregateMessage } from '../../protocol/aggregate-messages';
import { toTsv } from '../analysis/analysis-copy';
import { ANALYSIS_REFRESH_MS } from '../analysis/requests';
import { create, type Elements } from '../dom';
import type { EventScope } from '../event-scope';
import type { ViewerState } from '../state';
import type { WebviewApi } from '../types';
import { coverage, groupSearch, nothing, summaryTable, unlisted } from './text';
import { groupTable, singleValue, spoken } from './view';

/** The most groups the host lists, asked for by Show all. */
const ALL_GROUPS = 200;

/**
 * The summary a search ends in, such as `| p95(durationMs) by service`, shown where the rows are: a table of its
 * groups, or one number. Show logs, or choosing a group, shows the rows in its place, under a line that leads back.
 * As logs arrive it is asked for again as Analyze is, and only while it is on screen.
 */
export function createSummary(
  elements: Elements,
  state: ViewerState,
  api: WebviewApi,
  scope: EventScope,
  {
    search,
    onLogsTab,
    shown,
    emptyText,
    used,
  }: {
    search: { query(): string; setQuery(query: string, notify?: boolean): boolean };
    /** Whether the Logs tab is the one shown. */
    onLogsTab: () => boolean;
    /** The summary took the place of the rows. */
    shown: () => void;
    /** What the rows say for a connection with none, if it says something of its own. */
    emptyText: () => string | undefined;
    used: (action: 'summary_show' | 'summary_copy') => void;
  },
) {
  /** The summary the applied search ends in, as typed after its `|`, or none. */
  let stage = '';
  /** Whether the rows show in the summary's place. */
  let rows = false;
  /** After a group was chosen: the search before it, the one it made, and the group's name. */
  let chosen: { from: string; to: string; name: string } | undefined;
  let limit: number | undefined;
  let result: AggregateResult | undefined;
  let error: string | undefined;
  /** What the shown result answers, and what was asked for last. */
  let answered = '';
  let asked = '';
  let requestId = 0;
  let pending = false;
  let loadedAt = -Infinity;
  let refresh: ReturnType<typeof setTimeout> | undefined;
  /** Logs arrived since the last request. */
  let stale = false;
  let retained: string | undefined;
  /** The first answer since the reader changed the search is read out. */
  let announce = false;
  /** The group whose button the Tab key reaches. */
  let active: string | undefined;
  /** After Show all: which group is the first that was not listed before. */
  let expanded: number | undefined;
  let counted = false;

  const body = elements.summaryBody;
  const visible = () => stage !== '' && !rows && onLogsTab() && !document.hidden;
  const filters = () => ({
    query: search.query(),
    levels: state.currentLevels(),
    serverId: state.selectedServer || undefined,
    sessionId: state.selectedSession || undefined,
    ...(limit ? { limit } : {}),
  });
  const say = (text: string) => (elements.summaryStatus.textContent = text);

  function ask(background = false): void {
    const params = filters();
    asked = JSON.stringify(params);
    announce ||= !background;
    if (!background) error = undefined;
    pending = true;
    stale = false;
    loadedAt = Date.now();
    api.postMessage({ type: 'aggregate', requestId: ++requestId, ...params });
  }

  /** The search, source, run, or levels may have changed, or the tab was opened. */
  function follow(): void {
    const query = search.query();
    const start = stageIndex(query);
    const next = start < 0 ? '' : query.slice(start + 1).trim();
    if (chosen?.to !== query) chosen = undefined;
    if (next !== stage) {
      stage = next;
      rows = false;
      limit = undefined;
      active = undefined;
      say('');
      if (stage) shown();
      else {
        // An answer still on its way is for a summary no longer asked for.
        requestId++;
        pending = false;
        result = error = undefined;
        asked = answered = '';
      }
    }
    if (visible() && (stale || asked !== JSON.stringify(filters()))) ask();
    draw();
  }

  /** Shows the rows in the summary's place, or the summary again. */
  function show(next: 'rows' | 'summary'): void {
    if (!stage || rows === (next === 'rows')) return;
    rows = next === 'rows';
    say('');
    if (!rows) {
      shown();
      // The filters may have changed since, while the rows showed.
      if (answered !== JSON.stringify(filters())) result = error = undefined;
    }
    follow();
  }

  /** Logs arrived or were cleared: asked for again at most once per interval, as Analyze is. */
  function refreshSoon(): void {
    refresh ??= setTimeout(
      () => {
        refresh = undefined;
        if (!visible()) return;
        // An answer still on its way, or text being selected, is not interrupted; the next snapshot asks again.
        const selection = window.getSelection?.();
        const selecting = selection?.isCollapsed === false && body.contains(selection.anchorNode);
        if (!pending && !selecting) ask(true);
      },
      Math.max(0, loadedAt + ANALYSIS_REFRESH_MS - Date.now()),
    );
  }
  scope.track(() => clearTimeout(refresh));

  /** Each snapshot says which logs are kept; a source or run it no longer has may have changed the filters too. */
  function snapshot(basis: string): void {
    const now = `${basis}:${state.displayTimezone}`;
    stale ||= retained !== undefined && retained !== now;
    retained = now;
    if (!visible()) return;
    if (asked !== JSON.stringify(filters())) follow();
    else if (stale) refreshSoon();
  }

  function receive(data: AggregateMessage): void {
    // An older answer arriving late is for a search no longer applied.
    if (data.requestId !== requestId) return;
    pending = false;
    result = data.result;
    error = data.result ? undefined : (data.error ?? 'no answer');
    answered = asked;
    draw(true);
    // Read out once for each change of the search, not each time logs arrive.
    if (result && announce && visible()) elements.summarySpoken.textContent = nothing(result) ?? spoken(result);
    announce = false;
    if (result && !counted) {
      counted = true;
      used('summary_show');
    }
  }

  const nameOf = (group: AggregateGroup) => group.values.map((value) => value || '(empty)').join(', ');
  const keyOf = (group: AggregateGroup) => JSON.stringify(group.values);
  const buttons = () => [...body.querySelectorAll<HTMLElement>('.summary-group')];

  function draw(rebuild = false): void {
    const { summaryView, summaryTitle, summaryNote, summaryRows, summaryCopy } = elements;
    summaryView.hidden = !stage;
    if (stage) document.body.dataset.summary = rows ? 'rows' : 'shown';
    else delete document.body.dataset.summary;
    if (!stage) {
      body.replaceChildren();
      return;
    }
    // While another is on its way, the last one stays, under its own name.
    const current = result;
    const single = !rows && current !== undefined && !current.stage.by.length;
    const empty = current && nothing(current);
    summaryTitle.textContent = current?.stage.text ?? stage;
    // One number has the summary's name under it.
    summaryTitle.hidden = single && !empty;
    summaryRows.textContent = rows ? (chosen ? 'Back to all groups' : 'Show summary') : 'Show logs';
    body.hidden = rows;
    summaryCopy.hidden = rows || !current || Boolean(empty);
    summaryCopy.textContent = single ? 'Copy value' : 'Copy table';
    if (rows) {
      summaryNote.textContent = chosen ? `Logs of ${chosen.name}` : '';
      return;
    }
    body.ariaBusy = String(!current);
    if (!current) {
      summaryNote.textContent = error ? `Could not summarize these logs: ${error}` : 'Counting…';
      body.replaceChildren();
      return;
    }
    const plain = single && current.stage.fn === 'count' && !current.lacking;
    summaryNote.textContent = empty || plain ? '' : coverage(current);
    if (rebuild || !body.children.length) build(current, empty);
  }

  function build(current: AggregateResult, empty: string | undefined): void {
    const focused = body.contains(document.activeElement);
    if (empty) {
      const text = (!current.matched && emptyText()) || empty;
      body.replaceChildren(create('p', 'summary-empty', text));
    } else if (!current.stage.by.length) {
      const missed = !current.matched && create('p', 'summary-empty', emptyText() ?? 'No logs match this search.');
      body.replaceChildren(singleValue(current, state.displayTimezone), ...(missed ? [missed] : []));
    } else {
      const query = search.query();
      const parts: HTMLElement[] = [
        groupTable(current, state.displayTimezone, (group) => groupSearch(query, current, group).reason),
      ];
      const rest = unlisted(current);
      if (rest) {
        const footer = create('p', 'summary-more', rest);
        if (!limit) {
          const all = create(
            'button',
            'link-button',
            current.totalGroups > ALL_GROUPS ? `Show ${ALL_GROUPS}` : 'Show all',
          );
          all.id = 'summaryAll';
          footer.append(all);
        }
        parts.push(footer);
      }
      body.replaceChildren(...parts);
      const at = expanded ?? current.groups.findIndex((group) => keyOf(group) === active);
      if (expanded !== undefined && current.groups[at]) active = keyOf(current.groups[at]);
      expanded = undefined;
      const reachable = buttons()[Math.max(0, at)];
      if (reachable) reachable.tabIndex = 0;
      // The rows were replaced under the reader: the same group keeps the focus.
      if (focused) reachable?.focus({ preventScroll: true });
    }
  }

  function focusRow(index: number): void {
    const all = buttons();
    const next = all[Math.max(0, Math.min(all.length - 1, index))];
    if (!next || !result) return;
    for (const button of all) button.tabIndex = button === next ? 0 : -1;
    active = keyOf(result.groups[all.indexOf(next)]);
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function choose(group: AggregateGroup): void {
    const from = search.query();
    const choice = groupSearch(from, result!, group);
    if (choice.query === undefined) {
      say(choice.reason);
      return;
    }
    active = keyOf(group);
    rows = true;
    say('');
    if (search.setQuery(choice.query, true)) chosen = { from, to: search.query(), name: nameOf(group) };
    else rows = false;
    draw();
    // The row chosen is gone; the way back takes its place for the keyboard.
    if (rows) elements.summaryRows.focus({ preventScroll: true });
  }

  scope.click(elements.summaryRows, () => {
    if (!rows) return show('rows');
    const back = chosen?.from;
    chosen = undefined;
    // The group's own filters go, so every group is there again.
    if (back !== undefined) search.setQuery(back, true);
    show('summary');
  });
  scope.click(elements.summaryCopy, () => {
    if (!result) return;
    const single = !result.stage.by.length;
    navigator.clipboard.writeText(single ? String(result.groups[0].value ?? '') : toTsv(summaryTable(result))).then(
      () => {
        say('Copied');
        used('summary_copy');
      },
      () => say('Could not copy'),
    );
  });
  scope.click(body, (event) => {
    const target = event.target as HTMLElement;
    if (target.closest('#summaryAll')) {
      limit = ALL_GROUPS;
      // The first group that was not listed yet takes the focus the link loses.
      expanded = result?.groups.length;
      ask();
      return;
    }
    const row = target.closest<HTMLElement>('tr[data-group]');
    if (!row || !result) return;
    // A drag that selects text to copy does not choose the row.
    if (!target.closest('button') && window.getSelection?.()?.isCollapsed === false) return;
    choose(result.groups[Number(row.dataset.group)]);
  });
  scope.listen(body, 'keydown', (event) => {
    const at = buttons().indexOf(event.target as HTMLElement);
    if (at < 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: Infinity }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    focusRow(next);
  });

  return { follow, snapshot, receive, showRows: () => show('rows') };
}
