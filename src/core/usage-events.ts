// Anonymous usage events: what may leave the machine, and in what shape. Every
// property is checked against a rule here, so a caller cannot send a string the
// schema does not name: log text, queries, paths, names, and hosts have no rule.
import { INTEGRATION_CAUSES } from './integration-cause';
import { RUNNABLE_ORIGINS } from './runnables';
import type { ConnectionType } from './connections/connections';
import { MAX_POSITION, PANEL_ERROR_KINDS } from './panel-errors';
import { PANEL_ONLY_ACTIONS, PANEL_VIEWS, VIEW_SOURCES } from './panel-usage';
import { BUILT_IN_FIELDS, type ParsedQuery } from './query/query';

/** Where usage counts are sent: PostHog's EU region. */
export const USAGE_HOST = 'https://eu.i.posthog.com';
/** What the extension keeps in its own folder for the `vscode:uninstall` script to report. */
export const WILL_FILE = '.usage-uninstall.json';

export type UsageValue = string | number | boolean | string[];
export type UsageProperties = Record<string, UsageValue>;

/** Values a caller cannot spell wrong, such as connection types, checked at runtime against the editor's lists. */
export interface UsageVocabulary {
  commands: ReadonlySet<string>;
  guideSections: ReadonlySet<string>;
  /** Each `logline.*` setting: `boolean`, `number`, the values of an enum, or `custom` for anything else. */
  settings: ReadonlyMap<string, 'boolean' | 'number' | 'custom' | readonly string[]>;
}

type Rule =
  | { kind: 'enum'; values: readonly string[] | ((vocabulary: UsageVocabulary) => ReadonlySet<string>) }
  | { kind: 'list'; values: readonly string[] }
  | { kind: 'bool' }
  | { kind: 'count' }
  | { kind: 'ms' }
  | { kind: 'duration' }
  | { kind: 'bytes' }
  | { kind: 'percent' }
  | { kind: 'version' }
  | { kind: 'setting' }
  | { kind: 'position' };

const oneOf = (...values: string[]): Rule => ({ kind: 'enum', values });
const listOf = (...values: string[]): Rule => ({ kind: 'list', values });
const BOOL: Rule = { kind: 'bool' };
const COUNT: Rule = { kind: 'count' };
const MS: Rule = { kind: 'ms' };
const DURATION: Rule = { kind: 'duration' };
const PERCENT: Rule = { kind: 'percent' };
/** A line or column in the panel's own bundled script, which names a place in Logline's code and nothing else. */
const POSITION: Rule = { kind: 'position' };

export const CONNECTION_TYPES: readonly ConnectionType[] = [
  'sqlite',
  'postgres',
  'mysql',
  'mongodb',
  'datadog',
  'cloudwatch',
  'loki',
  'splunk',
  'github-actions',
  'gitlab-ci',
  'azure-pipelines',
  'elasticsearch',
  'gcp',
  'azure',
];
/** The panel's views: its tabs, and one trace or AI call opened beside its list; and the overview in the side bar. */
export const USAGE_VIEWS = [...PANEL_VIEWS, 'trace', 'aiCall', 'overview'] as const;
/**
 * What was done in the side bar's Run, Needs attention, and Agents views, by the name the view asks for it, and
 * `aiUsageStatus` for the AI usage item in the status bar, which opens the Agents view, and `filterSessions` for the
 * Agents view's chips or sort.
 */
