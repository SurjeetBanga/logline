/**
 * `document.createElement` under a short name. The panel builds some 270 elements, and the minified script keeps
 * `document.createElement` in full at every call site; an imported function is one or two letters. Its class and
 * text come with it for the same reason: `className` and `textContent`, set at each call site, are kept in full too.
 * A button is a plain button, never a form's submit button.
 */
export function create<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string | null,
): HTMLElementTagNameMap[K];
export function create(tag: string, className?: string, text?: string | null): HTMLElement;
export function create(tag: string, className?: string, text?: string | null): HTMLElement {
  const element = document.createElement(tag);
  if (tag === 'button') (element as HTMLButtonElement).type = 'button';
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

export function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing viewer element: ${id}`);
  return node as T;
}
// The ids of the page elements the panel uses, grouped by element type. getElements() returns each one under its
// id. Listing an id once, instead of `id: element<Type>('id')` per element, spells each name once in the
// shipped script.
const BUTTONS = [
  'cellFilterInclude',
  'cellFilterExclude',
  'emptyCapture',
  'emptyRunCommand',
  'emptyShellDocs',
  'emptyPowershell',
  'emptyShellFix',
  'emptyOpenFile',
  'emptyConnection',
  'emptyAgent',
  'logsTab',
  'searchClear',
  'summaryRows',
  'summaryCopy',
  'searchChart',
  'searchHighlight',
  'metricRun',
  'metricWatch',
  'metricShowLogs',
  'metricShowLocal',
  'connectionCompare',
  'connectionAgents',
  'connectionLink',
  'connectionSyntax',
  'compare',
  'connectionRun',
  'connectionTail',
  'connectionSql',
  'copyResults',
  'searchHelp',
  'searchTools',
  'saveSearch',
  'viewButton',
  'viewHighlightDot',
  'highlightAddSearch',
  'highlightAdd',
  'cellFilterHighlight',
  'cellFilterColor',
  'markerMenu',
  'markerRemove',
  'markerAfter',
  'addMarker',
  'pinToggle',
  'fieldsAll',
  'parserCancel',
  'parserSave',
  'fieldsNone',
  'analyze',
  'levelButton',
  'railToggle',
  'railStopAll',
  'tabRailToggle',
  'follow',
  'moreActions',
  'help',
  'updateButton',
  'takeTour',
  'suggestFeature',
  'about',
  'tourHintStart',
  'tourHintDismiss',
  'config',
  'manage',
  'export',
  'import',
  'openBrowser',
  'clear',
  'captureToggle',
  'shareAgent',
  'shareSpecificRuns',
  'shareMenuButton',
  'shareToggle',
  'statusAction',
  'shareSettings',
  'older',
  'newer',
  'statusCapture',
  'statusOtlp',
  'statusAgents',
  'statusIssues',
  'statusTroubleshoot',
  'issuesChip',
  'inspectorClose',
  'railAdd',
  'railAddRun',
  'railAddFile',
  'railAddSystem',
  'railAddDocker',
  'railAddKubernetes',
  'railAddService',
  'railAddCi',
  'railAddDatabase',
  'railAddOtlp',
  'railAddAgents',
  'showMetrics',
  'showIssues',
  'showCompare',
  'memorySettings',
  'statusIcon',
  'contextClose',
  'contextExport',
  'traces',
  'requestsEmpty',
  'metricsEmpty',
  'compareEmpty',
  'metrics',
  'aiCalls',
  'aiCallPrevious',
  'aiCallNext',
  'aiCallTrace',
  'aiCallCopy',
  'otlpStatus',
  'traceFilter',
  'traceCopyId',
  'traceWaterfall',
  'traceTimeline',
  'traceFlameGraph',
  'traceCompareWith',
  'requestsList',
  'requestsMap',
  'requestsAll',
  'requestsReceiver',
  'breakOnLogs',
  'aboutClose',
  'aboutWhatsNew',
  'aboutAuthor',
  'aboutGithub',
  'aboutIssue',
  'aboutCopy',
  'feedbackCancel',
  'feedbackSuggestTab',
  'feedbackVoteTab',
  'feedbackSend',
  'feedbackGithub',
  'saveSearchCancel',
  'doctor',
  'connectionTab',
  'rowHintDismiss',
] as const;
const PLAIN = [
  'cellFilterMenu',
  'cellFilterLabel',
  'cellFilterReason',
  'empty',
  'emptyActions',
  'emptyWelcome',
  'welcomeNote',
  'emptyUnreadable',
  'emptyUnreadableTitle',
  'emptyUnreadableDetail',
  'logsView',
  'summaryView',
  'summaryTitle',
  'summaryNote',
  'summaryStatus',
  'summarySpoken',
  'summaryBody',
  'searchEditor',
  'searchChips',
  'searchError',
  'connectionBar',
  'metricQuery',
  'metricQueryStatus',
  'metricChart',
  'metricSelection',
  'metricSelectionText',
  'connectionServiceLabel',
  'compareView',
  'compareStatus',
  'compareDetail',
  'connectionPreview',
  'connectionResult',
  'searchHelpPanel',
  'searchToolsPanel',
  'savedSearchList',
  'fieldsPanel',
  'highlightsPanel',
  'viewPanel',
  'highlightList',
  'highlightMessage',
  'pinStrip',
  'fieldList',
  'analysisView',
  'analysisStatus',
  'analysisZoom',
  'analysisContent',
  'levelMenu',
  'sourceRail',
  'railList',
  'tabRail',
  'tabRailTitle',
  'tabRailList',
  'railResizer',
  'tabRailResizer',
  'actionsMenu',
  'tourHint',
  'helpBadge',
  'sharePanel',
  'shareAsk',
  'shareNext',
  'shareNextText',
  'shareNextStep',
  'fixBanner',
  'shareState',
  'shareRunsHint',
  'shareScope',
  'status',
  'page',
  'pageNumber',
  'memoryFill',
  'memoryText',
  'statusPanel',
  'statusCaptureText',
  'statusOtlpText',
  'statusAgentsText',
  'statusIssuesRow',
  'statusIssuesText',
  'inspector',
  'inspectorTitle',
  'inspectorMeta',
  'inspectorNav',
  'inspectorBody',
  'inspectorResizer',
  'railAddMenu',
  'memorySummary',
  'memoryDetails',
  'mode',
  'counts',
  'contextStatus',
  'contextDetails',
  'traceView',
  'tracesView',
  'tracesStatus',
  'requestOperations',
  'requestOperationTable',
  'requestRecent',
  'requestsTitle',
  'requestsHint',
  'serviceMap',
  'traceTable',
  'traceFlame',
  'traceCompare',
  'metricsView',
  'metricsStatus',
  'metricsCards',
  'metricDetail',
  'aiCallsView',
  'aiCallsStatus',
  'aiCallsTiles',
  'aiCallsCostHead',
  'aiCallsControls',
  'aiSection',
  'aiCallView',
  'aiCallNavigation',
  'aiCallPosition',
  'aiCallStatus',
  'aiCallTranscript',
  'traceStatus',
  'traceHotspots',
  'aboutVersion',
  'aboutEditor',
  'aboutSystem',
  'feedbackSuggest',
  'feedbackVote',
  'feedbackCount',
  'feedbackPreview',
  'parserSample',
  'parserCount',
  'parserPreview',
  'parserStatus',
  'parserProblem',
  'feedbackChoices',
  'feedbackNote',
  'feedbackStatus',
  'doctorCount',
  'doctorView',
  'connectionTabLabel',
  'connectionTabClose',
  'connectionView',
  'doctorList',
  'rowHint',
] as const;
const INPUTS = [
  'collapseRepeats',
  'showSince',
  'parserName',
  'parserTimeFormat',
  'parserLevels',
  'search',
  'highlightInput',
  'metricInput',
  'connectionNative',
  'connectionService',
  'shareScopeAll',
  'shareScopeRuns',
  'metricsFilter',
  'aiCallsFilter',
  'saveSearchName',
] as const;
const TABLE_SECTIONS = ['logs', 'compareRows', 'contextLogs', 'tracesRows', 'aiCallRows', 'traceRows'] as const;
const SELECTS = [
  'metricConnection',
  'metricRange',
  'compareBaseline',
  'compareLocal',
  'connectionRange',
  'feedbackArea',
  'parserSource',
] as const;
const DIALOGS = ['contextDialog', 'saveSearchDialog', 'feedbackDialog', 'aboutDialog', 'parserDialog'] as const;
const ULISTS = ['pinList', 'metricSuggestions', 'connectionServices', 'fieldSuggestions'] as const;
const FORMS = ['feedbackForm', 'saveSearchForm', 'parserForm'] as const;
const TABLE_ROWS = ['compareHead'] as const;
const TABLES = ['aiCallsTable'] as const;
const OLISTS = ['traceHotspotList'] as const;
const TEXT_AREAS = ['feedbackText', 'parserPattern'] as const;

type Ids<T extends readonly string[], E extends HTMLElement> = { readonly [K in T[number]]: E };
export type Elements = Ids<typeof BUTTONS, HTMLButtonElement> &
  Ids<typeof PLAIN, HTMLElement> &
  Ids<typeof INPUTS, HTMLInputElement> &
  Ids<typeof TABLE_SECTIONS, HTMLTableSectionElement> &
  Ids<typeof SELECTS, HTMLSelectElement> &
  Ids<typeof DIALOGS, HTMLDialogElement> &
  Ids<typeof ULISTS, HTMLUListElement> &
  Ids<typeof FORMS, HTMLFormElement> &
  Ids<typeof TABLE_ROWS, HTMLTableRowElement> &
  Ids<typeof TABLES, HTMLTableElement> &
  Ids<typeof OLISTS, HTMLOListElement> &
  Ids<typeof TEXT_AREAS, HTMLTextAreaElement>;

export function getElements(): Elements {
  const elements: Record<string, HTMLElement> = {};
  for (const ids of [
    BUTTONS,
    PLAIN,
    INPUTS,
    TABLE_SECTIONS,
    SELECTS,
    DIALOGS,
    ULISTS,
    FORMS,
    TABLE_ROWS,
    TABLES,
    OLISTS,
    TEXT_AREAS,
  ])
    for (const id of ids) elements[id] = element(id);
  return elements as Elements;
}

/** Change a toolbar button's text while keeping its icon. */
export function setLabel(button: HTMLElement, text: string) {
  const label = button.querySelector?.<HTMLElement>('.button-label');
  if (label) label.textContent = text;
  else button.textContent = text;
}
export function cell(text: string | number | boolean | undefined, className?: string) {
  return create('td', className, String(text ?? ''));
}

export function emptyMessage(text: string) {
  return create('p', 'popover-empty', text);
}

/**
 * A card with a title, a line under it, and its actions: what a view or section says while it has nothing to show,
 * and how to start, and what Sharing shares. A pill before the title gives its state, coloured by `phase`.
 */
export function infoCard(
  title: string,
  meta: string,
  buttons: HTMLElement[] = [],
  pill?: { text: string; phase: string },
): HTMLElement {
  const card = create('div', 'card info-card');
  if (pill) {
    card.dataset.phase = pill.phase;
    card.append(create('span', 'ai-pill', pill.text));
  }
  const text = create('div', 'card-text');
  text.append(create('div', 'card-heading', title), create('div', 'card-meta', meta));
  card.append(text);
  if (buttons.length) {
    const actions = create('span', 'card-actions');
    actions.append(...buttons);
    card.append(actions);
  }
  return card;
}

/** A button on a card, drawn as the Share panel draws its own; `primary` for the one thing to do. */
export function cardButton(text: string, title: string, primary = false): HTMLButtonElement {
  const button = create('button', primary ? 'share-toggle primary' : 'share-toggle', text);
  button.title = title;
  return button;
}

/**
 * Shows a view's card for having nothing yet in `container`, built again only when `key`, what the card says,
 * changed: a list refreshed every few seconds keeps the same card, and focus on its button.
 */
export function showCard(container: HTMLElement, key: string, build: () => HTMLElement): void {
  container.hidden = false;
  if (container.dataset.card === key) return;
  container.dataset.card = key;
  container.replaceChildren(build());
}

/**
 * Set a view's status line. While a card under it says the view has nothing yet, with `card`, the line keeps the
 * card's title for screen readers to announce, and is not shown a second time.
 */
export function setStatus(status: HTMLElement, text: string, card = false): void {
  status.textContent = text;
  status.classList.toggle('announced', card);
}
