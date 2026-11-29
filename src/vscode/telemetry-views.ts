import * as vscode from 'vscode';
import type { Ingestion } from '../capture/ingestion';
import type { RuntimeState } from '../capture/runtime-state';
import type { LogStore } from '../core/log-store';
import {
  genAiCallDetail,
  genAiMarkdown,
  readGenAiCalls,
  summarizeGenAiCalls,
  type GenAiCall,
  type GenAiCallDetail,
  type GenAiContentOptions,
  type GenAiSummary,
} from '../core/otel/gen-ai';
import type { MetricSeriesView, MetricStore } from '../core/otel/metrics';
import {
  buildTrace,
  spanDetail,
  summarizeTraces,
  traceLogs,
  type SpanDetail,
  type SpanStore,
  type TraceSummary,
  type TraceView,
} from '../core/otel/traces';
import { createRedactor } from '../core/redaction';
import { telemetryFindings, type TelemetryFinding } from '../core/telemetry-findings';
import type { LogTransfer } from './log-transfer';

// A trend line is 100 units wide; more points than this only make the message bigger.
const METRIC_TREND_POINTS = 60;
/** How many traces the Traces tab lists, newest first. */
const TRACE_LIST_LIMIT = 200;

/** What the telemetry views read: the window's span, metric, and log stores. */
export interface TelemetrySources {
  readonly spans: SpanStore;
  readonly metrics: MetricStore;
  readonly store: LogStore;
  readonly ingestion: Ingestion;
  readonly state: RuntimeState;
  /** Copies are redacted like exports. */
  readonly transfer: Pick<LogTransfer, 'redactionOptions'>;
}

/** The Traces, Metrics, and AI calls tabs, read from received spans and metrics, each cached until its store changes. */
export class TelemetryViews {
  private traceListCache?: { basis: string; traces: TraceSummary[]; total: number };
  private telemetryCache?: { basis: string; findings: TelemetryFinding[]; version: number };
  private aiCallCache?: { revision: number; calls: GenAiCall[]; summary: GenAiSummary };

  constructor(private readonly sources: TelemetrySources) {}

  /** Spans and retained logs that share a trace id. */
  traceView(traceId: string): TraceView {
    const id = traceId.toLowerCase();
    const spans = this.sources.spans.trace(id);
    const hasSpans = spans.length > 0;
    // Span rows shown in Logs carry the trace id too, and are not wanted when the spans are drawn; leaving them
    // out of the query keeps them from using up the 500 logs read. `kind:/^span$/` matches only that exact value.
    const query = `traceId:${JSON.stringify(id)}${hasSpans ? ' -kind:/^span$/' : ''}`;
    const read = this.sources.store.reversePage({ query }, 500);
    return {
      ...buildTrace(id, spans, traceLogs(read.events, id, hasSpans)),
      ...(read.hasMore ? { logsLimited: true as const } : {}),
    };
  }
  /** Recent traces from spans and from logs that carry a trace id. */
  traceList(): TraceSummary[] {
    const { spans, ingestion, state, store } = this.sources;
    // An open list asks again as spans and logs arrive, so an unchanged one is answered from the last answer.
    const basis = `${spans.revision}:${ingestion.sequence}:${state.generation}`;
    if (this.traceListCache?.basis !== basis) {
      // summarizeTraces skips span rows whether or not their spans are retained, so they only take room here.
      const events = store.reversePage({ query: 'exists:traceId -kind:/^span$/' }, 5000).events;
      const all = summarizeTraces(spans.entries(), events, Infinity);
      this.traceListCache = { basis, traces: all.slice(0, TRACE_LIST_LIMIT), total: all.length };
    }
    return this.traceListCache.traces;
  }
  /** How many traces there are to list, of which `traceList` holds the newest. */
  traceTotal(): number {
    this.traceList();
    return this.traceListCache!.total;
  }
  /** Semantic convention findings in received spans and metrics, recomputed only when either changes. */
  telemetryFindings(): { findings: TelemetryFinding[]; version: number } {
    const { spans, metrics } = this.sources;
    const basis = `${spans.revision}:${metrics.revision}`;
    if (this.telemetryCache?.basis !== basis) {
      this.telemetryCache = {
        basis,
        version: (this.telemetryCache?.version ?? 0) + 1,
        findings: telemetryFindings(spans.entries(), metrics.names()),
      };
    }
    return this.telemetryCache;
  }
  /** LLM calls, tool executions, and agent runs from received spans, recomputed only when GenAI spans change. */
  aiCallList(): GenAiSummary {
    return this.aiCalls().summary;
  }
  /** Every retained GenAI call, newest first: the same array until one arrives or leaves. */
  aiCallRecords(): readonly GenAiCall[] {
    return this.aiCalls().calls;
  }
  private aiCalls(): { calls: GenAiCall[]; summary: GenAiSummary } {
    const { spans } = this.sources;
    if (this.aiCallCache?.revision !== spans.genAiRevision) {
      const calls = readGenAiCalls(spans.entries());
      this.aiCallCache = { revision: spans.genAiRevision, calls, summary: summarizeGenAiCalls(calls) };
    }
    return this.aiCallCache;
  }
  /** One call with its conversation, the tools it ran, and the rest of its conversation across traces. */
  aiCallDetail(traceId: string, spanId: string, options: GenAiContentOptions = {}): GenAiCallDetail | undefined {
    return genAiCallDetail(this.sources.spans.trace(traceId.toLowerCase()), spanId.toLowerCase(), {
      ...options,
      conversationCalls: this.aiCalls().calls,
    });
  }
  /** Copy a call's conversation as Markdown, redacted like exports. */
  async copyAiCall(traceId: string, spanId: string): Promise<void> {
    const redactor = createRedactor(this.sources.transfer.redactionOptions());
    // Message text is redacted before it is cut to length; the rest of the call afterwards.
    const detail = this.aiCallDetail(traceId, spanId, { text: redactor.text });
    if (!detail) {
      void vscode.window.showWarningMessage('That AI call is no longer retained.');
      return;
    }
    await vscode.env.clipboard.writeText(genAiMarkdown(redactor.value(detail) as GenAiCallDetail));
    void vscode.window.showInformationMessage('Copied the AI call as Markdown.');
  }
  /** One span of a trace in full: every attribute and event kept. */
  spanDetail(traceId: string, spanId: string): SpanDetail | undefined {
    return spanDetail(this.sources.spans.trace(traceId.toLowerCase()), spanId.toLowerCase());
  }
  /** Copy a trace's id, a span's id, or the whole span as JSON, redacted like exports. */
  async copySpan(traceId: string, spanId?: string, whole = false): Promise<void> {
    if (!spanId || !whole) {
      await vscode.env.clipboard.writeText((spanId ?? traceId).toLowerCase());
      void vscode.window.showInformationMessage(spanId ? 'Copied the span id.' : 'Copied the trace id.');
      return;
    }
    const detail = this.spanDetail(traceId, spanId);
    if (!detail) {
      void vscode.window.showWarningMessage('That span is no longer retained.');
      return;
    }
    const redactor = createRedactor(this.sources.transfer.redactionOptions());
    await vscode.env.clipboard.writeText(JSON.stringify(redactor.value(detail), null, 2));
    void vscode.window.showInformationMessage('Copied the span as JSON.');
  }
  /** Recent OpenTelemetry metric series, most recently updated first, with enough points for a trend line. */
  metricList(): MetricSeriesView[] {
    return this.sources.metrics.list(METRIC_TREND_POINTS);
  }
}
