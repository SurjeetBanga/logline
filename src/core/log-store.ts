import { sortEvents } from './event-order';
import { ANALYSIS_PAGES, type AnalysisLimits, type SeriesSpec } from './analysis-limits';
import {
  analyzeEvents,
  findPatterns,
  groupErrors,
  type AnalysisResult,
  type ErrorGroup,
  type LogPattern,
} from './log-analysis';
import { fromSharedSession } from './shared-session';
import type { LogEvent } from './types';
import { aggregateEvents, type AggregateResult } from './query/aggregate';
import { completionTarget } from './query/query-completion';
import { BUILTIN_FIELDS, chooseColumns, fieldCollator } from './store/columns';
import { FieldShapes } from './store/field-shapes';
import {
  clampPage,
  identity,
  MAX_REVERSE_PAGE,
  PAGE_SIZE,
  pageCount,
  pickFields,
  sortMatches,
  type PageCache,
  type SortedCache,
} from './store/paging';
import { isRelative, matchKey, MAX_QUERY, parseSearch, rowFilter, soleServerTerm } from './store/search-plan';
import {
  findServerKey,
  indexedEvents,
  indexedEventsReverse,
  indexesOf,
  ServerIndex,
  upperBound,
  type Slot,
} from './store/server-index';
import type { ChangeScopeLike, PageOptions, PageResult, Stats, SuggestedValue } from './store/types';
import { newTally, tallyEvent, topValues, type TalliedValue, type ValueTally } from './store/value-tally';

export type { AnalysisResult, ErrorGroup, LogPattern } from './log-analysis';
export type { ChangeScopeLike, PageOptions, PageResult, Stats, SuggestedValue } from './store/types';

// The retention ring and everything that must change with it: per-source indexes,
// field shapes, the autocomplete tally, and the query caches. ./store holds the
// pieces that do not read the ring: those structures, search plans, and paging.
export class LogStore {
  maxRows: number;
  maxBytes: number;
  slots!: (Slot | undefined)[];
  head!: number;
  size!: number;
  bytes!: number;
  total!: number;
  discarded!: number;
  truncated!: number;
  /** Events of `total` opened from a shared session rather than captured here. */
  private opened!: number;
  /** The field shapes of retained events, and the field names they hold. */
  private fieldShapes!: FieldShapes;
  serverIndex!: Map<string, ServerIndex>;
  private pageCache: PageCache | undefined;
  private sortedCache?: SortedCache;
  /** The values of the field being autocompleted, counted as events come and go. */
  private valueTally?: ValueTally;
  /** JSON error id to the id of the crash attached to it, while both are retained. */
  private attached!: Map<number, number>;
  /** Which events came from changed code; without one, none did. */
  changeScope?: ChangeScopeLike;

  /** Every field a retained event has. */
  get columnCache(): Set<string> {
    return this.fieldShapes.names;
  }

  constructor(maxRows = 100000, maxBytes = 100 * 1024 * 1024) {
    this.maxRows = maxRows;
    this.maxBytes = maxBytes;
    this.clear();
  }

  clear(): void {
    this.slots = Array<Slot | undefined>(this.maxRows);
    this.head = 0;
    this.size = 0;
    this.bytes = 0;
    this.total = 0;
    this.discarded = 0;
    this.truncated = 0;
    this.opened = 0;
    this.fieldShapes = new FieldShapes();
    this.serverIndex = new Map();
    this.pageCache = undefined;
    this.sortedCache = undefined;
    this.valueTally = undefined;
    this.attached = new Map();
  }

  /**
   * Clear every event but those `keeps` holds on to, which stay in their order and count as all that was received.
   * Without one to keep, this is `clear()`.
   */
  clearExcept(keeps: (event: LogEvent) => boolean): void {
    const kept: Slot[] = [];
    for (let i = 0; i < this.size; i++) {
      const slot = this.slots[(this.head + i) % this.maxRows]!;
      if (keeps(slot.event)) kept.push(slot);
    }
    this.clear();
    for (const slot of kept) {
      this.insertSlot(slot);
      this.total++;
      if (slot.event.truncated) this.truncated++;
    }
  }

