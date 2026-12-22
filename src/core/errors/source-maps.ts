/**
 * Source maps for stack frames: a compiled frame such as `out/cart.js:41:13`
 * maps to the line in the source the program was built from, such as
 * `src/cart.ts:52:7`. The host loads maps into `sourceMaps`, from disk or
 * from a local dev server, and stack parsing consults it, so every feature
 * that reads frames sees the source.
 */
import type { SourceLocation } from './exceptions';

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const DIGITS = new Int8Array(128).fill(-1);
for (let index = 0; index < BASE64.length; index++) DIGITS[BASE64.charCodeAt(index)] = index;

/** A map that is not a usable version 3 source map. */
export class SourceMapError extends Error {}

/** Generated column, source index, original line, original column, four numbers per segment; source -1 maps nowhere. */
type Line = Int32Array;

interface Section {
  line: number;
  column: number;
  map: SourceMap;
}

const EMPTY: Line = new Int32Array(0);

/**
 * One parsed source map. Mappings are decoded on the first lookup, so a map
 * that is loaded but never asked about costs only its JSON.
 */
export class SourceMap {
  private lines?: Line[];
  private readonly mappings: string;
  private readonly sections?: Section[];
  /** Each source as the loader resolved it: a path, relative to the workspace when it could not be placed. */
  readonly sources: (string | undefined)[];

  /**
   * `resolve` turns a source as the map names it, joined with the map's
   * `sourceRoot`, into a file path; undefined leaves it unmapped.
   */
  constructor(value: unknown, resolve: (source: string) => string | undefined, depth = 0) {
    if (!value || typeof value !== 'object') throw new SourceMapError('A source map is a JSON object.');
    const map = value as Record<string, unknown>;
    if (map.version !== 3) throw new SourceMapError('Only version 3 source maps are read.');
    if (Array.isArray(map.sections)) {
      if (depth > 2) throw new SourceMapError('Sections are nested too deeply.');
      this.mappings = '';
      this.sources = [];
      this.sections = map.sections.map((section: unknown) => {
        const { offset, map: inner } = (section ?? {}) as {
          offset?: { line?: unknown; column?: unknown };
          map?: unknown;
        };
        const line = Number(offset?.line);
        const column = Number(offset?.column);
        if (!Number.isSafeInteger(line) || !Number.isSafeInteger(column) || line < 0 || column < 0)
          throw new SourceMapError('A section needs an offset.');
        return { line, column, map: new SourceMap(inner, resolve, depth + 1) };
      });
      return;
    }
    if (typeof map.mappings !== 'string' || !Array.isArray(map.sources))
      throw new SourceMapError('A source map needs sources and mappings.');
    this.mappings = map.mappings;
    const root = typeof map.sourceRoot === 'string' && map.sourceRoot ? map.sourceRoot.replace(/\/?$/, '/') : '';
    this.sources = map.sources.map((source: unknown) => {
      if (typeof source !== 'string' || !source) return undefined;
      // A root only prefixes a source that is not already absolute or a URL.
      const joined = root && !/^(?:\/|[A-Za-z]:[\\/]|[a-z][\w+.-]*:)/i.test(source) ? root + source : source;
      return resolve(joined);
    });
  }