export const OVERVIEW_ACTIONS = [
  'showSource',
  'stopSource',
  'runStatus',
  'showSession',
  'showError',
  'investigateError',
  'runRunnable',
  'rerun',
  'openUrl',
  'fix',
  'showRequest',
  'showLogs',
  'addConnection',
  'shareWithAgent',
  'stopSharing',
  'captureTerminals',
  'openFile',
  'setUpAgent',
  'showStatus',
  'addLogs',
  'showAgentSessions',
  'showErrors',
  'pickRunnable',
  'openShare',
  'showAlert',
  'editAlert',
  'removeAlert',
  'aiUsageStatus',
  'filterSessions',
] as const;
export type OverviewAction = (typeof OVERVIEW_ACTIONS)[number];
export const CAPTURE_KINDS = [
  'terminal',
  'debug',
  'task',
  'file',
  'compose',
  'command',
  'otlp',
  'import',
  'connection',
  'browser',
  'agent',
  'system',
  'docker',
  'kubernetes',
  'pipe',
] as const;
export const AGENT_TOOLS = [
  'logline_list_shared_sources',
  'logline_search_logs',
  'logline_inspect_event',
  'logline_analyze_logs',
  'logline_get_trace',
  'logline_get_ai_calls',
  'logline_fetch_production',
  'logline_compare_with_production',
  'logline_wait_for_logs',
] as const;
export const AGENT_CLIENTS = ['claude-code', 'codex', 'cursor', 'copilot', 'other'] as const;
export const MILESTONES = [
  'first_capture',
  'first_search',
  'first_filtered_search',
  'first_view_switch',
  'first_connection',
  'first_share',
  'first_agent_call',
  'first_doctor_action',
  'first_log_breakpoint',
  'first_event_inspected',
  'first_investigate',
  'first_agent_session',
  'first_editor_mark',
  'first_insert_log',
  'first_test_rerun',
  'first_ci_connection',
] as const;
export type Milestone = (typeof MILESTONES)[number];
/** What someone did in the Logs panel, by name only. */
export const PANEL_ACTIONS = [
  'inspect_event',
  'copy_event',
  'show_context',
  'open_log_site',
  'open_source',
  'export',
  'copy_filtered',
  'copy_rows',
  'export_context',
  'import',
  'save_search',
  'delete_saved_search',
  'watch_search',
  'clear',
  'remove_source',
  'remove_run',
  'remove_finished_runs',
  'reload_agent_sessions',
  'stop',
  'run',
  'metric_query',
  'metric_watch',
  'copy_ai_call',
  'copy_span',
  'toggle_otlp',
  'connection_preview',
  'connection_fetch',
  'connection_read',
  'connection_sign_in',
  'connection_found',
  'agent_logs',
  'agent_transcript',
  'agent_terminal',
  'fix_show',
  'fix_review',
  'fix_dismiss',
  'tour_side_bar',
  'request_details',
  'save_parser',
  ...PANEL_ONLY_ACTIONS,
] as const;
export type PanelAction = (typeof PANEL_ACTIONS)[number];
/** The way in a first run took from the welcome, once per install. */
export const WELCOME_CHOICES = ['run', 'capture', 'file', 'connection', 'agent'] as const;
export type WelcomeChoice = (typeof WELCOME_CHOICES)[number];
/** The answer to the tour offered once a first run's logs arrive: the tour, or `dismissed` for Not now. */
export const TOUR_OFFER_CHOICES = ['tour', 'dismissed'] as const;
export type TourOfferChoice = (typeof TOUR_OFFER_CHOICES)[number];
/** The agent the one-step setup found: the editor's own, Claude Code, Codex, or Copilot. */
export const ONBOARDING_AGENTS = ['host', 'claude', 'codex', 'copilot'] as const;
export type OnboardingAgent = (typeof ONBOARDING_AGENTS)[number];
/** How far the one-step agent setup got; the three `failed_` steps say where it stopped. */
export const AGENT_ONBOARDING_STEPS = [
  'offered',
  'accepted',
  'declined',
  'dismissed',
  'finished',
  'failed_connect',
  'failed_share',
] as const;
export type AgentOnboardingStep = (typeof AGENT_ONBOARDING_STEPS)[number];
/** A notification Logline raised on its own: an offer to capture a dev server, or that capture is on. */
export const NUDGE_KINDS = [
  'capture_offer',
  'capture_notice',
  'browser_offer',
  'no_integration',
  'default_profile',
] as const;
export type NudgeKind = (typeof NUDGE_KINDS)[number];
export const NUDGE_STEPS = ['shown', 'accepted', 'never', 'dismissed'] as const;
export type NudgeStep = (typeof NUDGE_STEPS)[number];
/** Where outside the Logs panel someone came into Logline from. */
export const ENTRY_POINTS = [
  'status_bar',
  'explorer',
  'editor',
  'terminal_menu',
  'empty_state',
  'agent_hint',
  'add_menu',
] as const;
export type EntryPoint = (typeof ENTRY_POINTS)[number];
/** Captures that start without anyone asking for that run: the rest are a deliberate step. */
export const AUTOMATIC_CAPTURES: readonly string[] = ['debug', 'terminal', 'otlp'];
/** Why an agent tool call failed: its error code, never its message. */
export const AGENT_ERROR_CODES = [
  'NOT_SHARED',
  'SHARE_CHANGED',
  'INVALID_INPUT',
  'EVENT_UNAVAILABLE',
  'CANCELLED',
  'BUSY',
  'CONNECTION_UNAVAILABLE',
  'RANGE_TOO_LARGE',
  'REMOTE_ERROR',
  'RESULT_TOO_LARGE',
] as const;
/** The debugger a session used, from its debug type, as one of a few runtimes. */
export const DEBUGGERS = [
  'node',
  'browser',
  'extension_host',
  'python',
  'dotnet',
  'java',
  'go',
  'cpp',
  'rust',
  'php',
  'ruby',
  'dart',
  'other',
] as const;
export type Debugger = (typeof DEBUGGERS)[number];
const DEBUG_TYPES: Record<string, Debugger> = {
  node: 'node',
  'pwa-node': 'node',
  node2: 'node',
  'node-terminal': 'node',
  chrome: 'browser',
  'pwa-chrome': 'browser',
  msedge: 'browser',
  'pwa-msedge': 'browser',
  firefox: 'browser',
  extensionHost: 'extension_host',
  'pwa-extensionHost': 'extension_host',
  python: 'python',
  debugpy: 'python',
  coreclr: 'dotnet',
  clr: 'dotnet',
  dotnet: 'dotnet',
  java: 'java',
  go: 'go',
  cppdbg: 'cpp',
  cppvsdbg: 'cpp',
  lldb: 'rust',
  rust: 'rust',
  php: 'php',
  rdbg: 'ruby',
  ruby_lsp: 'ruby',
  dart: 'dart',
};
/** A debug type, which an extension can name anything, as one of the runtimes above. */
export function debuggerKind(type: string | undefined): Debugger {
  return (type && Object.hasOwn(DEBUG_TYPES, type) ? DEBUG_TYPES[type] : undefined) ?? 'other';
}
/** The test runners whose failures Logline reads, as `core/ci-log` names them. */
export const TEST_FRAMEWORKS = ['vitest', 'jest', 'node', 'tap', 'pytest', 'go', 'junit', 'dotnet', 'other'] as const;
/** The languages Insert Log writes, as `core/log-insert` names their families. */
export const INSERT_LANGUAGES = [
  'js',
  'python',
  'go',
  'java',
  'kotlin',
  'scala',
  'groovy',
  'csharp',
  'rust',
  'ruby',
  'php',
  'swift',
  'dart',
] as const;
/** Where Investigate was started from. */
export const INVESTIGATE_FROM = [
  'analyze',
  'inspector',
  'editor',
  'palette',
  'again',
  'overview',
  'row',
  'selection',
  'workflow',
] as const;
/** The workflows Ask agent starts, by their MCP prompt names. */
export const ASK_WORKFLOW_NAMES = ['triage', 'verify', 'slow-request', 'reproduce-prod'] as const;
/** The agents connected to Logline in an editor: its own, Claude Code, Codex, or Copilot. */
export const READY_AGENTS = ['host', 'claude', 'codex', 'copilot'] as const;
/** Agents whose sessions Logline reads. */
export const SESSION_AGENTS = ['claude-code', 'codex', 'copilot'] as const;
/** What failed inside Logline, by area, as one of these codes. */
export const ERROR_CODES = [
  'start_failed',
  'write_failed',
  'read_failed',
  'message_failed',
  'command_failed',
  'script_failed',
  'stream_failed',
] as const;
/** Where inside Logline something failed. */
export const ERROR_AREAS = [
  'bridge',
  'otlp',
  'connection',
  'import',
  'export',
  'capture',
  'panel',
  'command',
  'activation',
] as const;
/** What the Logs panel asks the host for that is timed: answers that read many events. */
export const TIMED_REQUESTS = ['analysis', 'traces', 'trace', 'ai_calls', 'details', 'context'] as const;
/** Which PowerShell a terminal ran: Windows PowerShell 5.1 (`powershell.exe`) or PowerShell 7 (`pwsh`). */
export function shellVariant(shellPath: string | undefined): 'windows_powershell' | 'pwsh' | 'other' {
  const name = (shellPath ?? '').split(/[\\/]/).pop()?.toLowerCase() ?? '';
  if (/^powershell(\.exe)?$/.test(name)) return 'windows_powershell';
  if (/^pwsh(-preview)?(\.exe)?$/.test(name)) return 'pwsh';
  return 'other';
}
/** What Log Doctor finds: its own checks and the OpenTelemetry conventions. */
export const DOCTOR_CODES = [
  'secret',
  'personal',
  'noisy',
  'missing-exception',
  'unstructured',
  'quiet-failure',
  'oversized',
  'contextless',
  'unnamed-service',
  'span-name-ids',
  'missing-route',
  'unmarked-error',
  'old-attributes',
  'unit-in-name',
] as const;
/**
 * What read a plain-text line, as `core/text-formats` names its formats: also logfmt, `rule` for any parsing rule, never
 * by its name, and `none` for a line nothing read.
 */
