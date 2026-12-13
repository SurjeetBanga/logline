import {
  emptyDraft,
  type ConnectionCategory,
  type DraftField,
  type FormDraft,
  type FormProfile,
  type FormRequest,
  type SampleRow,
} from '../../core/connections/connection-form';
import type { ColumnInfo, ConnectionType, LogTableMapping, MappedField } from '../../core/connections/connections';
import type { Child } from './dom';

export interface FormApi {
  postMessage(message: FormRequest): void;
}

export type TestState =
  | { state: 'idle' }
  | { state: 'running' }
  | { state: 'ok'; detail: string; tables?: string[] }
  | { state: 'failed'; error: string }
  /** The fields changed since a good test. */
  | { state: 'stale' };

/** The test's state in a few words, for the Connect step's summary and the line beside the test. */
export const TEST_SUMMARY: Record<TestState['state'], string> = {
  idle: 'Not checked yet',
  running: 'Connecting…',
  ok: 'Connected',
  failed: 'Could not connect',
  stale: 'Changed since the last test',
};

/** Everything the form remembers between events. */
export interface FormState {
  mode: 'add' | 'edit';
  /** The kind of store the type step shows first, from the Remote group of the Add logs menu. */
  category: ConnectionCategory | undefined;
  /** Show every type although a category was chosen. */
  showAllTypes: boolean;
  draft: FormDraft;
  secretSaved: boolean;
  /** Where the saved secret is kept: it is used only while the draft would keep its own there too. */
  secretFor: string | undefined;
  profiles: FormProfile[];
  sites: string[];
  /** Postgres and MySQL are typed as a URL or as separate fields. */
  entry: 'url' | 'fields';
  urlText: string;
  /** The URL typed does not parse, so the draft still holds the last one that did: no test until it does. */
  urlInvalid: boolean;
  /** The file chosen for SQLite lies outside the workspace. */
  outsideWorkspace: boolean;
  labelEdited: boolean;
  showErrors: boolean;
  touched: Set<DraftField>;
  test: TestState;
  /** The chosen table, null for none, undefined before a choice. */
  table: string | null | undefined;
  columns: ColumnInfo[];
  rows: SampleRow[];
  columnsState: 'idle' | 'loading' | 'ready' | 'failed';
  columnsError: string;
  /** Why the preview rows could not be read, when the columns could. */
  previewError: string;
  mapping: Partial<Record<MappedField, string>>;
  /** When editing, the saved mapping, chosen again once its table is listed. */
  savedMapping: LogTableMapping | undefined;
  saving: boolean;
  saveError: string;
  /** The step shown, by its place in `sections`; -1 before the extension fills the form in. */
  current: number;
  /** The furthest step shown so far: an earlier one that needs nothing more is marked done. */
  visited: number;
  /** The draft a running test was sent, to tell whether it changed before the answer came. */
  testing: string;
}

export function createState(): FormState {
  return {
    mode: 'add',
    category: undefined,
    showAllTypes: false,
    draft: emptyDraft(),
    secretSaved: false,
    secretFor: undefined,
    profiles: [],
    sites: [],
    entry: 'url',
    urlText: '',
    urlInvalid: false,
    outsideWorkspace: false,
    labelEdited: false,
    showErrors: false,
    touched: new Set<DraftField>(),
    test: { state: 'idle' },
    table: undefined,
    columns: [],
    rows: [],
    columnsState: 'idle',
    columnsError: '',
    previewError: '',
    mapping: {},
    savedMapping: undefined,
    saving: false,
    saveError: '',
    current: -1,
    visited: 0,
    testing: '',
  };
}

/** The elements the form is made of, made once and shared by the modules that fill them. */
export interface FormElements {
  title: HTMLElement;
  types: HTMLElement;
  details: HTMLElement;
  testButton: HTMLButtonElement;
  testStatus: HTMLElement;
  found: HTMLElement;
  logs: HTMLElement;
  labelInput: HTMLInputElement;
  saveButton: HTMLButtonElement;
  backButton: HTMLButtonElement;
  nextButton: HTMLButtonElement;
  footerNote: HTMLElement;
  connectHeading: HTMLElement;
  logsHeading: HTMLElement;
  logsStep: HTMLElement;
  nameStep: HTMLElement;
  sections: HTMLElement[];
  body: HTMLElement;
  stepButtons: { button: HTMLButtonElement; marker: HTMLElement; name: HTMLElement; summary: HTMLElement }[];
}

export interface FieldOptions {
  type?: string;
  placeholder?: string;
  hint?: Child;
  wide?: boolean;
  inputMode?: string;
  onInput?: (value: string) => void;
  /** A box of this many lines, for a list typed one a line. */
  rows?: number;
}

/**
 * What each module offers the others. The modules fill it in as they are made,
 * so one calls another through here and none imports the rest.
 */
export interface FormActions {
  // steps
  blockedAt(index: number): string | undefined;
  reachable(index: number): boolean;
  go(index: number): void;
  next(): void;
  focusStep(): void;
  settle(): void;
  renderSteps(): void;
  missing(): string | undefined;
  updateFooter(): void;
  save(): void;
  // fields
  result(): ReturnType<typeof import('../../core/connections/connection-form').readDraft>;
  keepsSecret(): boolean;
  secretPlaceholder(): string;
  changed(field?: DraftField): void;
  updateErrors(): void;
  field(name: DraftField, label: string, options?: FieldOptions): HTMLElement;
  profileField(label: string, hint: string, onChange?: (profile: FormProfile | undefined) => void): HTMLElement;
  secretField(name: 'password' | 'apiKey' | 'appKey' | 'token', label: string, hint?: string): HTMLElement;
  choice<T extends string>(
    name: string,
    label: string,
    value: T,
    options: { value: T; label: string; hint?: string }[],
    onChange: (value: T) => void,
  ): HTMLElement;
  // type step
  renderTypes(): void;
  chooseType(type: ConnectionType): void;
  // details
  renderDetails(): void;
  // test
  runTest(): void;
  updateTest(): void;
  renderFound(): void;
  // logs
  renderLogs(): void;
  chooseTable(next: string | null | undefined): void;
  preview(): HTMLElement;
  /** What a test covers: everything but the name. */
  tested(): string;
}

export interface FormContext {
  api: FormApi;
  s: FormState;
  el: FormElements;
  act: FormActions;
}

export const SERVER_TYPES: ConnectionType[] = ['postgres', 'mysql'];
/** How many of the tables a test found are listed beside the form. */
export const FOUND_TABLES = 12;