  /** The source location for a 1-based line and column of the generated file. */
  lookup(line: number, column: number): SourceLocation | undefined {
    if (this.sections) {
      // The last section that starts at or before the position holds it.
      let found: Section | undefined;
      for (const section of this.sections) {
        if (section.line + 1 > line || (section.line + 1 === line && section.column + 1 > column)) break;
        found = section;
      }
      if (!found) return undefined;
      const inner = line - found.line;
      return found.map.lookup(inner, inner === 1 ? column - found.column : column);
    }
    const segments = this.decoded()[line - 1];
    if (!segments?.length) return undefined;
    // The last segment starting at or before the column; a frame before the first one takes the first.
    const target = column - 1;
    let low = 0;
    let high = segments.length / 4 - 1;
    let match = 0;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (segments[middle * 4] <= target) {
        match = middle;
        low = middle + 1;
      } else high = middle - 1;
    }
    const source = segments[match * 4 + 1];
    const file = source >= 0 ? this.sources[source] : undefined;
    if (!file) return undefined;
    return { file, line: segments[match * 4 + 2] + 1, column: segments[match * 4 + 3] + 1 };
  }

  private decoded(): Line[] {
    if (this.lines) return this.lines;
    const lines: Line[] = [];
    const text = this.mappings;
    let line: number[] = [];
    let segment: number[] = [];
    let generated = 0;
    let source = 0;
    let original = 0;
    let originalColumn = 0;
    let value = 0;
    let shift = 0;
    const endSegment = () => {
      if (segment.length) {
        generated += segment[0];
        if (segment.length >= 4) {
          source += segment[1];
          original += segment[2];
          originalColumn += segment[3];
          line.push(generated, source, original, originalColumn);
        } else line.push(generated, -1, 0, 0);
      }
      segment = [];
    };
    const endLine = () => {
      endSegment();
      // Segments are sorted by column within a line; sort a map that did not keep them so.
      const quads = line.length / 4;
      let sorted = true;
      for (let index = 1; index < quads && sorted; index++) sorted = line[index * 4] >= line[index * 4 - 4];
      if (!sorted) {
        const order = Array.from({ length: quads }, (_, index) => index).sort((a, b) => line[a * 4] - line[b * 4]);
        line = order.flatMap((index) => line.slice(index * 4, index * 4 + 4));
      }
      lines.push(line.length ? Int32Array.from(line) : EMPTY);
      line = [];
      generated = 0;
    };
    for (let index = 0; index < text.length; index++) {
      const code = text.charCodeAt(index);
      if (code === 59 /* ; */) {
        endLine();
        continue;
      }
      if (code === 44 /* , */) {
        endSegment();
        continue;
      }
      const digit = code < 128 ? DIGITS[code] : -1;
      if (digit < 0) throw new SourceMapError('The mappings are not base64 VLQ.');
      value += (digit & 31) * 2 ** shift;
      if (digit & 32) {
        shift += 5;
        if (shift > 30) throw new SourceMapError('A mapping value is too large.');
        continue;
      }
      segment.push(value % 2 ? -(value - 1) / 2 : value / 2);
      value = 0;
      shift = 0;
    }
    endLine();
    return (this.lines = lines);
  }
}

// Compiled JavaScript, by extension; a frame in a source file needs no map.
const COMPILED = /\.[cm]?js$/i;
const DEPENDENCY = /(?:^|[\\/])node_modules[\\/]/;
// Generated code served by a dev server on this machine: Vite's `/src/App.tsx?t=…`, webpack's `/static/js/bundle.js`.
const LOOPBACK_SCRIPT = /^https?:\/\/(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])(?::\d+)?\/[^\s()]*$/i;