export const LINE_FORMATS = [
  'access',
  'timestamped',
  'clock',
  'ruby',
  'level',
  'syslog',
  'request',
  'dotnet',
  'logfmt',
  'rule',
  'none',
] as const;
/** The kinds of file Import logs… reads. */
export const IMPORT_FORMATS = ['jsonl', 'json', 'csv', 'har', 'text', 'logline'] as const;
/** What a search used, counted per session; field names only when they are Logline's own. */
export const SEARCH_OPERATORS = [
  'field',
  'negation',
  'regex',
  'time',
  'compare',
  'glob',
  'changed',
  'or',
  'summary',
] as const;
export type SearchOperator = (typeof SEARCH_OPERATORS)[number];
const FIELD_NAMES = [...BUILT_IN_FIELDS];

const connection = oneOf(...CONNECTION_TYPES);
/** Every event and the rule for each property it may carry. Anything else is dropped. */
export const USAGE_EVENTS: Record<string, Record<string, Rule>> = {
  installed: {},
  updated: { from: { kind: 'version' } },
  /** `ms`: how long activation took, sent with the event rather than as a perf event of its own. */
  activated: { ms: MS },
  active_day: {},
  milestone: { name: oneOf(...MILESTONES), after: DURATION },
  command: { id: { kind: 'enum', values: (vocabulary) => vocabulary.commands } },
  capture_started: { kind: oneOf(...CAPTURE_KINDS), auto: BOOL, by_default: BOOL },
  /** Something done in a side bar view, or with the AI usage item: once a session for each kind. */
  overview_action: { action: oneOf(...OVERVIEW_ACTIONS) },
  /** A run started from the Overview's Run section: what it came from, whether it ran before, and on an empty window. */
  run_from_overview: { origin: oneOf(...RUNNABLE_ORIGINS, 'command'), again: BOOL, first: BOOL },
  debug_session: { debugger: oneOf(...DEBUGGERS) },
  exception_snapshot: { debugger: oneOf(...DEBUGGERS), frames: COUNT, locals: COUNT },
  test_run: { framework: oneOf(...TEST_FRAMEWORKS), failed: COUNT, fixed: COUNT },
  log_inserted: { language: oneOf(...INSERT_LANGUAGES), styled: BOOL },
  terminal_checked: {
    shell: oneOf('posix', 'powershell', 'cmd'),
    integrated: BOOL,
    late: BOOL,
    variant: oneOf('windows_powershell', 'pwsh', 'other'),
    setting_off: BOOL,
  },
  /** Why a terminal without shell integration cannot be read: each cause once a session for each shell. */
  terminal_cause: {
    shell: oneOf('posix', 'powershell', 'cmd'),
    variant: oneOf('windows_powershell', 'pwsh', 'other'),
    cause: oneOf(...INTEGRATION_CAUSES),
  },
  uninstalled: { age: DURATION, reached: listOf(...MILESTONES), version: { kind: 'version' } },
  panel_opened: {},
  panel_size: { width: oneOf('narrow', 'medium', 'wide') },
  panel_action: { action: oneOf(...PANEL_ACTIONS) },
  welcome: { choice: oneOf(...WELCOME_CHOICES) },
  tour_offer: { choice: oneOf(...TOUR_OFFER_CHOICES) },
  view_opened: { view: oneOf(...USAGE_VIEWS), from: oneOf(...VIEW_SOURCES) },
  connection_added: { type: connection, auth: oneOf('password', 'iam', 'other') },
  connection_searched: { type: connection, ok: BOOL, ms: MS, rows: COUNT },
  connection_tailed: { type: connection },
  connection_sql_run: { type: connection, ok: BOOL },
  connection_tested: { type: connection, ok: BOOL },
  connection_agent_allowed: { type: connection },
  shared_with_agent: {
    how: oneOf('all', 'runs', 'event', 'auto'),
    sources: COUNT,
    events: COUNT,
    agents_ready: listOf(...READY_AGENTS),
  },
  sharing_stopped: { duration: DURATION, by: oneOf('user', 'closed') },
  exported_for_ai: {},
  exported_session: {},
  ask_copilot: {},
  investigate: {
    agent: oneOf('copilot', 'claude', 'codex', 'copy'),
    from: oneOf(...INVESTIGATE_FROM),
    ci: BOOL,
    workflow: oneOf(...ASK_WORKFLOW_NAMES),
  },
  investigate_outcome: { fixed: BOOL },
  investigate_read: { after: DURATION },
  agent_setup: {
    agent: oneOf('host', 'claude', 'codex', 'other', 'none'),
    outcome: oneOf('added', 'copied', 'terminal', 'failed', 'cancelled', 'unavailable'),
  },
  agent_onboarding: {
    step: oneOf(...AGENT_ONBOARDING_STEPS),
    agent: oneOf(...ONBOARDING_AGENTS),
  },
  nudge: { kind: oneOf(...NUDGE_KINDS), step: oneOf(...NUDGE_STEPS) },
  entry: { from: oneOf(...ENTRY_POINTS) },
  agent_connected: { client: oneOf(...AGENT_CLIENTS) },
  /** What a check right after an agent was set up found: its server registered or not, and started or not. */
  agent_check: {
    agent: oneOf('host', 'claude', 'codex'),
    result: oneOf('registered', 'failed', 'unknown', 'started', 'not_started'),
  },
  agent_handshake: {
    client: oneOf(...AGENT_CLIENTS),
    matched: BOOL,
    reason: oneOf('ok', 'other_folder', 'unexpanded'),
    shared: BOOL,
  },
  agent_tools_listed: { client: oneOf(...AGENT_CLIENTS), shared: BOOL },
  agent_tool: {
    tool: oneOf(...AGENT_TOOLS),
    via: oneOf('copilot', 'mcp'),
    client: oneOf(...AGENT_CLIENTS),
    ok: BOOL,
    code: oneOf(...AGENT_ERROR_CODES),
    ms: MS,
    result_size: { kind: 'bytes' },
    truncated: BOOL,
    redactions: COUNT,
  },
  first_tool_after_share: { after: DURATION },
  tour: { step: oneOf('started', 'finished', 'skipped') },
  guide_section: { section: { kind: 'enum', values: (vocabulary) => vocabulary.guideSections } },
  setting_changed: {
    key: { kind: 'enum', values: (vocabulary) => new Set(vocabulary.settings.keys()) },
    value: { kind: 'setting' },
  },
  perf: {
    op: oneOf('first_render', 'search', 'import', ...TIMED_REQUESTS),
    ms: MS,
    events: COUNT,
    formats: listOf(...IMPORT_FORMATS),
  },
  doctor_finding: { code: oneOf(...DOCTOR_CODES) },
  doctor_action: { action: oneOf('open', 'showEvents', 'fix', 'report') },
  feedback: { surface: oneOf('doctor', 'copilot'), code: oneOf(...DOCTOR_CODES), helpful: BOOL },
  prompt_answered: {
    prompt: oneOf('rating', 'feedback', 'update'),
    answer: oneOf('accepted', 'later', 'never', 'dismissed', 'failed'),
  },
  log_lens_clicked: {},
  log_breakpoint: { step: oneOf('set', 'hit') },
  compare_production: { ok: BOOL },
  error: {
    area: oneOf(...ERROR_AREAS),
    code: oneOf(...ERROR_CODES),
    command: { kind: 'enum', values: (vocabulary) => vocabulary.commands },
    // For a failure in the panel's own script: its type, whether it was a rejected promise, and where in the
    // released viewer.js it was thrown, which maps back to the source with that version's build.
    kind: oneOf(...PANEL_ERROR_KINDS),
    rejected: BOOL,
    line: POSITION,
    column: POSITION,
    // The tab the panel showed when its script failed.
    view: oneOf(...PANEL_VIEWS),
  },
  session_summary: {
    active_minutes: DURATION,
    session_length: DURATION,
    searches: COUNT,
    empty_searches: COUNT,
    events_inspected: COUNT,
    actions_used: listOf(...PANEL_ACTIONS),
    events_captured: COUNT,
    events_discarded: COUNT,
    events_truncated: COUNT,
    pct_json: PERCENT,
    pct_unclassified: PERCENT,
    pct_multiline: PERCENT,
    ...Object.fromEntries(LINE_FORMATS.map((format) => [`format_${format}`, COUNT])),
    source_maps_used: COUNT,
    otlp_protocols: listOf('http', 'grpc'),
    sources: COUNT,
    memory_mb: COUNT,
    trimmed: BOOL,
    peak_events_per_sec: COUNT,
    views_used: listOf(...USAGE_VIEWS),
    features_used: listOf(...CAPTURE_KINDS, ...AGENT_TOOLS),
    fields: listOf(...FIELD_NAMES),
    ...Object.fromEntries(SEARCH_OPERATORS.map((operator) => [`op_${operator}`, COUNT])),
    ...Object.fromEntries(CONNECTION_TYPES.map((type) => [`conn_${type}`, COUNT])),
    shares: COUNT,
    tool_calls: COUNT,
    unused_shares: COUNT,
    clients_used: listOf(...AGENT_CLIENTS),
    capture_default: BOOL,
    runtime_errors: COUNT,
    test_runs: COUNT,
    tests_failed: COUNT,
    exception_snapshots: COUNT,
    agent_sessions: COUNT,
    agents_followed: listOf(...SESSION_AGENTS),
    debuggers: listOf(...DEBUGGERS),
    commands_captured: COUNT,
    commands_uncaptured: COUNT,
    commands_unreadable: COUNT,
    terminals_unintegrated: COUNT,
    terminals_late: COUNT,
    inline_values: COUNT,
    investigations: COUNT,
    investigations_read: COUNT,
  },
};
export type UsageEventName = keyof typeof USAGE_EVENTS;

