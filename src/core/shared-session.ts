/**
 * Sources opened from a session a teammate shared. Their ids start with `shared:`, the session's own random id, and
 * then the id the source had where it was captured, so they never meet a local source's, and a search such as
 * `serverId:api` still finds them. What reacts to live logs asks here and passes them over.
 */
const PREFIX = 'shared:';
const SESSION = /^shared:[0-9a-f]{1,32}:/;
/** What a shared source's name starts with. */
export const SHARED_LABEL = 'Shared · ';

/** The start of every id of one opened session. */
export function sharedSessionPrefix(session: string): string {
  return `${PREFIX}${session}:`;
}

/** The part of a source or run id that says which opened session it is of; empty for a local one. */
export function sharedPrefixOf(id: string | undefined): string {
  return id?.startsWith(PREFIX) ? (SESSION.exec(id)?.[0] ?? PREFIX) : '';
}

/** Whether an event was opened from a shared session rather than captured here. */
export function fromSharedSession(event: { serverId?: string }): boolean {
  return event.serverId?.startsWith(PREFIX) ?? false;
}
