import type { GenAiCall, GenAiCallDetail, GenAiMessage, GenAiPart, GenAiSummary } from '../../core/otel/gen-ai';
import { callTokens, roleTitle } from '../../core/otel/gen-ai';
import { costOf, dollars, pricesNote, pricing, type CostSettings, type Pricing } from '../../core/model-prices';
import type { Snapshot } from '../../protocol/messages';
import type { Elements } from '../dom';
import { cell, create, infoCard, setStatus } from '../dom';
import type { EventScope } from '../event-scope';
import type { TabRailItem } from '../tab-rail';
import type { WebviewApi } from '../types';
import { action } from './ai-sections';
import { formatDuration } from './trace';

const REFRESH_MS = 5000;
// Short blocks open by default; long ones start collapsed so the conversation stays readable.
const OPEN_BELOW_CHARACTERS = 600;
const KIND_GLYPHS: Record<GenAiCall['kind'], string> = { model: '◆', tool: '⚙', agent: '▸', other: '·' };
// A response cut short by a limit or a filter reads as a warning.
const CUT_SHORT = new Set(['length', 'max_tokens', 'content_filter', 'max_output_tokens']);
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat();
// What the summary names model calls without a model; matches `summarizeGenAi`.
const UNKNOWN_MODEL = 'unknown model';

/** What a model call or a model's calls cost; nothing for a model with no price, or without tokens. */
export function modelCost(
  totals: Pick<GenAiCall, 'model' | 'inputTokens' | 'outputTokens' | 'cachedTokens' | 'cacheWriteTokens'>,
  costs: Pricing,
): number | undefined {
  if (!costs.show || (totals.inputTokens === undefined && totals.outputTokens === undefined)) return undefined;
  const price = costs.price(totals.model);
  return price ? costOf(callTokens(totals), price) : undefined;
}

/** `cost:>0.01`, `cost:<1`, `cost:0`: a search term that compares a call's cost, in US dollars. */
const COST_TERM = /^cost:(>=|<=|>|<|=)?(\d*\.?\d+)$/;
function costMatches(term: string, cost: number | undefined): boolean {
  const [, op = '>=', value] = COST_TERM.exec(term) ?? [];
  if (cost === undefined || value === undefined) return false;
  const limit = Number(value);
  return op === '>'
    ? cost > limit
    : op === '<'
      ? cost < limit
      : op === '<='
        ? cost <= limit
        : op === '='
          ? cost === limit
          : cost >= limit;
}

function tokens(value: number | undefined, short = false): string {
  if (value === undefined) return '–';
  return short && value >= 10000 ? compact.format(value) : whole.format(value);
}

/** What a call is, in a few words: `chat claude-sonnet-5-5`, `tool get_weather`, `agent planner`. */
export function callLabel(call: GenAiCall): string {
  if (call.kind === 'tool') return `tool ${call.tool ?? call.name}`;
  if (call.kind === 'agent') return `agent ${call.agent ?? call.name}`;
  return call.model ? `${call.operation} ${call.model}` : call.name;
}

/**
 * The AI tab's LLM calls: LLM calls, tool executions, and agent runs from
 * OpenTelemetry GenAI spans. Its rail narrows the list to a model, a kind of
 * call, or the failures, and the totals above the list follow the model chosen.
 * Opening a call shows its conversation in the inspector, with each tool
 * call's result beside it.
 */
