import { StringDecoder } from 'node:string_decoder';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { harEntryRecord } from '../core/har-entries';
import type { ImportRecord } from './log-import';

// A HAR file is one JSON document, often tens of megabytes when it saved response bodies. It is read as a stream:
// only the entry being read is held, and a long string in it, such as an image's base64 body, is cut as it is
// read, so an entry stays small however large its bodies were.

/** A string in an entry is kept to this many characters; a kept body is shorter still. */
const MAX_STRING = 64 * 1024;
/** An entry larger than this, even with its strings cut, is skipped. */
const MAX_ENTRY = 4 * 1024 * 1024;
/** Characters of a string before an object's `:` that are compared with a key Logline looks for. */
const MAX_KEY = 16;

/**
 * Finds the elements of `log.entries` in a HAR document as it streams in, and yields each one's JSON text with its
 * long strings cut. Everything else in the document is passed over without being kept.
 */
export class HarEntryFramer {
  /** For each open object or array, the key it sits under. */
  private readonly path: (string | undefined)[] = [];
  private key: string | undefined;
  /** The start of the string being read, while it is short enough to be a key Logline looks for. */
  private word = '';
  private wordOpen = false;
  private quoted = false;
  private escaped = false;
  /** Hex digits still to come in a `\u` escape. */
  private hex = 0;
  private stringLength = 0;
  /** Inside a string past `MAX_STRING`: its characters are dropped until it closes. */
  private cutting = false;
  /** The entry being read, while inside one, and its length so far. */
  private entry?: string[];
  private entryLength = 0;
  private oversized = false;
  /** The entry starts at this depth of `path`. */
  private entryDepth = 0;
  /** Whether the document has a `log.entries` array, even an empty one. */
  found = false;

  *write(text: string): Generator<string> {
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (this.quoted) {
        if (this.escaped) {
          this.escaped = false;
          if (char === 'u') this.hex = 4;
        } else if (this.hex) this.hex--;
        else if (char === '\\') this.escaped = true;
        else if (char === '"') {
          this.quoted = false;
          if (this.cutting) {
            this.cutting = false;
            this.keep('…');
            start = i;
          }
          continue;
        }
        if (this.wordOpen) {
          if (this.word.length < MAX_KEY) this.word += char;
          else this.wordOpen = false;
        }
        // Cut between characters, never inside an escape, so what is kept is still JSON.
        if (this.entry && !this.cutting && ++this.stringLength > MAX_STRING && !this.escaped && !this.hex) {
          this.keep(text.slice(start, i + 1));
          this.cutting = true;
        }
        if (this.cutting) start = i + 1;
        continue;
      }
      switch (char) {
        case '"':
          this.quoted = true;
          this.stringLength = 0;
          this.word = '';
          this.wordOpen = !this.entry;
          break;
        case ':':
          this.key = this.wordOpen ? this.word : undefined;
          this.wordOpen = false;
          break;
        case ',':
          this.key = undefined;
          break;
        case '{':
        case '[': {
          // An entry is an object directly inside the array `log.entries`.
          if (
            !this.entry &&
            char === '{' &&
            this.path.length === 3 &&
            this.path[1] === 'log' &&
            this.path[2] === 'entries'
          ) {
            this.entry = [];
            this.entryLength = 0;
            this.oversized = false;
            this.entryDepth = this.path.length;
            start = i;
          }
          if (char === '[' && this.key === 'entries' && this.path.length === 2 && this.path[1] === 'log')
            this.found = true;
          this.path.push(this.key);
          this.key = undefined;
          break;
        }
        case '}':
        case ']':
          this.path.pop();
          this.key = undefined;
          if (this.entry && this.path.length === this.entryDepth) {
            this.keep(text.slice(start, i + 1));
            const entry = this.entry.join('');
            const oversized = this.oversized;
            this.entry = undefined;
            if (!oversized) yield entry;
          }
          break;
      }
    }
    if (this.entry && !this.cutting) this.keep(text.slice(start));
  }

  private keep(part: string): void {
    if (!this.entry || this.oversized || !part) return;
    this.entryLength += part.length;
    if (this.entryLength > MAX_ENTRY) {
      this.oversized = true;
      this.entry.length = 0;
    } else this.entry.push(part);
  }
}

/**
 * The requests of a HAR file as records to ingest, in the order the file lists them. Rejects at its end when the file
 * had no `log.entries`, as one that is not a HAR document.
 */
export async function* harRecords(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<ImportRecord> {
  const decoder = new StringDecoder('utf8');
  const framer = new HarEntryFramer();
  const convert = (text: string): ImportRecord | undefined => {
    let entry: unknown;
    try {
      entry = JSON.parse(text);
    } catch {
      return undefined;
    }
    const record = harEntryRecord(entry);
    return record && { raw: JSON.stringify(record), truncated: false };
  };
  for await (const chunk of chunks) {
    for (const text of framer.write(decoder.write(chunk))) {
      const record = convert(text);
      if (record) yield record;
    }
    await yieldToHost();
  }
  for (const text of framer.write(decoder.end())) {
    const record = convert(text);
    if (record) yield record;
  }
  if (!framer.found) throw new Error('It is not a HAR file: it has no log.entries.');
}