/** `0`, `1-9`, `10-99`, `100-999`, `1k-10k`, `10k-100k`, `100k+`. */
export function countBucket(n: number): string {
  if (!(n > 0)) return '0';
  if (n < 10) return '1-9';
  if (n < 100) return '10-99';
  if (n < 1000) return '100-999';
  if (n < 10_000) return '1k-10k';
  if (n < 100_000) return '10k-100k';
  return '100k+';
}

const MS_EDGES: [number, string][] = [
  [10, '<10ms'],
  [25, '10-24ms'],
  [50, '25-49ms'],
  [100, '50-99ms'],
  [250, '100-249ms'],
  [500, '250-499ms'],
  [1000, '500-999ms'],
  [5000, '1-5s'],
  [15_000, '5-15s'],
];
export function msBucket(ms: number): string {
  for (const [edge, label] of MS_EDGES) if (ms < edge) return label;
  return '15s+';
}

const MINUTE = 60_000;
const DURATION_EDGES: [number, string][] = [
  [MINUTE, '<1m'],
  [5 * MINUTE, '1-5m'],
  [15 * MINUTE, '5-15m'],
  [60 * MINUTE, '15-60m'],
  [6 * 60 * MINUTE, '1-6h'],
  [24 * 60 * MINUTE, '6-24h'],
  [7 * 24 * 60 * MINUTE, '1-7d'],
];
export function durationBucket(ms: number): string {
  for (const [edge, label] of DURATION_EDGES) if (ms < edge) return label;
  return '7d+';
}