export function createAiCalls(
  elements: Elements,
  api: WebviewApi,
  scope: EventScope,
  actions: {
    showTrace(traceId: string): void;
    formatTime(ms: number): string;
    /** Shows the list in place of the table. */
    revealList(): void;
    listVisible(): boolean;
    /** Shows the open call in the inspector, under a title. */
    inspect(title: string, tooltip?: string): void;
    /** Whether the inspector shows a call. */
    inspecting(): boolean;
    /** The rail beside the list: its models and filters. */
    rail?(title: string, items: TabRailItem[]): void;
    receiver(): { running: boolean; endpoint?: string };
  },
) {
  let summary: GenAiSummary | undefined;
  let revision: number | undefined;
  let pending = false;
  let loadedAt = -Infinity;
  let refresh: ReturnType<typeof setTimeout> | undefined;
  let current: { traceId: string; spanId: string } | undefined;
  let detail: GenAiCallDetail | undefined;
  /** The model chosen in the rail; the list shows only its calls. A model and a kind are never chosen together. */
  let model: string | undefined;
  /** The kind of call chosen in the rail; none shows every kind. */
  let kind: GenAiCall['kind'] | undefined;
  let errorsOnly = false;
  /** Each call's words the filter matches, lowercased once per summary rather than once per keystroke. */
  let searchText = new WeakMap<GenAiCall, string>();
  /** How costs are worked out, from the settings the snapshot carries. */
  let costs = pricing();
  let costKey = '{}';
  // A model with no price links to the setting that gives one.
  scope.click(elements.aiCallsTiles, (event) => {
    if ((event.target as HTMLElement).closest('[data-action="prices"]'))
      api.postMessage({ type: 'config', setting: 'logline.aiUsage.prices' });
  });

  // The empty list's Receive OpenTelemetry, drawn again with each summary, so it is handled here once.
  scope.click(elements.aiCallsTiles, (event) => {
    if ((event.target as HTMLElement).closest('[data-action="otlp"]'))
      api.postMessage({ type: 'toggleOtlp', enabled: true });
  });

  function load() {
    if (pending) return;
    pending = true;
    loadedAt = Date.now();
    api.postMessage({ type: 'aiCalls' });
  }

  // Agents call models in bursts, so a shown list refreshes at most once per interval.
  function refreshSoon() {
    if (refresh) return;
    refresh = setTimeout(
      () => {
        refresh = undefined;
        if (actions.listVisible()) load();
      },
      Math.max(0, loadedAt + REFRESH_MS - Date.now()),
    );
  }

  function show() {
    setStatus(elements.aiCallsStatus, 'Loading…');
    actions.revealList();
    load();
  }

  /** Stops refreshing once another view is shown. */
  function hide() {
    clearTimeout(refresh);
    refresh = undefined;
  }

  scope.track(hide);

  function open(traceId: string, spanId: string) {
    current = { traceId: traceId.toLowerCase(), spanId: spanId.toLowerCase() };
    detail = undefined;
    elements.aiCallStatus.textContent = 'Loading…';
    elements.aiCallTranscript.replaceChildren();
    elements.aiCallNavigation.hidden = true;
    actions.inspect('AI call');
    api.postMessage({ type: 'aiCall', ...current });
  }

  /** Forgets the call when the inspector closes, so a late reply for it is ignored. */
  function close() {
    current = undefined;
    detail = undefined;
    elements.aiCallTranscript.replaceChildren();
  }

  function openRow(target: EventTarget | null) {
    const row = (target as HTMLElement | null)?.closest<HTMLElement>('[data-span-id]');
    if (row?.dataset.traceId && row.dataset.spanId) open(row.dataset.traceId, row.dataset.spanId);
  }
  scope.click(elements.aiCallRows, (event) => openRow(event.target));
  scope.listen(elements.aiCallRows, 'keydown', (event) => {
    const key = (event as KeyboardEvent).key;
    if (key !== 'Enter' && key !== ' ') return;
    event.preventDefault();
    openRow(event.target);
  });
  // Typing narrows the rows only: the totals and the rail follow the rail's choice, not the filter.
  scope.listen(elements.aiCallsFilter, 'input', () => {
    if (summary?.total) renderRows(summary);
  });
  scope.click(elements.aiCallTrace, () => {
    if (current) actions.showTrace(current.traceId);
  });
  scope.click(elements.aiCallCopy, () => {
    if (current) api.postMessage({ type: 'copyAiCall', ...current });
  });
  const step = (offset: number) => {
    const target = detail?.conversation[detail.position + offset];
    if (target) open(target.traceId, target.spanId);
  };
  scope.click(elements.aiCallPrevious, () => step(-1));
  scope.click(elements.aiCallNext, () => step(1));

  /** The snapshot's call count and cost settings: keep the shown list current. */
  function update(calls: Snapshot['aiCalls'], settings?: CostSettings) {
    const key = JSON.stringify(settings ?? {});
    if (key !== costKey) {
      costKey = key;
      costs = pricing(settings);
      if (summary && actions.listVisible()) render();
    }
    const changed = calls?.revision !== revision;
    revision = calls?.revision;
    if (changed && actions.listVisible()) refreshSoon();
  }

  function receive(list: GenAiSummary) {
    pending = false;
    summary = list;
    searchText = new WeakMap();
    if (actions.listVisible()) render();
  }

  /** The receiver started or stopped: the empty list's card says how to start it, or where to send calls. */
  function receiverChanged() {
    if (summary && !summary.total && actions.listVisible()) render();
  }

  function receiveCall(message: { traceId: string; spanId: string; detail?: GenAiCallDetail }) {
    if (!actions.inspecting() || message.traceId !== current?.traceId || message.spanId !== current.spanId) return;
    if (!message.detail) {
      elements.aiCallStatus.textContent = 'This call is no longer retained.';
      return;
    }
    detail = message.detail;
    renderCall(message.detail);
  }

  function shown(calls: GenAiCall[]): GenAiCall[] {
    const terms = elements.aiCallsFilter.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return calls.filter((call) => {
      if (model !== undefined && (call.kind !== 'model' || (call.model ?? UNKNOWN_MODEL) !== model)) return false;
      if (kind && call.kind !== kind) return false;
      if (errorsOnly && !call.error) return false;
      if (!terms.length) return true;
      // Only a model call has a cost of its own: an agent run's tokens are those of its calls.
      const cost = call.kind === 'model' ? modelCost(call, costs) : undefined;
      if (terms.some((term) => COST_TERM.test(term) && !costMatches(term, cost))) return false;
      let text = searchText.get(call);
      if (text === undefined) {
        text = [call.name, call.model, call.tool, call.agent, call.provider, call.service, call.operation]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        searchText.set(call, text);
      }
      return terms.every((term) => COST_TERM.test(term) || text.includes(term));
    });
  }

  /** The rail: every call, each model with its calls and failures, each kind of call, and the failures only. */
  function railItems(list: GenAiSummary): TabRailItem[] {
    const choose = (change: () => void) => () => {
      change();
      render();
    };
    return [
      {
        kind: 'item',
        key: 'all',
        label: 'All calls',
        icon: 'all',
        meta: whole.format(list.total),
        selected: model === undefined && kind === undefined,
        onSelect: choose(() => {
          model = undefined;
          kind = undefined;
        }),
      },
      ...(list.models.length ? [{ kind: 'group', label: 'Models' } as TabRailItem] : []),
      ...list.models.map((totals): TabRailItem => ({
        kind: 'item',
        key: `model:${totals.model}`,
        label: totals.model,
        status: totals.provider,
        meta: [
          ...(totals.errors ? [`${whole.format(totals.errors)} failed`] : []),
          ...(costs.show ? [costLabel(modelCost(totals, costs))] : []),
          whole.format(totals.calls),
        ].join(' · '),
        selected: model === totals.model,
        title: model === totals.model ? 'Show every call' : `Show only ${totals.model} calls, with its totals`,
        // Choosing the chosen model again shows every call. A model's calls are all model calls, so it replaces a kind.
        onSelect: choose(() => {
          model = model === totals.model ? undefined : totals.model;
          kind = undefined;
        }),
      })),
      { kind: 'group', label: 'Kind' },
      ...kindCounts(list)
        .filter(([, , count]) => count > 0)
        .map(([name, label, count]): TabRailItem => ({
          kind: 'item',
          key: `kind:${name}`,
          label,
          meta: whole.format(count),
          selected: kind === name,
          // A kind replaces a model: a model's calls are never tool calls or agent runs.
          onSelect: choose(() => {
            kind = kind === name ? undefined : name;
            model = undefined;
          }),
        })),
      { kind: 'group', label: 'Show' },
      {
        kind: 'item',
        key: 'errors',
        label: 'Errors only',
        meta: whole.format(list.errors),
        checked: errorsOnly,
        onSelect: choose(() => (errorsOnly = !errorsOnly)),
      },
    ];
  }

  function render() {
    if (!summary) return;
    const empty = !summary.total;
    elements.aiCallsControls.hidden = empty;
    elements.aiCallsTable.hidden = empty;
    if (empty) {
      const { running, endpoint } = actions.receiver();
      // The status is announced, so it says there is nothing yet, and why, as the card does.
      setStatus(
        elements.aiCallsStatus,
        running ? 'No LLM calls yet' : 'No LLM calls yet · the OpenTelemetry receiver is stopped',
        true,
      );
      const start = action('otlp', 'Receive OpenTelemetry', 'Start the OpenTelemetry receiver', '', true);
      elements.aiCallsTiles.replaceChildren(
        infoCard(
          'No LLM calls yet',
          running
            ? `Apps instrumented with the OpenTelemetry GenAI conventions, such as OpenLLMetry or the OpenAI and Anthropic instrumentations, send their LLM calls, tool executions, and agent runs to ${endpoint ?? 'the receiver'}.`
            : 'Start the OpenTelemetry receiver, then run an app instrumented with the GenAI conventions.',
          running ? [] : [start],
        ),
      );
      elements.aiCallRows.replaceChildren();
      actions.rail?.('AI calls', []);
      return;
    }
    // A choice whose calls are no longer retained has left the rail, so it no longer narrows the list.
    if (model !== undefined && !summary.models.some((totals) => totals.model === model)) model = undefined;
    if (kind !== undefined && !kindCounts(summary).some(([name, , count]) => name === kind && count > 0))
      kind = undefined;
    const chosen = summary.models.find((totals) => totals.model === model);
    elements.aiCallsTiles.replaceChildren(...(chosen ? modelTiles(chosen, costs) : tiles(summary, costs)));
    actions.rail?.('AI calls', railItems(summary));
    renderRows(summary);
  }

  /** The calls the rail and the filter leave, and the status that counts them. */
  function renderRows(list: GenAiSummary) {
    const rows = shown(list.calls);
    setStatus(
      elements.aiCallsStatus,
      `${whole.format(list.total)} AI ${list.total === 1 ? 'call' : 'calls'}` +
        (list.errors ? ` · ${whole.format(list.errors)} failed` : '') +
        (list.total > list.calls.length ? ` · newest ${whole.format(list.calls.length)} listed` : '') +
        (rows.length < list.calls.length ? ` · ${whole.format(rows.length)} match` : '') +
        (model !== undefined ? ` · ${model} only` : '') +
        ' · Choose one to read its conversation',
    );
    elements.aiCallsCostHead.hidden = !costs.show;
    elements.aiCallsCostHead.title = `What the call's tokens cost. ${pricesNote(costs)}.`;
    elements.aiCallRows.replaceChildren(...rows.map(callRow));
  }

  /** What a call cost; nothing for one that is no model call, or that reported no tokens, such as a failed one. */
  function callCost(call: GenAiCall): string {
    if (call.kind !== 'model' || (call.inputTokens === undefined && call.outputTokens === undefined)) return '';
    return costLabel(modelCost(call, costs));
  }

  function callRow(call: GenAiCall): HTMLTableRowElement {
    const row = create('tr', `ai-call-row${call.error ? ' trace-error' : ''}`);
    row.dataset.traceId = call.traceId;
    row.dataset.spanId = call.spanId;
    row.tabIndex = 0;
    const label = callLabel(call);
    row.ariaLabel = `${label}, ${formatDuration(call.durationMs)}${call.error ? ', failed' : ''}`;
    const operation = cell(`${KIND_GLYPHS[call.kind]} ${label}`, 'trace-name ai-operation');
    operation.title = [call.name, call.provider, call.service, call.errorMessage && `Error: ${call.errorMessage}`]
      .filter(Boolean)
      .join('\n');
    const usage = cell(
      call.inputTokens === undefined && call.outputTokens === undefined
        ? ''
        : `${tokens(call.inputTokens, true)} → ${tokens(call.outputTokens, true)}`,
      'ai-tokens',
    );
    if (call.cachedTokens) usage.title = `${tokens(call.cachedTokens)} of the input tokens were cached`;
    const finish = cell((call.finishReasons ?? []).join(', '), 'ai-finish');
    if (call.finishReasons?.some((reason) => CUT_SHORT.has(reason))) {
      finish.classList.add('ai-cut-short');
      finish.title = 'The response was cut short by a limit or a filter';
    }
    row.append(
      cell(actions.formatTime(call.startMs), 'time'),
      operation,
      cell(call.agent ?? '', 'ai-agent'),
      usage,
      cell(formatDuration(call.durationMs), 'trace-duration'),
      finish,
    );
    if (costs.show) row.append(cell(callCost(call), 'ai-tokens'));
    return row;
  }

  function renderCall(view: GenAiCallDetail) {
    const { call } = view;
    actions.inspect(
      `${KIND_GLYPHS[call.kind]} ${callLabel(call)}`,
      `${call.name}\nTrace ${call.traceId}\nSpan ${call.spanId}`,
    );
    elements.aiCallStatus.textContent = [
      call.provider,
      call.agent && `agent ${call.agent}`,
      formatDuration(call.durationMs),
      (call.inputTokens !== undefined || call.outputTokens !== undefined) &&
        `${tokens(call.inputTokens)} in${call.cachedTokens ? ` (${tokens(call.cachedTokens)} cached)` : ''} → ${tokens(call.outputTokens)} out`,
      costs.show && callCost(call),
      call.finishReasons?.length && `finish ${call.finishReasons.join(', ')}`,
      call.error && `failed${call.errorMessage ? `: ${call.errorMessage}` : ''}`,
    ]
      .filter(Boolean)
      .join(' · ');
    const count = view.conversation.length;
    elements.aiCallNavigation.hidden = count < 2;
    elements.aiCallPosition.textContent = `${view.position + 1} of ${count}`;
    elements.aiCallPrevious.disabled = view.position <= 0;
    elements.aiCallNext.disabled = view.position >= count - 1;
    if (!view.messages.length) {
      const note = create('p', 'ai-empty');
      note.textContent = call.hasContent
        ? 'This call recorded content Logline does not recognize.'
        : 'This call has no message content. Most SDKs leave prompts and responses out unless you turn on content capture, for example OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT=true.';
      elements.aiCallTranscript.replaceChildren(note);
      return;
    }
    elements.aiCallTranscript.replaceChildren(...view.messages.map((message) => messageBlock(message, view)));
  }

  return {
    show,
    hide,
    open,
    close,
    update,
    receive,
    receiverChanged,
    receiveCall,
  };
}

