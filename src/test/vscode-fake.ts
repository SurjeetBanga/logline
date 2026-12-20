import * as path from 'node:path';
import type * as vscode from 'vscode';

/**
 * A stand-in for the `vscode` module in tests of VS Code adapters, checked against the real API.
 *
 * `fakeVscode()` builds the pieces most adapters touch (settings, notices, commands, the clipboard,
 * status bar items, output channels, terminals, and the workspace's folders and trust), each with
 * a recorder the test reads. Anything else a test needs it passes as an override. The defaults and
 * the overrides are typed as a partial `typeof import('vscode')`, so a fake whose shape or
 * signature differs from the real API does not compile. Load the adapter with
 * `withVscode(fake.vscode, () => require(...))`.
 */

/**
 * A partial copy of `T`, all the way down. A function keeps its real signature, or takes the
 * parameters of one of its overloads and returns a partial result, so a fake can return only the
 * part of an object the code under test reads.
 */
export type DeepPartial<T> = T extends (...args: never[]) => unknown
  ? T | PartialFunction<T>
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;
type PartialFunction<F> = Partially<Overloads<F>>;
type Partially<F> = F extends (...args: infer A) => infer R ? (...args: A) => PartialResult<R> : never;
// Each signature of an overloaded function, as a union; a function with fewer repeats its last.
type Overloads<F> = F extends {
  (...args: infer A1): infer R1;
  (...args: infer A2): infer R2;
  (...args: infer A3): infer R3;
  (...args: infer A4): infer R4;
  (...args: infer A5): infer R5;
}
  ? | ((...args: A1) => R1)
    | ((...args: A2) => R2)
    | ((...args: A3) => R3)
    | ((...args: A4) => R4)
    | ((...args: A5) => R5)
  : F;
type PartialResult<R> = R extends Thenable<infer U> ? Thenable<DeepPartial<U>> : DeepPartial<R>;

/** What a test may give in place of the `vscode` module. */
export type VscodeFake = DeepPartial<typeof vscode>;

/** A partial value used where the code expects the whole one, such as an event's payload. */
export function partial<T>(value: DeepPartial<T>): T {
  return value as T;
}

// Enums, with the values of the real ones.
const ConfigurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 } as const;
const StatusBarAlignment = { Left: 1, Right: 2 } as const;
const ProgressLocation = { SourceControl: 1, Window: 10, Notification: 15 } as const;
const ViewColumn = { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 } as const;
const QuickPickItemKind = { Separator: -1, Default: 0 } as const;
const DiagnosticSeverity = { Error: 0, Warning: 1, Information: 2, Hint: 3 } as const;
const OverviewRulerLane = { Left: 1, Center: 2, Right: 4, Full: 7 } as const;
const EndOfLine = { LF: 1, CRLF: 2 } as const;
const FileType = { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 } as const;
const ExtensionMode = { Production: 1, Development: 2, Test: 3 } as const;
const UIKind = { Desktop: 1, Web: 2 } as const;

export class Disposable {
  static from(...disposables: { dispose(): unknown }[]) {
    return new Disposable(() => {
      for (const disposable of disposables) disposable.dispose();
    });
  }
  private disposed = false;
  constructor(private readonly callOnDispose: () => unknown) {}
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.callOnDispose();
  }
}