  private evictOldest(): void {
    const evicted = this.slots[this.head]!;
    if (this.valueTally) this.noteTally(evicted.event, -1);
    this.bytes -= evicted.bytes;
    const serverId = evicted.event.serverId;
    const index = serverId === undefined ? undefined : this.serverIndex.get(serverId);
    const shape = evicted.shape;
    if (shape && --shape.count === 0) this.fieldShapes.release(shape);
    // Release cached event references immediately, even while the viewer is hidden.
    const cache = this.pageCache;
    if (cache?.matches[cache.start]?.id === evicted.event.id) cache.matches[cache.start++] = undefined;
    if (evicted.event.attachedTo !== undefined) this.attached.delete(evicted.event.attachedTo);
    const sorted = this.sortedCache;
    if (sorted && ++sorted.stale * 4 > sorted.keys.length) this.sortedCache = undefined;
    if (serverId !== undefined) {
      const sessionKey = evicted.event.sessionId ?? '*';
      const sessionCount = index?.sessions.get(sessionKey);
      if (sessionCount !== undefined) {
        if (sessionCount > 1) index!.sessions.set(sessionKey, sessionCount - 1);
        else index!.sessions.delete(sessionKey);
      }
      index?.shift();
      if (index?.length === 0) this.serverIndex.delete(serverId);
    }
    this.slots[this.head] = undefined;
    this.head = (this.head + 1) % this.maxRows;
    this.size--;
    this.discarded++;
  }

  private insertSlot(slot: Slot): void {
    this.slots[(this.head + this.size) % this.maxRows] = slot;
    const serverId = slot.event.serverId;
    let index: ServerIndex | undefined;
    if (serverId !== undefined) {
      index = this.serverIndex.get(serverId);
      if (!index) {
        index = new ServerIndex();
        this.serverIndex.set(serverId, index);
      }
      index.push(slot);
      const sessionKey = slot.event.sessionId ?? '*';
      index.sessions.set(sessionKey, (index.sessions.get(sessionKey) ?? 0) + 1);
    }
    const shape = this.fieldShapes.of(slot.event.fields, index, serverId);
    slot.shape = shape;
    if (shape && shape.count++ === 0) this.fieldShapes.hold(shape);
    if (slot.event.attachedTo !== undefined) this.attached.set(slot.event.attachedTo, slot.event.id);
    this.size++;
    this.bytes += slot.bytes;
    if (this.valueTally) this.noteTally(slot.event, 1);
  }

  /** Keep the autocompleted field's counts current; drop them once a ring's worth of events passed unasked. */
  private noteTally(event: LogEvent, delta: 1 | -1): void {
    const tally = this.valueTally!;
    if (++tally.untouched > this.maxRows) this.valueTally = undefined;
    else tallyEvent(tally, event, delta);
  }

  add(event: LogEvent): void {
    this.total++;
    if (event.truncated) this.truncated++;
    let bytes = 256;
    for (const key in event) {
      const value = (event as unknown as Record<string, unknown>)[key];
      if (typeof value === 'string') bytes += value.length * 2;
    }
    // Flattened fields retain their own keys, values and property slots. Raw
    // text alone significantly undercounts wide records and nested aliases.
    for (const key in event.fields) {
      const value = event.fields[key];
      bytes += 32 + key.length * 2 + (typeof value === 'string' ? value.length * 2 : 8);
    }
    for (const dependency of event.dependencies ?? []) bytes += 8 + dependency.length * 2;
    if (event.location) bytes += 48 + event.location.file.length * 2;
    if (bytes > this.maxBytes) {
      this.discarded++;
      return;
    }
    while (this.size && (this.size === this.maxRows || this.bytes + bytes > this.maxBytes)) this.evictOldest();
    // Created with every property it will have, so V8 keeps them in the object itself.
    this.insertSlot({ event, bytes, shape: undefined });
  }

  /** Add an event of a shared session, which is searched like any other but was not captured here. */
  addShared(event: LogEvent): void {
    this.opened++;
    this.add(event);
  }

  /** How many events this window captured or imported, leaving out those of shared sessions. */
  get captured(): number {
    return this.total - this.opened;
  }

  /** How many retained events came from shared sessions. */
  get sharedRetained(): number {
    let count = 0;
    for (const [serverId, index] of this.serverIndex) if (fromSharedSession({ serverId })) count += index.length;
    return count;
  }