function tile(label: string, value: string, detail?: string) {
  const element = create('div', 'analysis-tile');
  const name = create('span', 'tile-label', label);
  const number = create('strong', 'tile-value', value);
  element.append(name, number);
  if (detail) {
    const note = create('span', 'tile-detail', detail);
    element.append(note);
  }
  return element;
}

/** A cost as a list shows it: `≈ $0.047`, or `no price` for a model the price table does not know. */
const costLabel = (cost: number | undefined) => (cost === undefined ? 'no price' : `≈ ${dollars(cost)}`);

/** The Cost tile: every priced model's calls, and how many models have no price, with a link to give one. */
function costTile(models: GenAiSummary['models'], costs: Pricing): HTMLElement[] {
  if (!costs.show || !models.length) return [];
  let total = 0;
  let unpriced = 0;
  for (const totals of models) {
    const cost = modelCost(totals, costs);
    if (cost === undefined) unpriced++;
    else total += cost;
  }
  const element = tile(
    'Cost',
    unpriced === models.length ? 'no price' : `≈ ${dollars(total)}`,
    unpriced ? `${whole.format(unpriced)} ${unpriced === 1 ? 'model has' : 'models have'} no price` : pricesNote(costs),
  );
  element.title = pricesNote(costs);
  if (unpriced) {
    const link = action('prices', 'Add a price', 'Set prices for models in logline.aiUsage.prices');
    link.classList.add('tile-link');
    element.append(link);
  }
  return [element];
}

