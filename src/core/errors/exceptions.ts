import type { LogEvent } from '../types';
import { displayText } from '../display-text';
import { mappable, parseScriptLocation, sourceMaps } from './source-maps';

export interface SourceLocation {
  file: string;
  line: number;
  column: number;
}
export interface ExceptionLine {
  text: string;
  /** Where the frame's code is written: the printed location, or through a source map the source it was built from. */
  source?: SourceLocation;
  /** The compiled location the frame printed, when a source map gave `source`. */
  compiled?: SourceLocation;
}
export interface ExceptionBlock {
  title: string;
  lines: ExceptionLine[];
}

// Node prints an uncaught exception as a fixed block: the throwing location as
// `path:line` (an absolute path, `file://` URL, or `node:internal/...`), the
// source line, a caret under the throw, then the error and its `at` frames.
export const NODE_CRASH_LOCATION = /^(?:file:\/\/)?(?:\/|[A-Za-z]:[\\/]|node:)\S*:\d+$/;
// In a session shared by a teammate the path starts at the workspace or home folder instead.
const SHARED_CRASH_LOCATION = /^(?:\.[\\/]|~[\\/])\S*:\d+$/;
export const NODE_CRASH_CARET = /^\s*\^+\s*$/;
const STACK_FRAME = /^\s+at\s+\S/m;
// A first line naming an exception: `TypeError: x`, `java.lang.IllegalStateException: x`, `Uncaught Error: x`.
const EXCEPTION_HEADLINE = /^(?:Uncaught\s+)?[\w$.]*(?:Error|Exception)\b/;

/** Splits a Node crash block into its location header and the error line that follows the caret. */
function nodeCrash(lines: string[]): { headline?: string } | undefined {
  if (lines.length < 3 || !NODE_CRASH_CARET.test(lines[2])) return undefined;
  const location = lines[0].trim();
  if (!NODE_CRASH_LOCATION.test(location) && !SHARED_CRASH_LOCATION.test(location)) return undefined;
  return {
    headline: lines
      .slice(3)
      .find((line) => line.trim())
      ?.trim(),
  };
}

/** The line a multi-line plain-text event should show in its row: a Node crash's error line, otherwise its first line. */
export function plainHeadline(text: string): string {
  const lines = text.split(/\r?\n/);
  return nodeCrash(lines)?.headline ?? lines[0].trimEnd();
}

/** Whether the text is a Node crash block that ends with the `Node.js v…` line Node prints as it exits. */
export function isExitingCrash(text: string): boolean {
  const lines = text.trimEnd().split(/\r?\n/);
  return !!nodeCrash(lines) && /^Node\.js v\d+\.\d+\.\d+/.test(lines[lines.length - 1].trim());
}

/** Whether a joined plain-text event is an uncaught Node crash or a stack trace headed by an exception. */
export function isPlainCrash(text: string): boolean {
  const lines = text.split(/\r?\n/);
  if (lines.length < 2) return false;
  if (nodeCrash(lines)) return true;
  return STACK_FRAME.test(text) && EXCEPTION_HEADLINE.test(lines[0].trim());
}

// Source locations are data, never command URIs. The host resolves them against
// workspace files before opening an editor.
export function parseSourceLocation(text: string): SourceLocation | undefined {
  const python = text.match(/^\s*File "([^"]+)", line (\d+)/);
  const location =
    text.match(/\(([^()]+?):(\d+)(?::(\d+))?\)\s*$/) ?? text.match(/(?:^\s*at\s+|^\s*)(\S+?):(\d+)(?::(\d+))?\s*$/);
  const match = python ?? location;
  if (!match) return undefined;
  let file = match[1];
  if (file.startsWith('file://')) {
    try {
      const url = new URL(file);
      if (url.hostname && url.hostname !== 'localhost') return undefined;
      file = decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:\/)/, '$1');
    } catch {
      return undefined;
    }
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(file) && !/^[A-Za-z]:[\\/]/.test(file)) return undefined;
  if (!/\.[A-Za-z\d]+$/.test(file) || /[\x00-\x1f]/.test(file)) return undefined;
  const line = Number(match[2]);
  const column = Number(match[3] ?? 1);
  if (!Number.isSafeInteger(line) || !Number.isSafeInteger(column) || line < 1 || column < 1) return undefined;
  return { file, line, column };
}