/** Whether a frame's file can have a map Logline looks for: compiled JavaScript outside dependencies, or a local dev server's script. */
export function mappable(file: string): boolean {
  if (LOOPBACK_SCRIPT.test(file)) return !DEPENDENCY.test(file.split('?')[0]);
  // A script from anywhere else is not fetched.
  if (/^[a-z][\w+.-]*:\/\//i.test(file)) return false;
  return COMPILED.test(file) && !DEPENDENCY.test(file);
}

/** A frame that names a script by URL, such as a browser's `at load (http://localhost:5173/src/App.tsx?t=1:10:5)`. */
export function parseScriptLocation(text: string): SourceLocation | undefined {
  const match =
    text.match(/\((https?:\/\/[^\s()]+):(\d+):(\d+)\)\s*$/) ??
    text.match(/(?:^\s*at\s+|@)(https?:\/\/\S+):(\d+):(\d+)\s*$/);
  if (!match || !LOOPBACK_SCRIPT.test(match[1])) return undefined;
  const line = Number(match[2]);
  const column = Number(match[3]);
  if (!Number.isSafeInteger(line) || !Number.isSafeInteger(column) || line < 1 || column < 1) return undefined;
  return { file: match[1], line, column };
}

interface Entry {
  map: SourceMap | null;
  checked: number;
  /** Its map has placed a frame, so the file is counted in `used`. */
  used?: boolean;
}

const MAX_MAPS = 200;
// The script URLs the capture browser loaded, remembered so their maps may be fetched.
const MAX_SCRIPTS = 5000;
// How long a loaded map is trusted before the loader checks whether its file was rebuilt.
const RECHECK_MS = 2000;
// How long a file that made room for another waits before its map is loaded again.
const EVICTED_REST_MS = 5 * 60_000;
const MAX_EVICTED = 5000;

/**
 * The source maps loaded so far, by the compiled file or script URL a frame
 * names. A frame whose map is not loaded asks for it through `onMissing` and
 * stays as printed until the map arrives and `version` changes.
 */
export class SourceMapIndex {
  /** Changes whenever a lookup could now answer differently. */
  version = 0;
  /** How many files had a map that placed a frame, for usage counts. */
  used = 0;
  /** Asked to load the map for a file or URL, or to check that a loaded one is current. */
  onMissing?: (file: string) => void;
  private readonly entries = new Map<string, Entry>();
  private readonly asked = new Set<string>();
  private readonly scripts = new Set<string>();
  /** When each file made room for another. */
  private readonly evicted = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  get size(): number {
    return this.entries.size;
  }

  /** Whether a lookup can map anything or ask for a map: false until a loader attaches. */
  get active(): boolean {
    return this.onMissing !== undefined || this.entries.size > 0;
  }

  /** The source a compiled location maps to, when its map is loaded and covers it. */
  map(location: SourceLocation): SourceLocation | undefined {
    if (!this.active) return undefined;
    const entry = this.entries.get(location.file);
    if (entry ? this.now() - entry.checked > RECHECK_MS : !this.resting(location.file)) this.ask(location.file);
    if (!entry?.map) return undefined;
    // Used now, so it is among the last to be evicted.
    if (this.entries.size >= MAX_MAPS) {
      this.entries.delete(location.file);
      this.entries.set(location.file, entry);
    }
    try {
      const source = entry.map.lookup(location.line, location.column);
      if (source && !entry.used) {
        entry.used = true;
        this.used++;
      }
      return source;
    } catch {
      // Mappings are decoded only now; a file whose are damaged has no map.
      entry.map = null;
      return undefined;
    }
  }

  /** Store a file's map, or null for a file that has none. */
  set(file: string, map: SourceMap | null): void {
    this.asked.delete(file);
    const previous = this.entries.get(file);
    this.entries.delete(file);
    // A rebuilt file is the same file, counted once.
    this.entries.set(file, { map, checked: this.now(), used: previous?.used });
    this.evicted.delete(file);
    if (this.entries.size > MAX_MAPS) {
      const oldest = this.entries.keys().next().value!;
      this.entries.delete(oldest);
      this.evicted.set(oldest, this.now());
      if (this.evicted.size > MAX_EVICTED) this.evicted.delete(this.evicted.keys().next().value!);
    }
    // A file found to have no map, as before, answers no differently.
    if ((previous?.map ?? null) !== map) this.version++;
  }

  /** Whether the file's map, or that it has none, is kept: false before it is loaded and once it is evicted. */
  has(file: string): boolean {
    return this.entries.has(file);
  }

  /** The loader found the file unchanged: keep its map and check again later. */
  confirm(file: string): void {
    this.asked.delete(file);
    const entry = this.entries.get(file);
    if (entry) entry.checked = this.now();
  }

  /** The capture browser loaded this script, so its map may be fetched from the server that served it. */
  scriptLoaded(url: string): void {
    this.scripts.delete(url);
    this.scripts.add(url);
    if (this.scripts.size > MAX_SCRIPTS) this.scripts.delete(this.scripts.keys().next().value!);
  }

  /**
   * Whether the capture browser loaded this script. A stack's text is the page's to write, so a URL
   * in it is fetched only when the browser itself fetched it.
   */
  loadedScript(url: string): boolean {
    return this.scripts.has(url);
  }

  /** Forget every map, such as when the workspace changes. */
  clear(): void {
    if (!this.entries.size) return;
    this.entries.clear();
    this.evicted.clear();
    this.asked.clear();
    this.version++;
  }

  /**
   * Whether the file made room for another a short while ago. Logs that name more files than are kept would otherwise
   * load and evict maps without end, and every load has all the frames read again.
   */
  private resting(file: string): boolean {
    const at = this.evicted.get(file);
    return at !== undefined && this.now() - at < EVICTED_REST_MS;
  }

  private ask(file: string): void {
    if (!this.onMissing || this.asked.has(file)) return;
    this.asked.add(file);
    this.onMissing(file);
  }
}

/** The maps the extension host has loaded, consulted by stack parsing. */
export const sourceMaps = new SourceMapIndex();