function tiles(summary: GenAiSummary, costs: Pricing): HTMLElement[] {
  const modelErrors = summary.models.reduce((sum, model) => sum + model.errors, 0);
  const toolErrors = summary.tools.reduce((sum, tool) => sum + tool.errors, 0);
  const cached = summary.inputTokens ? Math.round((summary.cachedTokens / summary.inputTokens) * 100) : 0;
  return [
    tile(
      'Model calls',
      whole.format(summary.modelCalls),
      modelErrors ? `${whole.format(modelErrors)} failed` : undefined,
    ),
    tile(
      'Tokens',
      `${tokens(summary.inputTokens, true)} → ${tokens(summary.outputTokens, true)}`,
      cached ? `${cached}% of input cached` : 'input → output',
    ),
    ...(summary.p50Ms !== undefined
      ? [tile('Latency', `p50 ${formatDuration(summary.p50Ms)}`, `p95 ${formatDuration(summary.p95Ms!)}`)]
      : []),
    tile('Tool calls', whole.format(summary.toolCalls), toolErrors ? `${whole.format(toolErrors)} failed` : undefined),
    ...costTile(summary.models, costs),
  ];
}

/** The kinds of call the rail offers, with how many of each are retained. */
function kindCounts(summary: GenAiSummary): [GenAiCall['kind'], string, number][] {
  return [
    ['model', 'Model calls', summary.modelCalls],
    ['tool', 'Tool calls', summary.toolCalls],
    ['agent', 'Agent runs', summary.agentRuns],
  ];
}

