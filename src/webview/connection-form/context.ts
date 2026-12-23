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
  | { state: 'failed'; error: string };

/** Everything the form remembers between events. */
export interface FormState {
  mode: 'add' | 'edit';
  /** Choosing a store, or filling in how to reach it; none before the extension answers. */
  phase: 'pick' | 'connect' | undefined;
  /** The kind of store shown first, from the Remote group of the Add logs menu. */
  category: ConnectionCategory | undefined;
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
  /** The button was pressed: save as soon as the store has answered and nothing is missing. */
  wantsSave: boolean;
  /** Why it could not be saved, or what is still needed. */
  error: string;
  /** The draft a running test was sent, to tell whether it changed before the answer came. */
  testing: string;
  /** Something was typed or chosen. */
  typed: boolean;
}

export function createState(): FormState {
  return {
    mode: 'add',
    phase: undefined,
    category: undefined,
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
    wantsSave: false,
    error: '',
    testing: '',
    typed: false,
  };
}

/** The elements the form is made of, made once and shared by the modules that fill them. */
export interface FormElements {
  picker: HTMLElement;
  form: HTMLElement;
  nameField: HTMLElement;
  details: HTMLElement;
  logs: HTMLElement;
  labelInput: HTMLInputElement;
  submitButton: HTMLButtonElement;
  backButton: HTMLButtonElement;
  removeButton: HTMLButtonElement;
  status: HTMLElement;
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
  // submit
  submit(): void;
  save(): void;
  proceed(): void;
  update(): void;
  back(): void;
  /** Focus goes to the first field that needs something. */
  focus(): void;
  // fields
  result(): ReturnType<typeof import('../../core/connections/connection-form').readDraft>;
  keepsSecret(): boolean;
  secretPlaceholder(): string;
  changed(field?: DraftField): void;
  updateErrors(): void;
  field(name: DraftField, label: string, options?: FieldOptions): HTMLElement;
  /** Fields few connections need, folded away unless one is `used`: any of the named ones filled in. */
  more(used: DraftField[] | boolean, ...fields: Child[]): HTMLElement;
  profileField(label: string, hint: string, onChange?: (profile: FormProfile | undefined) => void): HTMLElement;
  secretField(name: 'password' | 'apiKey' | 'appKey' | 'token', label: string, hint?: string): HTMLElement;
  choice<T extends string>(
    name: string,
    label: string,
    value: T,
    options: { value: T; label: string; hint?: string }[],
    onChange: (value: T) => void,
  ): HTMLElement;
  // picker
  renderPicker(): void;
  focusPicker(): void;
  // details
  renderDetails(): void;
  // test
  connect(): void;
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
  /** What the page around the form shows of it changed: its store, or how far it is. */
  changed(): void;
}

export const SERVER_TYPES: ConnectionType[] = ['postgres', 'mysql'];
