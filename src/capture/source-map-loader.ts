import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SourceMap, type SourceMapIndex } from '../core/errors/source-maps';

const MAX_SCRIPT = 32 * 1024 * 1024;
const MAX_MAP = 64 * 1024 * 1024;
const CONCURRENCY = 4;
const TIMEOUT_MS = 5000;
// A dev server's script is fetched again at most this often, however often its frames are read.
const REFETCH_MS = 10_000;
const LOOPBACK = /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i;

type Fetch = (url: string, init: { signal: AbortSignal; redirect: 'error' }) => Promise<Response>;

export interface SourceMapLoaderOptions {
  index: SourceMapIndex;
  /** Workspace folders: compiled files and maps are read only inside them. */
  roots(): readonly string[];
  /** Maps were added or replaced, so frames can map differently; coalesced. */
  changed(): void;
  fetch?: Fetch;
  now?: () => number;
}

interface Loaded {
  /** The compiled file's modification time and size, or a served script's hash. */
  stamp: string;
  /** The map file read, and its stamp, for a compiled file whose map is beside it. */
  mapFile?: string;
  mapStamp?: string;
  /** When a served script was last fetched. */
  fetched?: number;
}

type Found = { map: SourceMap | null; loaded: Loaded } | 'unchanged' | undefined;

/** A map from its JSON, or null for one that cannot be read. */
function parse(text: string | undefined, resolve: (source: string) => string | undefined): SourceMap | null {
  if (text === undefined) return null;
  try {
    return new SourceMap(JSON.parse(text), resolve);
  } catch {
    return null;
  }
}

/**
 * Loads the source maps frames ask for: a compiled file's
 * `sourceMappingURL` (a file beside it or an inline data URL) or its
 * `.map` neighbour, and for a browser frame the script's map from the local
 * dev server that served it. Reads stay inside the workspace, and requests
 * go only to scripts on loopback that the capture browser loaded itself, and
 * a rebuilt file's map is read again.
 */
export class SourceMapLoader {
  private readonly loaded = new Map<string, Loaded>();
  private readonly queue: string[] = [];
  private active = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private disposed = false;
  /** Settles once nothing is queued or loading, for tests. */
  private idle?: { promise: Promise<void>; resolve(): void };

  private readonly now: () => number;

  constructor(private readonly options: SourceMapLoaderOptions) {
    this.now = options.now ?? Date.now;
    options.index.onMissing = (file) => this.request(file);
  }

  /** Forget every map, such as when workspace folders change. */
  reset(): void {
    this.loaded.clear();
    this.options.index.clear();
    this.options.changed();
  }

  dispose(): void {
    this.disposed = true;
    this.options.index.onMissing = undefined;
    clearTimeout(this.timer);
  }

  /** Resolves when every requested map has been loaded or found missing. */
  settled(): Promise<void> {
    if (!this.active && !this.queue.length) return Promise.resolve();
    if (!this.idle) {
      let resolve!: () => void;
      const promise = new Promise<void>((done) => (resolve = done));
      this.idle = { promise, resolve };
    }
    return this.idle.promise;
  }

  private request(file: string): void {
    if (this.disposed) return;
    this.queue.push(file);
    this.pump();
  }

  private pump(): void {
    while (this.active < CONCURRENCY && this.queue.length) {
      const file = this.queue.shift()!;
      this.active++;
      void this.load(file).finally(() => {
        this.active--;
        this.pump();
        if (!this.active && !this.queue.length && this.idle) {
          this.idle.resolve();
          this.idle = undefined;
        }
      });
    }
  }

  private async load(file: string): Promise<void> {
    const { index } = this.options;
    const before = index.version;
    const served = /^https?:/i.test(file);
    // A map evicted from the index is read again, even with its file unchanged.
    if (!index.has(file)) this.loaded.delete(file);
    let found: Found;
    try {
      found = served ? await this.fromServer(file) : await this.fromDisk(file);
    } catch {
      // A server that is down is asked again after a while, not on every frame.
      found = { map: null, loaded: { stamp: '', ...(served ? { fetched: this.now() } : {}) } };
    }
    if (this.disposed) return;
    if (found === 'unchanged') index.confirm(file);
    else {
      if (found) this.loaded.set(file, found.loaded);
      else this.loaded.delete(file);
      index.set(file, found?.map ?? null);
    }
    if (index.version !== before) this.notify();
  }