/** One model's totals, shown in place of every call's while the rail narrows the list to it. */
function modelTiles(model: GenAiSummary['models'][number], costs: Pricing): HTMLElement[] {
  const cached = model.inputTokens ? Math.round((model.cachedTokens / model.inputTokens) * 100) : 0;
  return [
    tile(model.model, whole.format(model.calls), model.errors ? `${whole.format(model.errors)} failed` : 'calls'),
    tile(
      'Tokens',
      `${tokens(model.inputTokens, true)} → ${tokens(model.outputTokens, true)}`,
      cached ? `${cached}% of input cached` : 'input → output',
    ),
    tile('Latency', `p50 ${formatDuration(model.p50Ms)}`, `p95 ${formatDuration(model.p95Ms)}`),
    ...costTile([model], costs),
  ];
}

function block(summary: string, body: HTMLElement[], open: boolean, className = 'ai-block'): HTMLDetailsElement {
  const details = create('details', className);
  details.open = open;
  const heading = create('summary', '', summary);
  details.append(heading, ...body);
  return details;
}

function pre(text: string): HTMLElement {
  const element = create('pre', 'ai-code', text);
  return element;
}

function cutNote(): HTMLElement {
  const note = create('p', 'ai-cut', 'Showing the first 16 KB.');
  return note;
}

