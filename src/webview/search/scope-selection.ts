import type { Snapshot } from '../../protocol/messages';
import type { ViewerState } from '../state';

/**
 * The source and run the logs are scoped to: chosen on the Sources rail, by a saved search, or from
 * the editor, and kept to those the latest snapshot still has.
 */
export function createScopeSelection(
  state: ViewerState,
  search: { clearAutocomplete(): void },
  table: { resetAutomaticColumns(): void },
  rail: { selectionChanged(sessions?: Snapshot['sessions']): void },
  connectionBar: { render(): void },
  saveState: () => void,
  /** The controls that act on the filter, such as Copy filtered results, follow it. */
  updateCopyResultsControl: () => void,
  requestInteraction: () => void,
) {
  let sources: Snapshot['servers'] = [];
  // Every run in the latest snapshot, and those of the selected source.
  let allSessions: Snapshot['sessions'] = [];
  let visibleSessions: Snapshot['sessions'] = [];

  /** The runs of a source; a container source (`<source>::<service>`) shares those of the source that printed it. */
  function sessionsFor(id: string): Snapshot['sessions'] {
    return allSessions.filter((session) => !id || session.serverId === id || id.startsWith(`${session.serverId}::`));
  }

  /** The selection changed outside the rail, such as by a saved search. */
  function updateScopeSelection(): void {
    visibleSessions = sessionsFor(state.selectedServer);
    rail.selectionChanged(visibleSessions);
    connectionBar.render();
    updateCopyResultsControl();
  }

  function selectSource(id: string, run = ''): void {
    search.clearAutocomplete();
    state.selectedServer = id;
    state.selectedSession = run;
    visibleSessions = sessionsFor(id);
    state.page = 0;
    state.lastRows = undefined;
    table.resetAutomaticColumns();
    saveState();
    rail.selectionChanged(visibleSessions);
    connectionBar.render();
    updateCopyResultsControl();
    requestInteraction();
  }

  function selectRun(id: string): void {
    state.selectedSession = id;
    state.page = 0;
    state.lastRows = undefined;
    state.filterChanged();
    saveState();
    rail.selectionChanged();
    updateCopyResultsControl();
    requestInteraction();
  }

  /**
   * The sources of a snapshot; true when the selected one is gone and the selection went back to all.
   *
   * @param named Runs once the sources are named, before the selection is checked.
   */
  function receiveServers(servers: Snapshot['servers'], named: () => void): boolean {
    sources = servers;
    named();
    const selectedServer = servers.some((server) => server.id === state.selectedServer) ? state.selectedServer : '';
    if (selectedServer === state.selectedServer) return false;
    state.selectedServer = selectedServer;
    state.selectedSession = '';
    return true;
  }

  /** The runs of a snapshot; true when the selected one is gone and the selection went back to all. */
  function receiveSessions(sessions: Snapshot['sessions']): boolean {
    allSessions = sessions;
    visibleSessions = sessionsFor(state.selectedServer);
    const selectedSession = visibleSessions.some((session) => session.id === state.selectedSession)
      ? state.selectedSession
      : '';
    if (selectedSession === state.selectedSession) return false;
    state.selectedSession = selectedSession;
    return true;
  }

  /** A source's name, by its id, once a snapshot has named it. */
  const sourceLabel = (id: string) => sources.find((server) => server.id === id)?.label ?? id;
  // A tuple, not an object: the minified panel script keeps property names, and the viewer names these.
  return [
    selectSource,
    selectRun,
    updateScopeSelection,
    receiveServers,
    receiveSessions,
    // The runs of the selected source.
    () => visibleSessions,
    sourceLabel,
  ] as const;
}