  private notify(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.disposed) this.options.changed();
    }, 50);
    this.timer.unref?.();
  }

  private inside(file: string): boolean {
    return this.options.roots().some((root) => {
      const relative = path.relative(root, file);
      return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
    });
  }

  /** The workspace file a printed path names: itself when absolute, otherwise under the first folder that has it. */
  private async locate(file: string): Promise<{ file: string; stamp: string } | undefined> {
    const candidates = path.isAbsolute(file)
      ? [path.normalize(file)]
      : this.options.roots().map((root) => path.resolve(root, file));
    for (const candidate of candidates) {
      if (!this.inside(candidate)) continue;
      const info = await stat(candidate).catch(() => undefined);
      if (info?.isFile()) return { file: candidate, stamp: `${info.mtimeMs}:${info.size}` };
    }
    return undefined;
  }

  private async fromDisk(printed: string): Promise<Found> {
    const compiled = await this.locate(printed);
    if (!compiled) return undefined;
    const previous = this.loaded.get(printed);
    // The compiled file names its map, so with both unchanged nothing needs reading.
    if (previous?.stamp === compiled.stamp) {
      if (!previous.mapFile) return 'unchanged';
      if ((await this.locate(previous.mapFile))?.stamp === previous.mapStamp) return 'unchanged';
    }
    const loaded: Loaded = { stamp: compiled.stamp };
    if (Number(compiled.stamp.split(':')[1]) > MAX_SCRIPT) return { map: null, loaded };
    const reference = mappingUrl(await readFile(compiled.file, 'utf8'));
    const directory = path.dirname(compiled.file);
    if (reference?.startsWith('data:'))
      return { map: parse(dataUrl(reference), (source) => fileSource(source, directory)), loaded };
    // A URL other than a file one cannot be read from disk.
    if (reference && /^[a-z][\w+.-]*:/i.test(reference) && !/^(?:file:|[A-Za-z]:[\\/])/i.test(reference))
      return { map: null, loaded };
    let target: string;
    try {
      target = !reference
        ? `${compiled.file}.map`
        : /^file:/i.test(reference)
          ? fileURLToPath(reference)
          : path.resolve(directory, decodeURIComponent(reference.split(/[?#]/)[0]));
    } catch {
      return { map: null, loaded };
    }
    loaded.mapFile = target;
    const map = await this.locate(target);
    loaded.mapStamp = map?.stamp;
    if (!map || Number(map.stamp.split(':')[1]) > MAX_MAP) return { map: null, loaded };
    const text = await readFile(map.file, 'utf8');
    return { map: parse(text, (source) => fileSource(source, path.dirname(map.file))), loaded };
  }

  private async fromServer(url: string): Promise<Found> {
    if (!loopback(url) || !this.options.index.loadedScript(url)) return undefined;
    const previous = this.loaded.get(url);
    if (previous?.fetched !== undefined && this.now() - previous.fetched < REFETCH_MS) return 'unchanged';
    const script = await this.get(url, MAX_SCRIPT);
    const fetched = this.now();
    if (!script) return { map: null, loaded: { stamp: '', fetched } };
    const stamp = createHash('sha256').update(script.text).digest('hex');
    if (previous?.stamp === stamp) {
      previous.fetched = fetched;
      return 'unchanged';
    }
    const loaded: Loaded = { stamp, fetched };
    const reference =
      script.headers.get('sourcemap') ?? script.headers.get('x-sourcemap') ?? mappingUrl(script.text) ?? undefined;
    if (!reference) return { map: null, loaded };
    let mapUrl = url;
    let text: string | undefined;
    if (reference.startsWith('data:')) text = dataUrl(reference);
    else {
      try {
        mapUrl = new URL(reference, url).href;
      } catch {
        return { map: null, loaded };
      }
      // The map comes from the same local server, never from elsewhere.
      if (!loopback(mapUrl) || new URL(mapUrl).host !== new URL(url).host) return { map: null, loaded };
      text = (await this.get(mapUrl, MAX_MAP))?.text;
    }
    const roots = this.options.roots();
    return { map: parse(text, (source) => servedSource(source, mapUrl, roots)), loaded };
  }

  private async get(url: string, limit: number): Promise<{ text: string; headers: Headers } | undefined> {
    const fetcher: Fetch = this.options.fetch ?? ((target, init) => fetch(target, init));
    const response = await fetcher(url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
    if (!response.ok) return undefined;
    if (Number(response.headers.get('content-length') ?? 0) > limit) return undefined;
    const text = await response.text();
    return text.length > limit ? undefined : { text, headers: response.headers };
  }
}

function loopback(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && LOOPBACK.test(parsed.hostname);
  } catch {
    return false;
  }
}

/** The last `sourceMappingURL` comment of a script, which is the one that counts. */
export function mappingUrl(script: string): string | undefined {
  const at = script.lastIndexOf('sourceMappingURL=');
  if (at < 4) return undefined;
  if (!/(?:\/\/|\/\*)[#@]\s?$/.test(script.slice(Math.max(0, at - 4), at))) return undefined;
  const value = script
    .slice(at + 'sourceMappingURL='.length)
    .split(/[\s'"]/)[0]
    .replace(/\*\/$/, '');
  return value || undefined;
}

/** The JSON a `data:` URL holds, base64 or percent-encoded. */
export function dataUrl(url: string): string | undefined {
  const comma = url.indexOf(',');
  if (comma < 0) return undefined;
  const meta = url.slice(5, comma);
  const body = url.slice(comma + 1);
  try {
    return /;base64$/i.test(meta) ? Buffer.from(body, 'base64').toString('utf8') : decodeURIComponent(body);
  } catch {
    return undefined;
  }
}

/** A bundler's own scheme, such as `webpack://app/./src/App.tsx`: the path after the project name. */
function bundlerPath(source: string): string | undefined {
  const match = /^(?!file:|https?:)[a-z][\w+.-]*:\/\/[^/]*\/(.*)$/i.exec(source);
  if (!match) return undefined;
  const rest = match[1].split('?')[0].replace(/^(?:\.\/)+/, '');
  return rest && !rest.startsWith('webpack/') ? rest : undefined;
}

/** A source named by a map on disk, as a path. */
export function fileSource(source: string, directory: string): string | undefined {
  const bundled = bundlerPath(source);
  if (bundled !== undefined) return bundled;
  if (/^file:/i.test(source)) {
    try {
      return fileURLToPath(source);
    } catch {
      return undefined;
    }
  }
  if (/^[a-z][\w+.-]*:/i.test(source) && !/^[A-Za-z]:[\\/]/.test(source)) return undefined;
  return path.resolve(directory, source.split('?')[0]);
}

/**
 * A source named by a map a dev server served, as a path: an absolute path in
 * the workspace as it is, Vite's `/@fs/` paths as the file, and a served
 * path such as `/src/App.tsx` relative to the workspace.
 */
export function servedSource(source: string, mapUrl: string, roots: readonly string[]): string | undefined {
  const bundled = bundlerPath(source);
  if (bundled !== undefined) return bundled;
  if (path.isAbsolute(source) && roots.some((root) => !path.relative(root, source).startsWith('..')))
    return path.normalize(source);
  let url: URL;
  try {
    url = new URL(source, mapUrl);
  } catch {
    return undefined;
  }
  if (url.protocol === 'file:') return fileSource(url.href, '');
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return undefined;
  }
  if (pathname.startsWith('/@fs/')) return path.normalize(pathname.slice(4).replace(/^\/([A-Za-z]:)/, '$1'));
  return pathname.replace(/^\/+/, '') || undefined;
}
