import { fixLabel, integrationRemedy } from '../../core/integration-cause';
import { unreadableTerminalText } from '../../core/shell-integration';
import type { RowEvent, Snapshot } from '../../protocol/messages';
import { setLabel, type Elements } from '../dom';
import type { EventScope } from '../event-scope';
import type { ViewerState } from '../state';
import type { createTable } from './controller';

const HOLD_AFTER_MOVE_MS = 2000;

/**
 * Live and Browse, and the pager: whether the table follows new logs, the line that says which,
 * the Older and Newer pages, and the rows of each snapshot put on screen.
 */
export function createLive(
  elements: Elements,
  state: ViewerState,
  scope: EventScope,
  {
    scrollViewport,
    table,
    numberFormat,
    request,
    requestInteraction,
    saveState,
    connectionBar,
    shown,
  }: {
    scrollViewport: HTMLElement;
    table: ReturnType<typeof createTable>;
    numberFormat: Intl.NumberFormat;
    request: (force?: boolean) => void;
    requestInteraction: () => void;
    saveState: () => void;
    /** What the empty table says for a connection, if it says something of its own. */
    connectionBar: { emptyText(): string | undefined };
    /** Each snapshot's count of retained logs, once its rows are on screen rather than held. */
    shown: (total: number) => void;
  },
) {
  let pointerOverRows = false;
  let heldEvents: RowEvent[] | undefined;
  let heldTotal = 0;
  let lastPointerMove = 0;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;

  // While following live, new rows push the table up every refresh, so a row
  // can move away between pointing at it and clicking. Hold the rows while the
  // pointer moves over them, and catch up once it rests for a moment or
  // leaves, so a pointer parked on the table does not freeze the view.
  function holdingLive() {
    return (
      pointerOverRows && Date.now() - lastPointerMove < HOLD_AFTER_MOVE_MS && state.following && !state.selectedSort
    );
  }
  function pointerMoved() {
    pointerOverRows = true;
    lastPointerMove = Date.now();
    if (!holdTimer) holdTimer = setTimeout(checkHold, HOLD_AFTER_MOVE_MS);
  }
  // One timer per pause in movement, not per pointermove.
  function checkHold() {
    holdTimer = undefined;
    const rested = Date.now() - lastPointerMove;
    if (pointerOverRows && rested < HOLD_AFTER_MOVE_MS) {
      holdTimer = setTimeout(checkHold, HOLD_AFTER_MOVE_MS - rested);
      return;
    }
    releaseHeld();
  }
  scope.listen(scrollViewport, 'pointerenter', pointerMoved);
  scope.listen(scrollViewport, 'pointermove', pointerMoved);
  scope.listen(scrollViewport, 'pointerleave', () => {
    pointerOverRows = false;
    releaseHeld();
  });
  function releaseHeld() {
    const events = heldEvents;
    heldEvents = undefined;
    if (events && state.following) {
      state.lastRows = events.map((event) => event.id).join(',');
      table.renderRows(events);
      elements.empty.hidden = events.length > 0;
      if (events.length) elements.emptyActions.hidden = elements.emptyUnreadable.hidden = true;
      table.scheduleRenderWindow(true);
      shown(heldTotal);
    }
    updateModeLabel();
  }

  function updateFollowControl() {
    elements.follow.ariaPressed = String(state.following);
    elements.follow.ariaLabel = state.following ? 'Live updates' : 'Browse retained history';
    elements.follow.title = state.following
      ? 'Live: new logs appear as they arrive. Click to stop following and browse history.'
      : 'Browsing history: the table stays where it is. Click to follow live logs.';
    elements.follow.dataset.mode = state.following ? 'live' : 'browse';
    setLabel(elements.follow, state.following ? 'Live' : 'Browse');
  }

  function updateModeLabel() {
    const older = state.selectedSort ? 'Next page' : 'Older page';
    const newer = state.selectedSort ? 'Previous page' : 'Newer page';
    elements.older.ariaLabel = older;
    elements.older.title = older;
    elements.newer.ariaLabel = newer;
    elements.newer.title = newer;
    elements.mode.textContent = state.selectedSort
      ? `Sorted ${state.selectedSortDirection === 'asc' ? 'ascending' : 'descending'}${state.following ? ' · Live updates' : ''}`
      : state.following
        ? heldEvents
          ? 'Live · new rows held while you point at the table'
          : 'Live · newest 1,000'
        : state.newestFirst && state.page === 0 && state.before !== undefined && state.newest > state.before
          ? 'Browsing · newer logs arrived — scroll to the top for Live'
          : 'Browsing retained history';
    elements.mode.className = state.following ? 'live-mode' : '';
    // Plain Live is what the Live button already says; anything else is worth a word.
    elements.mode.hidden = state.following && !heldEvents && !state.selectedSort;
  }

  function setFollowing(value: boolean) {
    state.setFollowing(value);
    updateFollowControl();
    updateModeLabel();
  }

  function resumeLive() {
    state.resume();
    saveState();
    table.updateColumns(table.automaticColumns, true);
    updateFollowControl();
    updateModeLabel();
    request(true);
    table.scheduleRenderWindow(true);
  }
  scope.click(elements.follow, () => {
    if (!state.following) resumeLive();
    else {
      setFollowing(false);
      updateFollowControl();
      request(true);
    }
  });
  // With the newest on top, Live sits at the top of the table. Scrolling down
  // to read stops it, so rows hold still instead of being pushed down by new
  // ones; scrolling back to the top resumes it.
  let lastScrollTop = 0;
  scope.listen(scrollViewport, 'scroll', () => {
    const top = scrollViewport.scrollTop;
    const wasAtTop = lastScrollTop <= 1;
    lastScrollTop = top;
    if (!state.newestFirst || state.selectedSort) return;
    if (state.following && top > 1) setFollowing(false);
    else if (!state.following && top <= 1 && !wasAtTop && state.page === 0) resumeLive();
  });
  scope.click(elements.older, () => {
    if (state.following) setFollowing(false);
    state.page = Math.min(state.pages - 1, state.page + 1);
    requestInteraction();
  });

  scope.click(elements.newer, () => {
    state.page = Math.max(0, state.page - 1);
    requestInteraction();
  });

  /** A snapshot's rows of the filter shown: on screen now, or held while the pointer moves over the table. */
  function receiveRows(data: Snapshot, rows: RowEvent[]): void {
    // A changed filter clears `lastRows`; its first answer is what was asked for, so it is shown at once.
    if (state.lastRows !== undefined && holdingLive()) {
      // New rows of the same filter would move under the pointer; show them when it leaves the table.
      heldEvents = rows;
      heldTotal = data.total ?? 0;
      updateModeLabel();
      return;
    }
    heldEvents = undefined;
    state.page = data.page ?? 0;
    state.pages = data.pages ?? 1;
    const matched = data.matched ?? 0;
    elements.page.textContent = matched
      ? `${numberFormat.format(matched)} match${matched === 1 ? '' : 'es'}`
      : data.total
        ? 'No matches'
        : 'No logs yet';
    elements.pageNumber.textContent = `${state.page + 1} / ${state.pages}`;
    // One page needs no pager.
    if (elements.pageNumber.parentElement) elements.pageNumber.parentElement.hidden = state.pages <= 1;
    // With nothing captured the table has no header to show, only the ways to get logs in.
    if (document.body) document.body.dataset.empty = String(!data.total);
    elements.older.disabled = state.page >= state.pages - 1;
    elements.newer.disabled = state.page === 0;
    // A partial refresh that added nothing returns the same array.
    if (rows !== table.events || state.lastRows === undefined) {
      const signature = rows.map((event) => event.id).join(',');
      if (signature !== state.lastRows) {
        state.lastRows = signature;
        table.renderRows(rows);
      }
    }
    elements.empty.hidden = rows.length > 0;
    elements.rowHint.hidden = state.rowHintDismissed || !rows.length;
    const connectionEmpty = connectionBar.emptyText();
    elements.empty.textContent =
      connectionEmpty ??
      (data.total
        ? 'No matching events in retained history.'
        : data.captureTerminals
          ? 'Capture is on. Run your app in a terminal, or press F5, and its logs appear here.'
          : 'Nothing captured yet. Press F5 to debug your app, run a command through Logline, or capture your terminals.');
    // Nothing captured at all: offer the ways in, not only a sentence about them, capture only while it is off.
    const nothing = !rows.length && !data.total && connectionEmpty === undefined;
    elements.emptyActions.hidden = !nothing;
    elements.emptyCapture.hidden = data.captureTerminals;
    // Capture is on, but a terminal's shell integration never started: say why nothing arrives, and what to do.
    const unreadable = data.captureStatus?.unreadable;
    const blind = nothing && data.captureTerminals && Boolean(unreadable);
    elements.emptyUnreadable.hidden = !blind;
    elements.empty.hidden ||= blind;
    // Running a command through Logline captures it whatever the capture setting, so it leads.
    elements.emptyShellDocs.hidden = !blind;
    // What fixes the cause found leads: turning the setting on, else a PowerShell Logline can read when one can be
    // opened here, else loading shell integration from the profile, else running a command through Logline.
    const status = data.captureStatus;
    const fixable = blind && status?.shell === 'powershell' && Boolean(status.fixable);
    const remedy = blind ? integrationRemedy(status?.cause, fixable, status?.profileRuns) : undefined;
    const fix = remedy?.fix;
    const powershell = Boolean(remedy?.powershell);
    elements.emptyPowershell.hidden = !powershell;
    elements.emptyShellFix.hidden = !fix;
    if (fix) elements.emptyShellFix.textContent = fixLabel(fix);
    elements.emptyShellFix.classList.toggle('empty-primary', Boolean(fix) && !powershell);
    elements.emptyRunCommand.classList.toggle('empty-primary', !powershell && !fix);
    if (blind) {
      const text = unreadableTerminalText(unreadable!, status?.shell ?? 'posix', fixable, status);
      elements.emptyUnreadableTitle.textContent = text.title;
      elements.emptyUnreadableDetail.textContent = text.detail;
    }
    if (state.following && !state.selectedSort) table.scheduleRenderWindow(true);
    shown(data.total ?? 0);
  }

  // A tuple, not an object: the minified panel script keeps property names, and the viewer names these.
  return [updateFollowControl, updateModeLabel, setFollowing, receiveRows, () => clearTimeout(holdTimer)] as const;
}