function partBlock(part: GenAiPart, detail: GenAiCallDetail): HTMLElement {
  const length = (part.text ?? part.value ?? '').length;
  const open = length < OPEN_BELOW_CHARACTERS;
  const cut = part.truncated ? [cutNote()] : [];
  if (part.kind === 'text') {
    const text = create('div', 'ai-text', part.text ?? '');
    if (!cut.length) return text;
    const wrapper = create('div');
    wrapper.append(text, ...cut);
    return wrapper;
  }
  if (part.kind === 'reasoning') return block('Reasoning', [pre(part.text ?? ''), ...cut], open);
  if (part.kind === 'tool_call') {
    const run = part.id && Object.hasOwn(detail.toolRuns, part.id) ? detail.toolRuns[part.id] : undefined;
    const outcome = run ? ` · ${run.error ? 'failed' : 'ok'} · ${formatDuration(run.durationMs)}` : '';
    const body = [pre(part.value ?? ''), ...cut];
    if (run?.result !== undefined) {
      const label = create(
        'p',
        'ai-result-label',
        run.error && run.errorMessage ? `Result · ${run.errorMessage}` : 'Result',
      );
      body.push(label, pre(run.result), ...(run.truncated ? [cutNote()] : []));
    }
    const details = block(`Tool call ${part.name ?? 'tool'}${outcome}`, body, open, 'ai-block ai-tool');
    if (run?.error) details.classList.add('ai-failed');
    return details;
  }
  if (part.kind === 'tool_result')
    return block(`Tool result${part.name ? ` ${part.name}` : ''}`, [pre(part.value ?? ''), ...cut], open);
  return block(part.name ?? 'Part', [pre(part.value ?? part.text ?? ''), ...cut], false);
}

function messageBlock(message: GenAiMessage, detail: GenAiCallDetail): HTMLElement {
  const article = create(
    'article',
    `ai-message ai-role-${message.role.replace(/[^a-z]/gi, '')}${message.output ? ' ai-output' : ''}`,
  );
  const heading = create('h4', '', roleTitle(message));
  // Instructions and the tools on offer matter less than the exchange, so they start collapsed.
  if (message.role === 'system') {
    const lines = message.parts.reduce((sum, part) => sum + (part.text ?? part.value ?? '').split('\n').length, 0);
    article.append(
      block(
        `System instructions (${lines} ${lines === 1 ? 'line' : 'lines'})`,
        message.parts.map((part) => partBlock(part, detail)),
        false,
        'ai-block ai-system',
      ),
    );
    return article;
  }
  if (message.role === 'tools') {
    article.append(
      block(
        `${message.parts.length} ${message.parts.length === 1 ? 'tool' : 'tools'} available`,
        message.parts.map((part) => block(part.name ?? 'tool', [pre(part.value ?? '')], false)),
        false,
        'ai-block ai-system',
      ),
    );
    return article;
  }
  article.append(heading, ...message.parts.map((part) => partBlock(part, detail)));
  return article;
}
