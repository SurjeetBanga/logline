import type { extractExceptions } from '../../core/errors/exceptions';
import type { LogEvent } from '../../core/types';

// Keeps what the agent tools return within the size an agent's tool result may have.

/** Leaves room under the 64 KiB tool result limit (agent-tools.ts) for the envelope. */
export const INSPECT_BUDGET_BYTES = 56 * 1024;

/**
 * Keep an inspect result within the tool budget. Wide structured events
 * repeat every field in each neighbour, so the neighbours shrink first: to
 * their summary, then to the nearest ones. Only then does the event itself
 * lose its fields, which its details text still shows.
 */
export function fitInspect<
  T extends {
    event: LogEvent;
    details: string;
    exceptions: ReturnType<typeof extractExceptions>;
    context: LogEvent[];
  },
>(result: T, anchor: number): T & { limited?: boolean } {
  const fits = (value: object) => Buffer.byteLength(JSON.stringify(value), 'utf8') <= INSPECT_BUDGET_BYTES;
  if (fits(result)) return result;
  const summary = ({
    id,
    timestamp,
    timestampMs,
    level,
    message,
    stream,
    truncated,
    attachedTo,
  }: LogEvent): LogEvent => ({
    id,
    timestamp,
    timestampMs,
    level,
    message: message && message.length > 1024 ? message.slice(0, 1024) : message,
    stream,
    truncated: truncated || (message?.length ?? 0) > 1024 || undefined,
    ...(attachedTo !== undefined ? { attachedTo } : {}),
  });
  let limited: T & { limited: boolean } = { ...result, context: result.context.map(summary), limited: true };
  for (let side = Math.max(anchor, result.context.length - anchor - 1); !fits(limited) && side > 0;) {
    side = Math.floor(side / 2);
    limited = {
      ...limited,
      context: result.context.slice(Math.max(0, anchor - side), anchor + side + 1).map(summary),
    };
  }
  if (!fits(limited)) limited = { ...limited, event: { ...limited.event, fields: undefined, truncated: true } };
  if (!fits(limited)) limited = { ...limited, exceptions: [] };
  return limited;
}
export function boundEvent(event: LogEvent): LogEvent {
  const bound = { ...event };
  if (bound.raw && bound.raw.length > 16 * 1024) {
    bound.raw = bound.raw.slice(0, 16 * 1024);
    bound.truncated = true;
  }
  if (bound.message && bound.message.length > 8 * 1024) {
    bound.message = bound.message.slice(0, 8 * 1024);
    bound.truncated = true;
  }
  return bound;
}
