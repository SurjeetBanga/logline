import { MAX_POSITION, PANEL_ERROR_KINDS, type PanelErrorKind } from '../core/panel-errors';

/** A failure in the panel's own script, as reported: its type and where it was thrown, never its message or stack. */
export interface PanelFailure {
  kind: PanelErrorKind;
  rejected: boolean;
  /** Where in viewer.js, when the failure came from it; another script in the frame has none. */
  line?: number;
  column?: number;
}

// Chromium reports a ResizeObserver whose callback changed layout again as an error on the window. It is a notice
// that some resize notifications wait for the next frame, not a failure: nothing was thrown and nothing stopped.
const NOT_FAILURES = /^ResizeObserver loop (completed with undelivered notifications|limit exceeded)/;
// A frame in the panel's bundled script, from a stack or the location an error event gives.
const OWN_FRAME = /\/viewer\.js(?:\?[^\s:)]*)?:(\d+):(\d+)/;
const OWN_SCRIPT = /\/viewer\.js(?:\?|$)/;

/**
 * What to report for an `error` or `unhandledrejection` event on the panel's window, or `undefined` for one that is
 * not a failure. Only the error's built-in type and numbers are read out of it: the message and stack stay here.
 */
export function describeFailure(event: Partial<ErrorEvent & PromiseRejectionEvent> & { type?: string }) {
  const rejected = event.type === 'unhandledrejection' || 'reason' in event;
  const thrown: unknown = rejected ? event.reason : event.error;
  if (!rejected && !thrown && typeof event.message === 'string' && NOT_FAILURES.test(event.message)) return undefined;
  const failure: PanelFailure = { kind: kindOf(thrown), rejected };
  const position = ownPosition(thrown, event);
  if (position) [failure.line, failure.column] = position;
  return failure;
}

function kindOf(thrown: unknown): PanelErrorKind {
  if (typeof DOMException !== 'undefined' && thrown instanceof DOMException) return 'DOMException';
  if (!(thrown instanceof Error)) return 'other';
  const name = thrown.name;
  return (PANEL_ERROR_KINDS as readonly string[]).includes(name) ? (name as PanelErrorKind) : 'other';
}

/** The first place in viewer.js the error passed through: the throw site, or the nearest caller in the panel. */
function ownPosition(thrown: unknown, event: { filename?: string; lineno?: number; colno?: number }) {
  const stack = thrown instanceof Error && typeof thrown.stack === 'string' ? thrown.stack : '';
  const frame = OWN_FRAME.exec(stack);
  if (frame) return checked(Number(frame[1]), Number(frame[2]));
  if (typeof event.filename === 'string' && OWN_SCRIPT.test(event.filename)) return checked(event.lineno, event.colno);
  return undefined;
}

function checked(line: unknown, column: unknown): [number, number] | undefined {
  const fits = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;
  return fits(line) && fits(column) && line <= MAX_POSITION && column <= MAX_POSITION ? [line, column] : undefined;
}