// JSON key tokens that can lead extractExceptions to emit a block. Anchored on
// the closing quote and colon so a value like "level":"error" is not mistaken
// for an `error` key.
const EXCEPTION_KEY =
  /"(?:err|error|exception|thrown|cause|rootCause|stack|stack_trace|stackTrace|stacktrace|extendedStackTrace|exception\.[A-Za-z]+)"\s*:/;

/**
 * One line of a stack: its printed location, mapped to source when a loaded
 * source map covers it. Script URLs are read only from browser capture, whose
 * browser loaded them; elsewhere a URL is no frame Logline can open.
 */
function stackLine(text: string, scripts: boolean): ExceptionLine {
  const printed = parseSourceLocation(text);
  if (!sourceMaps.active) return { text, source: printed };
  const located = printed ?? (scripts ? parseScriptLocation(text) : undefined);
  const mapped = located && mappable(located.file) ? sourceMaps.map(located) : undefined;
  return mapped ? { text, source: mapped, compiled: located } : { text, source: printed };
}

export function extractExceptions(event: LogEvent): ExceptionBlock[] {
  if (!event.raw) return [];
  const scripts = event.stream === 'browser';
  const blocks: ExceptionBlock[] = [];
  let remaining = 64 * 1024;
  const add = (title: string, text: string) => {
    if (!remaining || blocks.length >= 8 || !text) return;
    const clipped = text.slice(0, remaining);
    remaining -= clipped.length;
    const lines = clipped
      .split(/\r?\n/)
      .slice(0, 300)
      .map((text) => stackLine(text, scripts));
    if (clipped.length < text.length || clipped.split(/\r?\n/).length > 300)
      lines.push({ text: '[Exception preview truncated]', source: undefined });
    blocks.push({ title: title.slice(0, 512), lines });
  };
  if (!event.isJson) {
    // `TypeError: x` has no word boundary before `Error`, so joined traces and
    // Node crash blocks are recognized by their shape too.
    if (
      /\b(?:Error|Exception|Traceback|Caused by:)\b/.test(event.raw) ||
      isPlainCrash(event.raw) ||
      parseSourceLocation(event.raw)
    )
      add('Exception', event.raw);
    return blocks;
  }
  // A structured event can only yield a block through an exception-ish key, an
  // embedded multi-line traceback, or a bare string payload. Checking the raw
  // text for those first lets ordinary events skip the JSON.parse entirely,
  // which is most of the cost of grouping errors across a large retained set.
  if (!EXCEPTION_KEY.test(event.raw) && !event.raw.includes('\\n') && !event.raw.startsWith('"')) return [];
  let value: unknown;
  try {
    value = JSON.parse(event.raw);
  } catch {
    return [];
  }
  const visit = (value: unknown, label: string, depth: number) => {
    if (depth > 8 || blocks.length >= 8 || !remaining) return;
    if (typeof value === 'string') {
      add(label, value);
      return;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const object = value as Record<string, unknown>;
    const description =
      [
        object.type ?? object.name ?? object['exception.type'],
        object.message ?? object.localizedMessage ?? object['exception.message'],
      ]
        .filter((part) => typeof part === 'string')
        .join(': ') || label;
    const title = label === 'Caused by' ? `Caused by: ${description}` : description;
    const stack =
      object.stack ?? object.stack_trace ?? object.stackTrace ?? object.stacktrace ?? object['exception.stacktrace'];
    if (typeof stack === 'string') add(title, stack);
    else if (Array.isArray(stack) && stack.every((line) => typeof line === 'string')) add(title, stack.join('\n'));
    else if (Array.isArray(object.extendedStackTrace)) {
      const frames = object.extendedStackTrace
        .slice(0, 300)
        .map((frame) => {
          if (!frame || typeof frame !== 'object') return '';
          const item = frame as Record<string, unknown>;
          return `    at ${displayText(item.class)}.${displayText(item.method)}(${displayText(item.file, 'Unknown Source')}:${displayText(item.line)})`;
        })
        .join('\n');
      add(title, frames || title);
    } else if (label !== 'Exception' || object['exception.message']) {
      add(title, typeof object['exception.message'] === 'string' ? object['exception.message'] : title);
    }
    for (const key of ['err', 'error', 'exception', 'thrown', 'cause', 'rootCause']) {
      if (object[key] !== undefined)
        visit(object[key], key === 'cause' || key === 'rootCause' ? 'Caused by' : key, depth + 1);
    }
    // Some JSON loggers put the complete traceback directly in the message.
    if (!stack && typeof object.message === 'string' && /\n\s*(?:at\s|File ")/.test(object.message))
      add(title, object.message);
  };
  visit(value, 'Exception', 0);
  return blocks;
}