/** `0`, `1-24`, `25-49`, `50-74`, `75-99`, `100`. */
export function percentBucket(percent: number): string {
  if (!(percent > 0)) return '0';
  if (percent >= 100) return '100';
  if (percent < 25) return '1-24';
  if (percent < 50) return '25-49';
  return percent < 75 ? '50-74' : '75-99';
}

/** How wide the Logs panel is: a stand-in for where it sits, which editors do not tell extensions. */
export function panelWidth(pixels: number): string {
  if (pixels < 400) return 'narrow';
  return pixels < 900 ? 'medium' : 'wide';
}

export function bytesBucket(bytes: number): string {
  if (bytes < 1024) return '<1KB';
  if (bytes < 8 * 1024) return '1-8KB';
  if (bytes < 32 * 1024) return '8-32KB';
  return '32KB+';
}

export function cpusBucket(cpus: number): string {
  if (cpus <= 2) return '1-2';
  if (cpus <= 4) return '3-4';
  if (cpus <= 8) return '5-8';
  if (cpus <= 16) return '9-16';
  return '17+';
}

export function ramBucket(bytes: number): string {
  const gb = bytes / 1024 ** 3;
  if (gb < 7.5) return '<8';
  if (gb < 15.5) return '8-15';
  if (gb < 31.5) return '16-31';
  return '32+';
}