/** Fires to every listener in the order they subscribed; a listener that throws does not stop the others. */
export class EventEmitter<T> {
  private listeners: { listener: (event: T) => unknown }[] = [];
  readonly event = (listener: (event: T) => unknown, thisArgs?: unknown, disposables?: vscode.Disposable[]) => {
    const entry = { listener: thisArgs === undefined ? listener : listener.bind(thisArgs) };
    // Replaced rather than changed, so a fire in progress reaches the listeners it started with.
    this.listeners = [...this.listeners, entry];
    const disposable = new Disposable(() => {
      this.listeners = this.listeners.filter((item) => item !== entry);
    });
    disposables?.push(disposable);
    return disposable;
  };
  /** How many listeners are subscribed. */
  get size() {
    return this.listeners.length;
  }
  fire(data: T) {
    let failure: unknown;
    for (const { listener } of this.listeners) {
      try {
        listener(data);
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure !== undefined) throw failure;
  }
  dispose() {
    this.listeners = [];
  }
}

// The parts of a URI, as `Uri.parse` splits them.
const URI_PATTERN = /^(([^:/?#]+?):)?(\/\/([^/?#]*))?([^?#]*)(\?([^#]*))?(#(.*))?/;
// Schemes whose empty path reads as `/`, as in VS Code.
const SLASH_SCHEMES = new Set(['file', 'http', 'https']);

/**
 * A URI that splits and joins like VS Code's, without its percent-encoding: `toString()` gives
 * back what was parsed. The `fsPath` of `Uri.file(path)` is `path` as given, so a test's paths
 * read the same on every platform; any other URI's uses this platform's separators.
 */
export class Uri {
  static file(fsPath: string) {
    let value = fsPath.replace(/\\/g, '/');
    if (/^[a-zA-Z]:/.test(value)) value = `/${value}`;
    else if (!value.startsWith('/')) value = `/${value}`;
    const uri = new Uri('file', '', value, '', '');
    uri.given = fsPath;
    return uri;
  }
  static parse(value: string, _strict?: boolean) {
    const match = URI_PATTERN.exec(value)!;
    return new Uri(match[2] ?? '', match[4] ?? '', match[5] ?? '', match[7] ?? '', match[9] ?? '');
  }
  static joinPath(base: Uri, ...pathSegments: string[]) {
    return base.with({ path: path.posix.join(base.path || '/', ...pathSegments) });
  }
  static from(components: { scheme: string; authority?: string; path?: string; query?: string; fragment?: string }) {
    return new Uri(
      components.scheme,
      components.authority ?? '',
      components.path ?? '',
      components.query ?? '',
      components.fragment ?? '',
    );
  }
  static isUri(thing: unknown): thing is Uri {
    return thing instanceof Uri;
  }
  readonly path: string;
  private given: string | undefined;
  private constructor(
    readonly scheme: string,
    readonly authority: string,
    uriPath: string,
    readonly query: string,
    readonly fragment: string,
  ) {
    this.path = !uriPath && SLASH_SCHEMES.has(scheme) ? '/' : uriPath;
  }
  get fsPath() {
    if (this.given !== undefined) return this.given;
    const value = /^\/[a-zA-Z]:/.test(this.path) ? this.path.slice(1) : this.path;
    const unc = this.authority && this.scheme === 'file' ? `//${this.authority}${value}` : value;
    return process.platform === 'win32' ? unc.replace(/\//g, '\\') : unc;
  }
  with(change: {
    scheme?: string;
    authority?: string | null;
    path?: string | null;
    query?: string | null;
    fragment?: string | null;
  }) {
    return new Uri(
      change.scheme ?? this.scheme,
      change.authority ?? this.authority,
      change.path ?? this.path,
      change.query ?? this.query,
      change.fragment ?? this.fragment,
    );
  }
  toString(_skipEncoding?: boolean) {
    let text = this.scheme ? `${this.scheme}:` : '';
    if (this.authority || this.scheme === 'file') text += `//${this.authority}`;
    text += this.path;
    if (this.query) text += `?${this.query}`;
    if (this.fragment) text += `#${this.fragment}`;
    return text;
  }
  toJSON() {
    return {
      scheme: this.scheme,
      authority: this.authority,
      path: this.path,
      query: this.query,
      fragment: this.fragment,
    };
  }
}

export class Position {
  constructor(
    readonly line: number,
    readonly character: number,
  ) {}
  isBefore(other: { line: number; character: number }) {
    return this.line < other.line || (this.line === other.line && this.character < other.character);
  }
  isEqual(other: { line: number; character: number }) {
    return this.line === other.line && this.character === other.character;
  }
}

export class Range {
  readonly start: Position;
  readonly end: Position;
  constructor(start: Position, end: Position);
  constructor(startLine: number, startCharacter: number, endLine: number, endCharacter: number);
  constructor(a: Position | number, b: Position | number, c?: number, d?: number) {
    const [start, end] =
      typeof a === 'number' ? [new Position(a, b as number), new Position(c!, d!)] : [a, b as Position];
    [this.start, this.end] = end.isBefore(start) ? [end, start] : [start, end];
  }
  get isEmpty() {
    return this.start.isEqual(this.end);
  }
  get isSingleLine() {
    return this.start.line === this.end.line;
  }
}

export class Selection extends Range {
  readonly anchor: Position;
  readonly active: Position;
  constructor(anchor: Position, active: Position) {
    super(anchor, active);
    this.anchor = anchor;
    this.active = active;
  }
  get isReversed() {
    return this.active.isBefore(this.anchor);
  }
}

/** A place in a file; a position becomes an empty range there, as in VS Code. */
export class Location {
  readonly range: vscode.Range;
  constructor(
    readonly uri: vscode.Uri,
    rangeOrPosition: vscode.Range | vscode.Position,
  ) {
    this.range =
      'line' in rangeOrPosition ? partial<vscode.Range>(new Range(rangeOrPosition, rangeOrPosition)) : rangeOrPosition;
  }
}

export class ThemeColor {
  constructor(readonly id: string) {}
}

export class ThemeIcon {
  constructor(
    readonly id: string,
    readonly color?: ThemeColor,
  ) {}
}

export enum TreeItemCollapsibleState {
  None = 0,
  Collapsed = 1,
  Expanded = 2,
}

export class TreeItem {
  id?: string;
  description?: string | boolean;
  iconPath?: ThemeIcon;
  contextValue?: string;
  tooltip?: string | MarkdownString;
  command?: vscode.Command;
  constructor(
    public label: string,
    public collapsibleState: TreeItemCollapsibleState = TreeItemCollapsibleState.None,
  ) {}
}

/** A tree view that is never on screen, with what Logline sets on one. */
export class FakeTreeView {
  visible = false;
  description?: string;
  message?: string;
  readonly onDidChangeVisibility = new EventEmitter<vscode.TreeViewVisibilityChangeEvent>().event;
  constructor(readonly id: string) {}
  dispose() {}
}

export class MarkdownString {
  isTrusted?: boolean | { readonly enabledCommands: readonly string[] };
  supportHtml?: boolean;
  constructor(
    public value = '',
    public supportThemeIcons?: boolean,
  ) {}
  /** Escapes Markdown's syntax as VS Code does, without its spacing changes. */
  appendText(value: string) {
    this.value += value.replace(/[\\`*_{}[\]()#+\-!~]/g, '\\$&');
    return this;
  }
  appendMarkdown(value: string) {
    this.value += value;
    return this;
  }
  appendCodeblock(value: string, language = '') {
    this.value += `\n\`\`\`${language}\n${value}\n\`\`\`\n`;
    return this;
  }
}

export class CodeActionKind {
  static readonly Empty = new CodeActionKind('');
  static readonly QuickFix = new CodeActionKind('quickfix');
  private constructor(readonly value: string) {}
}

export class CodeAction {
  command?: vscode.Command;
  diagnostics?: vscode.Diagnostic[];
  isPreferred?: boolean;
  constructor(
    readonly title: string,
    readonly kind?: CodeActionKind,
  ) {}
}

export class Diagnostic {
  source?: string;
  code?: string | number;
  constructor(
    readonly range: vscode.Range,
    readonly message: string,
    readonly severity: vscode.DiagnosticSeverity = DiagnosticSeverity.Error,
  ) {}
}

export class CodeLens {
  constructor(
    readonly range: vscode.Range,
    readonly command?: vscode.Command,
  ) {}
  get isResolved() {
    return this.command !== undefined;
  }
}

export class Hover {
  readonly contents: (vscode.MarkdownString | vscode.MarkedString)[];
  constructor(
    contents: vscode.MarkdownString | vscode.MarkedString | (vscode.MarkdownString | vscode.MarkedString)[],
    readonly range?: vscode.Range,
  ) {
    this.contents = Array.isArray(contents) ? contents : [contents];
  }
}

export class SourceBreakpoint {
  constructor(
    readonly location: vscode.Location,
    readonly enabled = true,
    readonly condition?: string,
    readonly hitCondition?: string,
    readonly logMessage?: string,
  ) {}
}

/** Where a setting's value is kept, from the least to the most specific. */
export type SettingScope = 'default' | 'global' | 'workspace' | 'workspaceFolder';
const SCOPES: SettingScope[] = ['default', 'global', 'workspace', 'workspaceFolder'];
const VALUE_NAMES = {
  default: 'defaultValue',
  global: 'globalValue',
  workspace: 'workspaceValue',
  workspaceFolder: 'workspaceFolderValue',
} as const;

/** A change to a setting made through `WorkspaceConfiguration.update`. */
export interface SettingUpdate {
  section: string | undefined;
  /** The key given to `update`, without the section. */
  key: string;
  value: unknown;
  scope: SettingScope;
}

/**
 * Settings by their full key (`logline.maxEvents`) and scope. A value read is the most specific
 * one set, as in VS Code; `update` writes one scope and fires `onDidChangeConfiguration`.
 */
export class FakeSettings {
  readonly values = new Map<string, Partial<Record<SettingScope, unknown>>>();
  readonly updates: SettingUpdate[] = [];
  readonly changed = new EventEmitter<vscode.ConfigurationChangeEvent>();
  /** When set, `update` fails with it, as it does when settings cannot be written. */
  writeError: Error | undefined;

  /** Set a value without firing a change, as if it was there before the test. `undefined` removes it. */
  set(key: string, value: unknown, scope: SettingScope = 'global') {
    const scopes = this.values.get(key) ?? {};
    if (value === undefined) delete scopes[scope];
    else scopes[scope] = value;
    this.values.set(key, scopes);
  }
  get(key: string): unknown {
    const scopes = this.values.get(key);
    for (const scope of [...SCOPES].reverse()) if (scopes && Object.hasOwn(scopes, scope)) return scopes[scope];
    return undefined;
  }
  has(key: string) {
    return this.get(key) !== undefined;
  }
  clear() {
    this.values.clear();
    this.updates.length = 0;
    this.writeError = undefined;
  }
  /** Tell listeners that these settings changed, or with none given, that every setting may have. */
  fire(...keys: string[]) {
    this.changed.fire({
      affectsConfiguration: (section: string) =>
        !keys.length ||
        keys.some((key) => key === section || key.startsWith(`${section}.`) || section.startsWith(`${key}.`)),
    });
  }
  /**
   * `vscode.workspace.getConfiguration`: like VS Code's, the values are those when it was called,
   * and a later change, even through its own `update`, needs another call to be seen.
   */
  configuration(section?: string): vscode.WorkspaceConfiguration {
    const full = (key: string) => (section ? `${section}.${key}` : key);
    const snapshot = new FakeSettings();
    for (const [key, scopes] of this.values) snapshot.values.set(key, { ...scopes });
    const get = ((key: string, defaultValue?: unknown) => {
      const value = snapshot.get(full(key));
      return value === undefined ? defaultValue : value;
    }) as vscode.WorkspaceConfiguration['get'];
    return {
      get,
      has: (key: string) => snapshot.has(full(key)),
      inspect: <T>(key: string) => {
        const scopes = snapshot.values.get(full(key)) ?? {};
        const inspected: Record<string, unknown> = { key: full(key) };
        for (const scope of SCOPES) if (Object.hasOwn(scopes, scope)) inspected[VALUE_NAMES[scope]] = scopes[scope];
        return inspected as { key: string; defaultValue?: T; globalValue?: T; workspaceValue?: T };
      },
      update: async (key: string, value: unknown, target?: vscode.ConfigurationTarget | boolean | null) => {
        if (this.writeError) throw this.writeError;
        const scope = targetScope(target);
        this.set(full(key), value, scope);
        this.updates.push({ section, key, value, scope });
        this.fire(full(key));
      },
    };
  }
}

function targetScope(target: vscode.ConfigurationTarget | boolean | null | undefined): SettingScope {
  if (target === true || target === ConfigurationTarget.Global) return 'global';
  if (target === ConfigurationTarget.WorkspaceFolder) return 'workspaceFolder';
  return 'workspace';
}

/** A notice shown with `showInformationMessage`, `showWarningMessage`, or `showErrorMessage`. */
export interface Notice {
  severity: 'info' | 'warning' | 'error';
  message: string;
  options: vscode.MessageOptions | undefined;
  modal: boolean;
  /** The buttons' titles. */
  buttons: string[];
}

/** What the person chooses: a button's title, or `undefined` to close the notice. */
export type Choice<T> = T | undefined | ((shown: T) => string | undefined | Promise<string | undefined>);

/** Every notice shown, by severity, and the button chosen in each. */
export class FakeMessages {
  readonly shown: Notice[] = [];
  readonly info: string[] = [];
  readonly warnings: string[] = [];
  readonly errors: string[] = [];
  /** The text of every notice, whatever its severity. */
  readonly said: string[] = [];
  /** The notices of each severity. */
  readonly notices: Record<Notice['severity'], Notice[]> = { info: [], warning: [], error: [] };
  /**
   * The button chosen: its title, or a function of the notice. A title the notice did not offer
   * closes it, as nothing else can be chosen in VS Code.
   */
  answer: string | undefined | ((notice: Notice) => string | undefined | Thenable<string | undefined>);

  clear() {
    for (const list of [this.shown, this.info, this.warnings, this.errors, this.said, ...Object.values(this.notices)])
      list.length = 0;
    this.answer = undefined;
  }
  /** The buttons of the last notice. */
  get buttons() {
    return this.shown.at(-1)?.buttons ?? [];
  }

  async show(severity: Notice['severity'], message: string, rest: unknown[]) {
    const options = isOptions(rest[0]) ? (rest.shift() as vscode.MessageOptions) : undefined;
    const items = rest as (string | vscode.MessageItem)[];
    const buttons = items.map((item) => (typeof item === 'string' ? item : item.title));
    const notice: Notice = { severity, message, options, modal: options?.modal === true, buttons };
    this.shown.push(notice);
    ({ info: this.info, warning: this.warnings, error: this.errors })[severity].push(message);
    this.said.push(message);
    this.notices[severity].push(notice);
    const answer = typeof this.answer === 'function' ? await this.answer(notice) : this.answer;
    return items[buttons.indexOf(answer!)];
  }
}

function isOptions(value: unknown): value is vscode.MessageOptions {
  return typeof value === 'object' && value !== null && !('title' in value);
}

/** Quick picks and input boxes shown, and what the person chooses or types in each. */
export class FakePrompts {
  readonly picks: { items: unknown[]; options: vscode.QuickPickOptions | undefined }[] = [];
  readonly inputs: (vscode.InputBoxOptions | undefined)[] = [];
  /** The item or items chosen from the offered ones. Choosing an item that was not offered fails the test. */
  pick: (items: any[], options: vscode.QuickPickOptions | undefined) => unknown = () => undefined;
  /** What is typed in an input box, or `undefined` to close it. */
  input: (options: vscode.InputBoxOptions | undefined) => string | undefined | Promise<string | undefined> = () =>
    undefined;

  clear() {
    this.picks.length = 0;
    this.inputs.length = 0;
    this.pick = () => undefined;
    this.input = () => undefined;
  }
  /** The labels offered in the last quick pick. */
  get labels() {
    return (this.picks.at(-1)?.items ?? []).map((item) =>
      typeof item === 'string' ? item : (item as vscode.QuickPickItem).label,
    );
  }

  async showQuickPick(items: readonly unknown[] | Thenable<readonly unknown[]>, options?: vscode.QuickPickOptions) {
    const offered = [...(await items)];
    this.picks.push({ items: offered, options });
    const chosen = await this.pick(offered, options);
    for (const item of Array.isArray(chosen) ? chosen : chosen === undefined ? [] : [chosen])
      if (!offered.includes(item)) throw new Error(`The quick pick did not offer ${JSON.stringify(item)}`);
    return chosen;
  }
  async showInputBox(options?: vscode.InputBoxOptions) {
    this.inputs.push(options);
    return this.input(options);
  }
}

/** Commands registered, and every command executed with its arguments. */
export class FakeCommands {
  readonly registered = new Map<string, (...args: any[]) => unknown>();
  /** The id of each command executed. */
  readonly executed: string[] = [];
  /** Each command executed, as `[id, ...args]`. */
  readonly calls: unknown[][] = [];

  clear() {
    this.executed.length = 0;
    this.calls.length = 0;
  }
  /** Run a registered command as a person would, from the Command Palette. */
  run(id: string, ...args: unknown[]) {
    const handler = this.registered.get(id);
    if (!handler) throw new Error(`command '${id}' not found`);
    return handler(...args);
  }
  register(id: string, handler: (...args: any[]) => unknown, thisArg?: unknown) {
    if (this.registered.has(id)) throw new Error(`command '${id}' already exists`);
    const bound = thisArg === undefined ? handler : handler.bind(thisArg);
    this.registered.set(id, bound);
    return new Disposable(() => {
      if (this.registered.get(id) === bound) this.registered.delete(id);
    });
  }
  /** Runs the command when one is registered, as VS Code does; otherwise only records it. */
  async execute(id: string, ...args: unknown[]) {
    this.executed.push(id);
    this.calls.push([id, ...args]);
    const handler = this.registered.get(id);
    return handler ? await handler(...args) : undefined;
  }
}

export class FakeStatusBarItem {
  name: string | undefined;
  text = '';
  tooltip: string | vscode.MarkdownString | undefined;
  color: string | vscode.ThemeColor | undefined;
  backgroundColor: vscode.ThemeColor | undefined;
  command: string | vscode.Command | undefined;
  accessibilityInformation: vscode.AccessibilityInformation | undefined;
  shown = false;
  shows = 0;
  disposed = false;
  constructor(
    readonly id: string,
    readonly alignment: vscode.StatusBarAlignment,
    readonly priority: number | undefined,
  ) {}
  show() {
    this.shown = true;
    this.shows++;
  }
  hide() {
    this.shown = false;
  }
  dispose() {
    this.shown = false;
    this.disposed = true;
  }
}

export class FakeOutputChannel {
  readonly lines: string[] = [];
  shown = false;
  disposed = false;
  constructor(readonly name: string) {}
  append(value: string) {
    if (this.lines.length) this.lines[this.lines.length - 1] += value;
    else this.lines.push(value);
  }
  appendLine(value: string) {
    this.lines.push(value);
  }
  replace(value: string) {
    this.lines.splice(0, this.lines.length, value);
  }
  clear() {
    this.lines.length = 0;
  }
  show() {
    this.shown = true;
  }
  hide() {
    this.shown = false;
  }
  dispose() {
    this.disposed = true;
  }
}

export class FakeTerminal {
  /** The text of each `sendText`. */
  readonly sent: string[] = [];
  /** Each `sendText`, with whether it asked for the text to run. */
  readonly sends: [text: string, shouldExecute: boolean | undefined][] = [];
  shown = false;
  disposed = false;
  readonly name: string;
  readonly creationOptions: vscode.TerminalOptions;
  constructor(options: vscode.TerminalOptions) {
    this.name = options.name ?? '';
    this.creationOptions = options;
  }
  sendText(text: string, shouldExecute?: boolean) {
    this.sent.push(text);
    this.sends.push([text, shouldExecute]);
  }
  show(_preserveFocus?: boolean) {
    this.shown = true;
  }
  hide() {
    this.shown = false;
  }
  dispose() {
    this.disposed = true;
  }
}

/** `ExtensionContext.globalState` or `workspaceState`, kept in a map. */
export class FakeMemento implements vscode.Memento {
  /** What is stored: the map given, or one made from the entries given. */
  readonly stored: Map<string, unknown>;
  constructor(initial: Record<string, unknown> | Map<string, unknown> = {}) {
    this.stored = initial instanceof Map ? initial : new Map(Object.entries(initial));
  }
  keys() {
    return [...this.stored.keys()];
  }
  get<T>(key: string): T | undefined;
  get<T>(key: string, defaultValue: T): T;
  get<T>(key: string, defaultValue?: T) {
    return this.stored.has(key) ? (this.stored.get(key) as T) : defaultValue;
  }
  async update(key: string, value: unknown) {
    if (value === undefined) this.stored.delete(key);
    else this.stored.set(key, value);
  }
  setKeysForSync(_keys: readonly string[]) {}
}

/** `ExtensionContext.secrets`, kept in a map. */
export class FakeSecrets implements vscode.SecretStorage {
  readonly stored = new Map<string, string>();
  private readonly changed = new EventEmitter<vscode.SecretStorageChangeEvent>();
  readonly onDidChange = this.changed.event;
  async keys() {
    return [...this.stored.keys()];
  }
  async get(key: string) {
    return this.stored.get(key);
  }
  async store(key: string, value: string) {
    this.stored.set(key, value);
    this.changed.fire({ key });
  }
  async delete(key: string) {
    if (this.stored.delete(key)) this.changed.fire({ key });
  }
}

/** An `ExtensionContext` with mementos and secrets kept in maps, and the parts a test gives. */
export function fakeContext(
  overrides: DeepPartial<vscode.ExtensionContext> & {
    globalState?: FakeMemento;
    workspaceState?: FakeMemento;
    secrets?: FakeSecrets;
  } = {},
) {
  const context = {
    subscriptions: [] as { dispose(): unknown }[],
    globalState: new FakeMemento(),
    workspaceState: new FakeMemento(),
    secrets: new FakeSecrets(),
    extensionMode: ExtensionMode.Test,
    ...overrides,
  } satisfies DeepPartial<vscode.ExtensionContext>;
  return context as typeof context & vscode.ExtensionContext;
}

/** Copy `overrides` onto `target`, merging plain objects and keeping getters as getters. */
function merge(target: Record<string, unknown>, overrides: object) {
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(overrides))) {
    const current = Object.getOwnPropertyDescriptor(target, key);
    if ('value' in descriptor && isPlain(descriptor.value) && current && 'value' in current && isPlain(current.value))
      merge(current.value as Record<string, unknown>, descriptor.value as object);
    else Object.defineProperty(target, key, { ...descriptor, configurable: true, enumerable: true });
  }
  return target;
}

function isPlain(value: unknown) {
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}

/** A `vscode` module with recorders, and any parts a test gives in `overrides`. */
export function fakeVscode<O extends VscodeFake = {}>(overrides?: O) {
  const settings = new FakeSettings();
  const messages = new FakeMessages();
  const prompts = new FakePrompts();
  const commands = new FakeCommands();
  const clipboard = { text: '', written: [] as string[] };
  const opened: string[] = [];
  // A host without `createStatusBarItem` when not available.
  const statusBar = { items: [] as FakeStatusBarItem[], available: true };
  const outputs = new Map<string, FakeOutputChannel>();
  const terminals: FakeTerminal[] = [];
  const progress = { shown: [] as vscode.ProgressOptions[], cancelled: false };
  const workspace = { trusted: true, folders: undefined as string[] | undefined };
  const installed = new Set<string>();
  let folders: { paths: string[]; folders: vscode.WorkspaceFolder[] } | undefined;
  const workspaceFolders = () => {
    if (!workspace.folders) return undefined;
    if (folders?.paths !== workspace.folders)
      folders = {
        paths: workspace.folders,
        folders: workspace.folders.map((folder, index) =>
          partial<vscode.WorkspaceFolder>({ uri: Uri.file(folder), name: path.basename(folder), index }),
        ),
      };
    return folders.folders;
  };
  // The events of `workspace` and `window`, for a test to fire.
  const events = {
    onDidGrantWorkspaceTrust: new EventEmitter<void>(),
    onDidChangeWorkspaceFolders: new EventEmitter<vscode.WorkspaceFoldersChangeEvent>(),
    onDidOpenTextDocument: new EventEmitter<vscode.TextDocument>(),
    onDidCloseTextDocument: new EventEmitter<vscode.TextDocument>(),
    onDidSaveTextDocument: new EventEmitter<vscode.TextDocument>(),
    onDidChangeTextDocument: new EventEmitter<vscode.TextDocumentChangeEvent>(),
    onDidChangeVisibleTextEditors: new EventEmitter<readonly vscode.TextEditor[]>(),
    onDidCloseTerminal: new EventEmitter<vscode.Terminal>(),
    onDidStartTerminalShellExecution: new EventEmitter<vscode.TerminalShellExecutionStartEvent>(),
    onDidEndTerminalShellExecution: new EventEmitter<vscode.TerminalShellExecutionEndEvent>(),
    onDidChangeTerminalShellIntegration: new EventEmitter<vscode.TerminalShellIntegrationChangeEvent>(),
  };

  const createStatusBarItem = (
    idOrAlignment?: string | vscode.StatusBarAlignment,
    alignmentOrPriority?: vscode.StatusBarAlignment | number,
    priority?: number,
  ) => {
    const item =
      typeof idOrAlignment === 'string'
        ? new FakeStatusBarItem(idOrAlignment, alignmentOrPriority ?? StatusBarAlignment.Left, priority)
        : new FakeStatusBarItem(
            `item-${statusBar.items.length}`,
            idOrAlignment ?? StatusBarAlignment.Left,
            alignmentOrPriority,
          );
    statusBar.items.push(item);
    return item;
  };

  const base = {
    version: '1.99.0',
    ConfigurationTarget,
    StatusBarAlignment,
    ProgressLocation,
    ViewColumn,
    QuickPickItemKind,
    DiagnosticSeverity,
    OverviewRulerLane,
    EndOfLine,
    FileType,
    ExtensionMode,
    UIKind,
    Disposable,
    EventEmitter,
    Uri,
    Position,
    Range,
    Selection,
    Location,
    ThemeColor,
    ThemeIcon,
    TreeItem,
    TreeItemCollapsibleState,
    MarkdownString,
    CodeActionKind,
    CodeAction,
    Diagnostic,
    CodeLens,
    Hover,
    SourceBreakpoint,
    commands: {
      registerCommand: (id: string, handler: (...args: any[]) => unknown, thisArg?: unknown) =>
        commands.register(id, handler, thisArg),
      executeCommand: <T>(id: string, ...args: unknown[]) => commands.execute(id, ...args) as Promise<T>,
      getCommands: async (_filterInternal?: boolean) => [...commands.registered.keys()],
    },
    env: {
      appName: 'Visual Studio Code',
      appRoot: '',
      language: 'en',
      machineId: 'machine',
      sessionId: 'session',
      remoteName: undefined as string | undefined,
      shell: '/bin/zsh',
      uriScheme: 'vscode',
      uiKind: UIKind.Desktop as vscode.UIKind,
      clipboard: {
        readText: async () => clipboard.text,
        writeText: async (text: string) => {
          clipboard.text = text;
          clipboard.written.push(text);
        },
      },
      openExternal: async (target: vscode.Uri) => {
        opened.push(target.toString());
        return true;
      },
    },
    extensions: {
      all: [] as vscode.Extension<unknown>[],
      // Extension ids are matched without regard to case, as in VS Code.
      getExtension: (id: string) =>
        [...installed].some((item) => item.toLowerCase() === id.toLowerCase())
          ? partial<vscode.Extension<unknown>>({ id, isActive: false, activate: async () => undefined })
          : undefined,
    },
    workspace: {
      get isTrusted() {
        return workspace.trusted;
      },
      get workspaceFolders() {
        return workspaceFolders();
      },
      get name() {
        return workspace.folders?.length ? path.basename(workspace.folders[0]) : undefined;
      },
      textDocuments: [] as vscode.TextDocument[],
      getConfiguration: (section?: string, _scope?: vscode.ConfigurationScope | null) =>
        settings.configuration(section),
      onDidChangeConfiguration: settings.changed.event,
      asRelativePath: (pathOrUri: string | vscode.Uri, _includeWorkspaceFolder?: boolean) => {
        const target = typeof pathOrUri === 'string' ? pathOrUri : pathOrUri.fsPath;
        for (const folder of workspace.folders ?? []) {
          const relative = path.relative(folder, target);
          if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) return relative.replace(/\\/g, '/');
        }
        return target;
      },
      onDidGrantWorkspaceTrust: events.onDidGrantWorkspaceTrust.event,
      onDidChangeWorkspaceFolders: events.onDidChangeWorkspaceFolders.event,
      onDidOpenTextDocument: events.onDidOpenTextDocument.event,
      onDidCloseTextDocument: events.onDidCloseTextDocument.event,
      onDidSaveTextDocument: events.onDidSaveTextDocument.event,
      onDidChangeTextDocument: events.onDidChangeTextDocument.event,
    },
    window: {
      showInformationMessage: (message: string, ...rest: unknown[]) => messages.show('info', message, rest),
      showWarningMessage: (message: string, ...rest: unknown[]) => messages.show('warning', message, rest),
      showErrorMessage: (message: string, ...rest: unknown[]) => messages.show('error', message, rest),
      showQuickPick: (
        items: readonly any[] | Thenable<readonly any[]>,
        options?: vscode.QuickPickOptions,
        _token?: vscode.CancellationToken,
      ) => prompts.showQuickPick(items, options) as Promise<any>,
      showInputBox: (options?: vscode.InputBoxOptions, _token?: vscode.CancellationToken) =>
        prompts.showInputBox(options),
      withProgress: async <R>(
        options: vscode.ProgressOptions,
        task: (
          progress: vscode.Progress<{ message?: string; increment?: number }>,
          token: vscode.CancellationToken,
        ) => Thenable<R>,
      ) => {
        progress.shown.push(options);
        return task(
          { report: () => undefined },
          {
            get isCancellationRequested() {
              return progress.cancelled;
            },
            onCancellationRequested: new EventEmitter<unknown>().event,
          },
        );
      },
      get createStatusBarItem() {
        return statusBar.available ? createStatusBarItem : undefined;
      },
      createTreeView: <T>(id: string, _options: vscode.TreeViewOptions<T>) =>
        partial<vscode.TreeView<T>>(new FakeTreeView(id)),
      createOutputChannel: (name: string, _languageIdOrOptions?: string | { log: true }) => {
        const channel = new FakeOutputChannel(name);
        outputs.set(name, channel);
        return channel;
      },
      createTerminal: (options: vscode.TerminalOptions) => {
        const terminal = new FakeTerminal(options);
        terminals.push(terminal);
        return partial<vscode.Terminal>(terminal);
      },
      terminals: [] as vscode.Terminal[],
      visibleTextEditors: [] as vscode.TextEditor[],
      activeTextEditor: undefined as vscode.TextEditor | undefined,
      onDidChangeVisibleTextEditors: events.onDidChangeVisibleTextEditors.event,
      onDidCloseTerminal: events.onDidCloseTerminal.event,
      onDidStartTerminalShellExecution: events.onDidStartTerminalShellExecution.event,
      onDidEndTerminalShellExecution: events.onDidEndTerminalShellExecution.event,
      onDidChangeTerminalShellIntegration: events.onDidChangeTerminalShellIntegration.event,
    },
  } satisfies VscodeFake;

  return {
    vscode: merge(base, overrides ?? {}) as typeof base & O,
    settings,
    messages,
    prompts,
    commands,
    clipboard,
    /** Each URI given to `env.openExternal`, as text. */
    opened,
    statusBar,
    /** Output channels by name. */
    outputs,
    terminals,
    progress,
    /** The workspace's folders, as paths, and whether it is trusted. */
    workspace,
    /** The ids of extensions `extensions.getExtension` finds. */
    installed,
    events,
  };
}