  // Ids increase monotonically along the ring, so the newest page can be found
  // without scanning every retained event.
  find(id: number): LogEvent | undefined {
    let low = 0;
    let high = this.size - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const event = this.slots[(this.head + middle) % this.maxRows]!.event;
      if (event.id === id) return event;
      if (event.id < id) low = middle + 1;
      else high = middle - 1;
    }
    return undefined;
  }

  /** The retained crash or stack trace attached to an event, if any (see crash-attach.ts). */
  attachedCrash(id: number): LogEvent | undefined {
    const crash = this.attached.get(id);
    return crash === undefined ? undefined : this.find(crash);
  }

  /** Retained events with an id above `id`, oldest first. */
  *eventsAfter(id: number): Generator<LogEvent> {
    const eventAt = (offset: number) => this.slots[(this.head + offset) % this.maxRows]!.event;
    for (let offset = upperBound(this.size, eventAt, id); offset < this.size; offset++) yield eventAt(offset);
  }

  // Neighbours are in capture order within the same process session, including
  // both streams and every level. Query filters intentionally do not apply.
  context(id: number): { events: LogEvent[]; server?: string; missing: boolean } {
    const anchor = this.find(id);
    if (!anchor) return { events: [], missing: true };
    const earlier: LogEvent[] = [];
    const later: LogEvent[] = [];
    // Unknown session boundaries cannot safely include neighbouring events.
    if (anchor.sessionId !== undefined) {
      const index = anchor.serverId === undefined ? undefined : this.serverIndex.get(anchor.serverId);
      const length = index?.length ?? this.size;
      const eventAt = index
        ? (offset: number) => index.items[index.start + offset]!.event
        : (offset: number) => this.slots[(this.head + offset) % this.maxRows]!.event;
      const after = upperBound(length, eventAt, id);
      // Seek to the anchor and stop as soon as each side has enough context.
      for (let i = after - 2; i >= 0 && earlier.length < 25; i--) {
        const event = eventAt(i);
        if (event.serverId === anchor.serverId && event.sessionId === anchor.sessionId) earlier.push(event);
      }
      for (let i = after; i < length && later.length < 25; i++) {
        const event = eventAt(i);
        if (event.serverId === anchor.serverId && event.sessionId === anchor.sessionId) later.push(event);
      }
    }
    return { events: [...earlier.reverse(), anchor, ...later].map(pickFields), server: anchor.server, missing: false };
  }

  // Re-home retained events into a new ring, dropping the oldest that no longer
  // fit. Used when the retention settings change without a window reload.
  resize(maxRows: number, maxBytes: number): void {
    const kept: Slot[] = [];
    for (let i = 0; i < this.size; i++) kept.push(this.slots[(this.head + i) % this.maxRows]!);
    const { total, discarded, truncated, opened } = this;
    this.maxRows = maxRows;
    this.maxBytes = maxBytes;
    this.clear();
    this.total = total;
    this.discarded = discarded;
    this.truncated = truncated;
    this.opened = opened;
    for (const slot of kept) {
      if (slot.bytes > this.maxBytes) {
        this.discarded++;
        continue;
      }
      while (this.size && (this.size === this.maxRows || this.bytes + slot.bytes > this.maxBytes)) this.evictOldest();
      this.insertSlot(slot);
    }
  }

  /**
   * Drop every retained event of a source, and of the container sources split
   * from it (`<source>::<service>`), compacting the ring once. Totals keep
   * counting them as received; they are not discarded for space.
   */
  removeSource(serverId: string): number {
    const belongs = (id: string | undefined) => id === serverId || (id?.startsWith(`${serverId}::`) ?? false);
    return this.removeWhere((event) => belongs(event.serverId));
  }

  /** Drop the logs of these runs; returns how many were removed. */
  removeSessions(sessionIds: ReadonlySet<string>): number {
    return this.removeWhere((event) => event.sessionId !== undefined && sessionIds.has(event.sessionId));
  }

  /**
   * Compact the ring in place, releasing only what the removed events held: the other sources keep their
   * indexes and shapes, so removing a small source costs one pass rather than re-adding every event.
   */
  private removeWhere(removes: (event: LogEvent) => boolean): number {
    const max = this.maxRows;
    let kept = 0;
    // The removed slots of each source, so only those sources' indexes change.
    let removed: Map<string, Set<Slot>> | undefined;
    for (let read = 0; read < this.size; read++) {
      const slot = this.slots[(this.head + read) % max]!;
      if (!removes(slot.event)) {
        if (kept !== read) this.slots[(this.head + kept) % max] = slot;
        kept++;
        continue;
      }
      this.bytes -= slot.bytes;
      const shape = slot.shape;
      if (shape && --shape.count === 0) this.fieldShapes.release(shape);
      if (slot.event.attachedTo !== undefined) this.attached.delete(slot.event.attachedTo);
      const serverId = slot.event.serverId;
      const index = serverId === undefined ? undefined : this.serverIndex.get(serverId);
      if (index) {
        removed ??= new Map();
        let slots = removed.get(serverId!);
        if (!slots) removed.set(serverId!, (slots = new Set()));
        slots.add(slot);
        const sessionKey = slot.event.sessionId ?? '*';
        const count = index.sessions.get(sessionKey) ?? 0;
        if (count > 1) index.sessions.set(sessionKey, count - 1);
        else index.sessions.delete(sessionKey);
      }
    }
    const count = this.size - kept;
    if (!count) return 0;
    for (let i = kept; i < this.size; i++) this.slots[(this.head + i) % max] = undefined;
    this.size = kept;
    for (const [serverId, slots] of removed ?? []) {
      const index = this.serverIndex.get(serverId)!;
      if (slots.size === index.length) {
        this.serverIndex.delete(serverId);
        continue;
      }
      index.items = index.items.slice(index.start).filter((slot) => !slots.has(slot!));
      index.start = 0;
    }
    this.pageCache = undefined;
    this.sortedCache = undefined;
    this.valueTally = undefined;
    return count;
  }

  page(options: PageOptions = {}): PageResult {
    const { serverId, levels, sort, sortDirection = 'asc', sessionId, sessionIds, from, to, full = false } = options;
    let { page = 0, before = Infinity } = options;
    if (!Number.isFinite(before)) before = Infinity;
    const search = parseSearch(options.query ?? '');
    const parsedQuery = search.parsed;
    // `levels` omitted means no filter (every level shown, the default —
    // matches the fast path below); an empty array is a deliberate "nothing
    // checked", which matches nothing.
    const canUseIndex =
      !sort && sessionId === undefined && sessionIds === undefined && from === undefined && to === undefined && !levels;
    const project = full ? identity : pickFields;
    if (!parsedQuery.length && canUseIndex) {
      if (serverId === undefined) {
        return this.indexedPage(
          this.size,
          (offset) => this.slots[(this.head + offset) % this.maxRows]!.event,
          page,
          before,
          project,
        );
      }
      const wantedServer = serverId.toLowerCase();
      const keys = [...this.serverIndex.keys()].filter((key) => key.toLowerCase() === wantedServer);
      // The filter is case-insensitive: multiple differently cased IDs must
      // use the general path so no matching server is silently omitted.
      if (keys.length <= 1) {
        const index = this.serverIndex.get(keys[0]);
        return this.indexedPage(
          index?.length ?? 0,
          (offset) => index!.items[index!.start + offset]!.event,
          page,
          before,
          project,
        );
      }
    }
    const serverTerm = serverId === undefined && canUseIndex ? soleServerTerm(parsedQuery) : undefined;
    if (serverTerm) {
      const key = findServerKey(this.serverIndex, serverTerm);
      const index = key !== undefined ? this.serverIndex.get(key) : undefined;
      if (index)
        return this.indexedPage(
          index.length,
          (offset) => index.items[index.start + offset]!.event,
          page,
          before,
          project,
        );
    }
    // A `last:5m` window slides with the wall clock, so its match set cannot be
    // carried between refreshes; every other filter is a pure function of the
    // retained events and is safe to keep.
    const relative = isRelative(parsedQuery);
    const key = matchKey(search, options, before, this.changeScope);
    const { matches, start } = this.matchingEvents(
      key,
      !relative,
      rowFilter(options, before, parsedQuery, this.changeScope),
      serverId,
    );
    const matched = matches.length - start;
    if (sort) {
      const sortKey = JSON.stringify([key, sort, sortDirection]);
      const cached = !relative && this.sortedCache?.key === sortKey ? this.sortedCache : undefined;
      const oldestId = this.size ? this.slots[this.head]!.event.id : Infinity;
      const sorted = sortMatches(cached, matches, start, oldestId, sort, sortDirection);
      const lastId = matches.length > start ? matches[matches.length - 1]!.id : -1;
      this.sortedCache = relative ? undefined : { key: sortKey, keys: sorted, lastId, stale: 0 };
      const sortedPages = pageCount(sorted.length);
      page = clampPage(page, sortedPages);
      return {
        events: sorted.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((entry) => project(entry.event)),
        page,
        pages: sortedPages,
        matched: sorted.length,
        ...this.stats(),
      };
    }
    const pages = pageCount(matched);
    page = clampPage(page, pages);
    // Each page is chronological; page zero is the newest page. `matches` is
    // oldest-first, so page N counts back from its end.
    const end = matched - page * PAGE_SIZE;
    const events = (matches.slice(start + Math.max(0, end - PAGE_SIZE), start + end) as LogEvent[]).map(project);
    return { events, page, pages, matched, ...this.stats() };
  }

  /**
   * Read a bounded newest-first page without building a complete match array.
   * At most `MAX_REVERSE_PAGE` events are read, whatever is asked for.
   */
  reversePage(options: PageOptions = {}, limit = 1000): { events: LogEvent[]; matched: number; hasMore: boolean } {
    const test = this.filterFor(options);
    const events: LogEvent[] = [];
    let matched = 0;
    const bounded = Math.max(1, Math.min(MAX_REVERSE_PAGE, Math.floor(limit)));
    for (const event of this.iterateEventsReverse(options.serverId)) {
      if (!test(event)) continue;
      matched++;
      if (events.length < bounded) events.push(event);
    }
    return { events, matched, hasMore: matched > events.length };
  }

  // Unfiltered pages only read their own rows. A frozen boundary is found
  // by binary search, so browsing history does not allocate a full match set.
  private indexedPage(
    length: number,
    eventAt: (offset: number) => LogEvent,
    page: number,
    before: number,
    project: (event: LogEvent) => LogEvent = pickFields,
  ): PageResult {
    const matched = before === Infinity ? length : upperBound(length, eventAt, before);
    const pages = pageCount(matched);
    page = clampPage(page, pages);
    const end = matched - page * PAGE_SIZE;
    const events: LogEvent[] = [];
    for (let i = Math.max(0, end - PAGE_SIZE); i < end; i++) events.push(project(eventAt(i)));
    return { events, page, pages, matched, ...this.stats() };
  }

  /** The row predicate of a search and its filters, for a scan of the whole ring or for events kept elsewhere. */
  filterFor(options: PageOptions): (event: LogEvent) => boolean {
    let before = options.before ?? Infinity;
    if (!Number.isFinite(before)) before = Infinity;
    return rowFilter(options, before, parseSearch(options.query ?? '').parsed, this.changeScope);
  }

  // The retained set only ever changes at its two ends: new events are appended
  // and the oldest are evicted. So when the same filter is re-run — which is
  // what every refresh tick does while logs stream — only the events that
  // arrived since the last run need testing, instead of the whole ring.
  private matchingEvents(
    key: string,
    cacheable: boolean,
    test: (event: LogEvent) => boolean,
    serverId?: string,
  ): Pick<PageCache, 'matches' | 'start'> {
    const newestId = this.size ? this.slots[(this.head + this.size - 1) % this.maxRows]!.event.id : -1;
    const cache = cacheable && this.pageCache?.key === key ? this.pageCache : undefined;
    if (cache) {
      const oldestId = this.size ? this.slots[this.head]!.event.id : Infinity;
      while (cache.start < cache.matches.length && cache.matches[cache.start]!.id < oldestId)
        cache.matches[cache.start++] = undefined;
      if (cache.start > 1024 && cache.start * 2 > cache.matches.length) {
        cache.matches = cache.matches.slice(cache.start);
        cache.start = 0;
      }
      let fresh = 0;
      while (
        fresh < this.size &&
        this.slots[(this.head + this.size - 1 - fresh) % this.maxRows]!.event.id > cache.lastId
      )
        fresh++;
      for (let i = this.size - fresh; i < this.size; i++) {
        const event = this.slots[(this.head + i) % this.maxRows]!.event;
        if (test(event)) cache.matches.push(event);
      }
      cache.lastId = newestId;
      return { matches: cache.matches, start: cache.start };
    }
    const matches: LogEvent[] = [];
    for (const event of this.iterateEvents(serverId)) if (test(event)) matches.push(event);
    if (cacheable) this.pageCache = { key, matches, start: 0, lastId: newestId };
    return { matches, start: 0 };
  }

  // Return every retained event in chronological order for explicit exports.
  // The normal viewer uses page() so a large store never crosses the webview
  // boundary in one message; exports are user initiated and intentionally
  // operate on the bounded retained set.
  all(options: PageOptions = {}): LogEvent[] {
    const events = this.scan(options).map((event) => ({
      ...event,
      fields: event.fields ? { ...event.fields } : event.fields,
    }));
    return options.sort ? sortEvents(events, options.sort, options.sortDirection ?? 'asc') : events;
  }

  /** Fixed capture-order snapshot for streaming exports. Callers must not mutate events. */
  exportEvents(options: PageOptions = {}): readonly LogEvent[] {
    return this.scan(options);
  }

  // Chronological references to the matching retained events. all() copies these
  // for export callers that hand events on to redaction and serialization; the
  // in-process readers below only ever read them, and cloning 100k events (and
  // their field maps) just to count them was most of what made analysis stall.
  private scan(options: PageOptions = {}): LogEvent[] {
    const test = this.filterFor(options);
    const events: LogEvent[] = [];
    for (const event of this.iterateEvents(options.serverId)) if (test(event)) events.push(event);
    return events;
  }

  /** Retained events in capture order: all of them, or a server's, compared without case. */
  private iterateEvents(serverId?: string): Iterable<LogEvent> {
    return serverId === undefined ? this.ringEvents() : indexedEvents(indexesOf(this.serverIndex, serverId));
  }

  private *ringEvents(): Generator<LogEvent> {
    for (let i = 0; i < this.size; i++) yield this.slots[(this.head + i) % this.maxRows]!.event;
  }

  /** Retained events newest first, for a reader that stops early instead of paging. */
  newestFirst(): Generator<LogEvent> {
    return this.ringEventsReverse();
  }

  private iterateEventsReverse(serverId?: string): Iterable<LogEvent> {
    return serverId === undefined
      ? this.ringEventsReverse()
      : indexedEventsReverse(indexesOf(this.serverIndex, serverId));
  }

  private *ringEventsReverse(): Generator<LogEvent> {
    for (let i = this.size - 1; i >= 0; i--) yield this.slots[(this.head + i) % this.maxRows]!.event;
  }

  private filtered(options: PageOptions = {}): LogEvent[] {
    const events = this.scan(options);
    return options.sort ? sortEvents(events, options.sort, options.sortDirection ?? 'asc') : events;
  }

  /** Field names and the most common values for the current search input. */
  fieldSuggestions(input = '', serverId?: string): { fields: string[]; values: SuggestedValue[] } {
    const fields = new Set(BUILTIN_FIELDS);
    let top: TalliedValue[] = [];
    const target = completionTarget(input);
    const fieldPrefix = (target.partial ?? target.field ?? target.value).toLowerCase();
    const valuePrefix = target.field ? target.value.toLowerCase() : '';
    // Field names are already maintained on ingest, so the common case — typing a
    // bare word — answers without touching the ring at all.
    const wantedServer = serverId?.toLowerCase();
    for (const key of this.columnKeys(serverId)) fields.add(key);
    if (target.field) {
      // Every keystroke after `field:` asks for the same field, so its values are
      // counted once and then kept current as events are added and evicted.
      let tally = this.valueTally;
      if (!tally || tally.field !== target.field || tally.server !== wantedServer) {
        tally = this.valueTally = newTally(target.field, wantedServer);
        for (let i = 0; i < this.size; i++) tallyEvent(tally, this.slots[(this.head + i) % this.maxRows]!.event, 1);
      }
      tally.untouched = 0;
      top = topValues(tally, valuePrefix);
    }
    return {
      fields: [...fields]
        .filter((field) => field.toLowerCase().startsWith(fieldPrefix))
        .sort()
        .slice(0, 40),
      values: top.map((entry) => ({ value: entry.text, count: entry.count })),
    };
  }

  errorGroups(options: PageOptions = {}, events?: LogEvent[]): ErrorGroup[] {
    return groupErrors(events ?? this.filtered(options));
  }

  patterns(options: PageOptions = {}, events?: LogEvent[], trendBuckets = 10): LogPattern[] {
    return findPatterns(events ?? this.filtered(options), options, trendBuckets);
  }

  /** The Analyze tab's analysis: a page of each long section, or as many as `more` asks for. */
  analysis(
    options: PageOptions & { more?: AnalysisLimits; focus?: { from: number; to: number }; series?: SeriesSpec[] } = {},
  ): AnalysisResult {
    const { from, to, more, focus, series } = options;
    const limits = {
      patterns: more?.patterns ?? ANALYSIS_PAGES.patterns,
      errorGroups: more?.errorGroups ?? ANALYSIS_PAGES.errorGroups,
      values: more?.values ?? ANALYSIS_PAGES.values,
      operations: more?.operations ?? ANALYSIS_PAGES.operations,
    };
    const scope = this.changeScope;
    return analyzeEvents(this.filtered(options), {
      from,
      to,
      limits,
      ...(focus ? { focus } : {}),
      // Each series matches as the Logs search does, `changed:` included.
      ...(series ? { series, changed: scope && ((event: LogEvent) => scope.matches(event)) } : {}),
    });
  }

  /** The summary a search ends in, such as `| count by route`, over the retained events its filters match. */
  aggregate(options: PageOptions & { limit?: number } = {}): AggregateResult {
    const query = options.query ?? '';
    // Cut like other searches, the summary itself could change.
    if (query.length > MAX_QUERY) throw new Error(`A search with a summary can be at most ${MAX_QUERY} characters.`);
    const { stage } = parseSearch(query);
    if (!stage) throw new Error('End the search with a summary, such as | count by service.');
    const { from, to, limit } = options;
    return aggregateEvents(this.scan(options), stage, { from, to, limit, series: true });
  }

  serverIds(): string[] {
    return [...this.serverIndex.keys()];
  }

  /** Exact source count for agent sharing; unlike viewer selection this is case-sensitive. */
  serverEventCount(serverId: string): number {
    return this.serverIndex.get(serverId)?.length ?? 0;
  }

  sessionEventCount(serverId: string, sessionId: string): number {
    const index = this.serverIndex.get(serverId);
    return index?.sessions.get(sessionId) ?? 0;
  }

  sessionIds(serverId?: string): string[] {
    const ids = new Set<string>();
    const indexes =
      serverId === undefined
        ? [...this.serverIndex.values()]
        : [this.serverIndex.get(serverId)].filter((index): index is ServerIndex => Boolean(index));
    for (const index of indexes) for (const id of index.sessions.keys()) ids.add(id);
    return [...ids];
  }

  serverLabel(serverId: string): string | undefined {
    const index = this.serverIndex.get(serverId);
    for (const slot of index?.iterateFromEnd() ?? []) return slot.event.server;
    return undefined;
  }

  stats(): Stats {
    return {
      total: this.total,
      retained: this.size,
      discarded: this.discarded,
      truncated: this.truncated,
      bytes: this.bytes,
      maxBytes: this.maxBytes,
      maxRows: this.maxRows,
    };
  }

  private *columnKeys(serverId?: string): Iterable<string> {
    if (serverId === undefined) {
      yield* this.columnCache;
      return;
    }
    const wanted = serverId.toLowerCase();
    for (const [key, index] of this.serverIndex) if (key.toLowerCase() === wanted) yield* index.fields.keys();
  }

  columnFields(serverId?: string): string[] {
    const fields = new Set<string>();
    for (const field of this.columnKeys(serverId)) {
      fields.add(field);
      if (fields.size === 200) break;
    }
    return [...fields].sort(fieldCollator.compare);
  }

  columns(serverId?: string): string[] {
    return chooseColumns(this.columnFields(serverId));
  }

  /** Every field observed in retained payloads, for sort and autocomplete controls. */
  fieldNames(): string[] {
    return this.fieldShapes.fieldNames();
  }
}
