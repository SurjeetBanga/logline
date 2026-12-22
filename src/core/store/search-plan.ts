import { matchesQuery, parseQuery, usesChangedScope, type ParsedQuery, type Token } from '../query/query';
import { filterText, parseStage, stageIndex, type Stage } from '../query/stage';
import type { LogEvent } from '../types';
import type { ChangeScopeLike, PageOptions } from './types';

/** The longest search the store reads; the rest is ignored. */
export const MAX_QUERY = 256;

/** A search as the store reads it: the text of its filters, cut to `MAX_QUERY`, and the parsed query. */
export interface Search {
  text: string;
  parsed: ParsedQuery;
  /** The summary it ends in, which chooses no logs. */
  stage?: Stage;
}

/** Parse a search, throwing the error of an invalid regular expression or summary stage. */
export function parseSearch(query: string): Search {
  const text = query.slice(0, MAX_QUERY);
  const parsed: ParsedQuery = parseQuery(text);
  const invalidQuery = parsed.flat().find((token) => token.regexError)?.regexError;
  if (invalidQuery) throw new Error(invalidQuery);
  const start = stageIndex(text);
  if (start < 0) return { text, parsed };
  const { stage, error } = parseStage(text.slice(start));
  if (error !== undefined) throw new Error(error);
  return { text: filterText(text), parsed, stage };
}

/** Whether a search has a `last:` window, which slides with the wall clock. */
export function isRelative(parsed: ParsedQuery): boolean {
  return parsed.some((group) => group.some((token) => token.canonical === 'last'));
}

/** The value of a search that is one plain `serverId:` term, which one source's index can answer. */
export function soleServerTerm(parsed: ParsedQuery): string | undefined {
  const token: Token | undefined = parsed.length === 1 && parsed[0].length === 1 ? parsed[0][0] : undefined;
  return token?.field === 'serverId' && !token.negate && !token.compare && token.regex === undefined && token.value
    ? token.value
    : undefined;
}

/** What a filter's cached matches were computed for. */
export function matchKey(
  search: Search,
  { serverId, levels, sessionId, sessionIds, from, to }: PageOptions,
  before: number,
  changeScope: ChangeScopeLike | undefined,
): string {
  // A `changed:` term answers differently once the diff changes, so its
  // version is part of what the cached matches were computed for.
  return JSON.stringify([
    search.text,
    serverId?.toLowerCase() ?? null,
    levels ? [...levels].sort() : null,
    sessionId ?? null,
    sessionIds ? [...sessionIds].sort() : null,
    from ?? null,
    to ?? null,
    Number.isFinite(before) ? before : null,
    usesChangedScope(search.parsed) ? (changeScope?.version ?? null) : null,
  ]);
}

// Builds the row predicate once per query rather than re-deriving the
// lowercased server id and level lookup for every event in the ring.
export function rowFilter(
  { sessionId, sessionIds, from, to, serverId, levels }: PageOptions,
  before: number,
  parsedQuery: ParsedQuery,
  scope: ChangeScopeLike | undefined,
): (event: LogEvent) => boolean {
  const levelSet = levels ? new Set(levels) : undefined;
  const levelMatches = (level: string) => !levelSet || levelSet.has(level);
  const wantedServer = serverId?.toLowerCase();
  const wantedSessions = sessionIds === undefined ? undefined : new Set(sessionIds);
  const queryNow = isRelative(parsedQuery) ? Date.now() : undefined;
  const changed = scope && ((event: LogEvent) => scope.matches(event));
  return (event) =>
    event.id <= before &&
    (sessionId === undefined || event.sessionId === sessionId) &&
    (wantedSessions === undefined || wantedSessions.has(event.sessionId ?? '*')) &&
    (from === undefined || (event.timestampMs ?? 0) >= from) &&
    (to === undefined || (event.timestampMs ?? 0) <= to) &&
    (wantedServer === undefined || event.serverId?.toLowerCase() === wantedServer) &&
    levelMatches(event.level) &&
    matchesQuery(event, parsedQuery, queryNow, changed);
}