/** The editor, from `vscode.env.appName`. */
export function hostApp(appName: string | undefined): string {
  const name = (appName ?? '').toLowerCase();
  if (name.includes('cursor')) return 'cursor';
  if (name.includes('windsurf')) return 'windsurf';
  if (name.includes('vscodium')) return 'vscodium';
  if (name.includes('visual studio code')) return 'vscode';
  return 'other';
}

/** Where the extension runs, from `vscode.env.remoteName`. */
export function remoteKind(remoteName: string | undefined): string {
  if (!remoteName) return 'none';
  if (remoteName === 'ssh-remote') return 'ssh';
  if (remoteName === 'wsl') return 'wsl';
  if (remoteName === 'dev-container' || remoteName === 'attached-container') return 'container';
  if (remoteName === 'codespaces') return 'codespaces';
  return 'other';
}

/** An MCP client's self-reported name, which can be anything, as one of a few known clients. */
export function agentClient(name: string | undefined): (typeof AGENT_CLIENTS)[number] {
  const lower = (name ?? '').toLowerCase();
  if (lower.includes('claude')) return 'claude-code';
  if (lower.includes('codex')) return 'codex';
  if (lower.includes('cursor')) return 'cursor';
  if (lower.includes('copilot')) return 'copilot';
  return 'other';
}

