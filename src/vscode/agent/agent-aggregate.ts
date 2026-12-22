import { AGGREGATE_LIMITS, aggregateEvents, type AggregateResult } from '../../core/query/aggregate';
import { parseStage, stageIndex, type Stage } from '../../core/query/stage';
import type { Redactor } from '../../core/redaction';
import type { LogEvent } from '../../core/types';
import { INSPECT_BUDGET_BYTES } from './agent-bounds';

const MAX_AGGREGATE = 256;

/** The summary an analysis asks for, in its `aggregate` input or at the end of its query. */
export function agentStage(query = '', aggregate?: unknown): { stage?: Stage; error?: string } {
  const start = stageIndex(query);
  if (aggregate === undefined) return start < 0 ? {} : parseStage(query.slice(start));
  if (typeof aggregate !== 'string' || !aggregate.trim() || aggregate.length > MAX_AGGREGATE)
    return { error: `aggregate must be a summary of at most ${MAX_AGGREGATE} characters, such as count by route.` };
  if (start >= 0) return { error: 'The query already ends in a summary. Give it there or in aggregate, not in both.' };
  return parseStage(aggregate);
}

/**
 * A summary for an agent, over the logs as redacted, so it can say no more than searching them would: a secret's
 * group reads `[REDACTED]`, whatever field it is under, and a redacted number is one the log does not have.
 * Without the groups over time, and with fewer groups when they would not fit a tool's result.
 */
export function summarizeForAgent(
  events: readonly LogEvent[],
  stage: Stage,
  redactor: Redactor,
): { aggregate: AggregateResult } {
  // No summary reads the raw line, which costs the most to redact.
  const safe = events.map((event) => redactor.event({ ...event, raw: undefined }));
  let limit: number = AGGREGATE_LIMITS.groups;
  let aggregate = aggregateEvents(safe, stage, { limit });
  while (limit > 1 && Buffer.byteLength(JSON.stringify(aggregate), 'utf8') > INSPECT_BUDGET_BYTES) {
    limit = Math.floor(limit / 2);
    aggregate = aggregateEvents(safe, stage, { limit });
  }
  return { aggregate };
}