/** The common properties every event carries: the editor and machine, coarsely. */
export interface UsageEnvironment {
  version: string;
  vscode: string;
  appName?: string;
  uiKind: 'desktop' | 'web';
  remoteName?: string;
  platform: string;
  arch: string;
  cpus: number;
  totalMemory: number;
  /** A maintainer's own install, set by LOGLINE_USAGE_INTERNAL, so it can be left out of every chart. */
  internal?: boolean;
}

export function commonProperties(env: UsageEnvironment): UsageProperties {
  const internal: UsageProperties = env.internal ? { internal: true } : {};
  const version = (value: string) => (VERSION.test(value) ? value : 'unknown');
  return {
    version: version(env.version),
    vscode: version(env.vscode),
    host: hostApp(env.appName),
    ui: env.uiKind,
    remote: remoteKind(env.remoteName),
    os: ['darwin', 'win32', 'linux'].includes(env.platform) ? env.platform : 'other',
    arch: ['x64', 'arm64', 'arm', 'ia32'].includes(env.arch) ? env.arch : 'other',
    cpus: cpusBucket(env.cpus),
    ram_gb: ramBucket(env.totalMemory),
    ...internal,
  };
}

// Numbers only, and VS Code Insiders' own suffix: a free-form pre-release tag could carry anything.
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}(?:-insider)?$/;

function settingValue(rule: 'boolean' | 'number' | 'custom' | readonly string[], value: unknown): UsageValue {
  if (rule === 'boolean') return typeof value === 'boolean' ? value : 'custom';
  if (rule === 'number') return typeof value === 'number' ? countBucket(value) : 'custom';
  if (Array.isArray(rule)) return typeof value === 'string' && rule.includes(value) ? value : 'custom';
  return 'custom';
}

function check(
  rule: Rule,
  value: unknown,
  vocabulary: UsageVocabulary,
  properties: Record<string, unknown>,
): UsageValue | undefined {
  switch (rule.kind) {
    case 'enum': {
      if (typeof value !== 'string') return undefined;
      const values = typeof rule.values === 'function' ? rule.values(vocabulary) : rule.values;
      const allowed = 'has' in values ? (values as ReadonlySet<string>).has(value) : values.includes(value);
      return allowed ? value : undefined;
    }
    case 'list':
      return Array.isArray(value)
        ? [...new Set(value.filter((item): item is string => typeof item === 'string' && rule.values.includes(item)))]
        : undefined;
    case 'bool':
      return typeof value === 'boolean' ? value : undefined;
    case 'count':
      return typeof value === 'number' ? countBucket(value) : undefined;
    case 'ms':
      return typeof value === 'number' ? msBucket(value) : undefined;
    case 'duration':
      return typeof value === 'number' ? durationBucket(value) : undefined;
    case 'bytes':
      return typeof value === 'number' ? bytesBucket(value) : undefined;
    case 'percent':
      return typeof value === 'number' ? percentBucket(value) : undefined;
    case 'version':
      return typeof value === 'string' && VERSION.test(value) ? value : undefined;
    case 'position':
      return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_POSITION
        ? (value as number)
        : undefined;
    case 'setting': {
      const key = properties.key;
      const setting = typeof key === 'string' ? vocabulary.settings.get(key) : undefined;
      return setting ? settingValue(setting, value) : undefined;
    }
  }
}

/**
 * The event as it may be sent: only properties its schema names, each bucketed or
 * checked against its allowed values. Unknown events give `undefined`.
 */
export function sanitizeUsage(
  name: string,
  properties: Record<string, unknown>,
  vocabulary: UsageVocabulary,
): UsageProperties | undefined {
  const schema = Object.hasOwn(USAGE_EVENTS, name) ? USAGE_EVENTS[name] : undefined;
  if (!schema) return undefined;
  const clean: UsageProperties = {};
  for (const [key, rule] of Object.entries(schema)) {
    if (!Object.hasOwn(properties, key)) continue;
    const value = check(rule, properties[key], vocabulary, properties);
    if (value !== undefined) clean[key] = value;
  }
  return clean;
}

/** Which operators a search used, and which of Logline's own fields it filtered on. Never the values. */
export function queryFeatures(query: ParsedQuery): { operators: Set<SearchOperator>; fields: Set<string> } {
  const operators = new Set<SearchOperator>();
  const fields = new Set<string>();
  if (query.length > 1) operators.add('or');
  for (const group of query)
    for (const token of group) {
      if (token.negate) operators.add('negation');
      if (token.regex !== undefined) operators.add('regex');
      if (token.timestampRange || token.relativeMs !== undefined) operators.add('time');
      if (token.numericComparison || token.numericRange) operators.add('compare');
      if (token.glob) operators.add('glob');
      if (token.changed !== undefined) operators.add('changed');
      if (token.canonical !== undefined) {
        operators.add('field');
        if (BUILT_IN_FIELDS.has(token.canonical)) fields.add(token.canonical);
      }
    }
  return { operators, fields };
}
