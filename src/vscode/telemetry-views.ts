import * as vscode from 'vscode';
import type { Ingestion } from '../capture/ingestion';
import type { RuntimeState } from '../capture/runtime-state';
import type { LogStore } from '../core/log-store';
import { flameGraph, type FlameGraph } from '../core/otel/flame-graph';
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
import { serviceMap, type ServiceMap } from '../core/otel/service-map';
import {
  compareCandidates,
  compareTraces,
  type CompareCandidates,
  type TraceComparison,
} from '../core/otel/trace-compare';
import { narrows, tracesIn, type TraceScope } from '../core/otel/trace-scope';
import {
  buildTrace,
  spanDetail,
  correlatedLogs,
  summarizeTraces,
  traceLogs,
  type SpanDetail,
  type SpanStore,
  type TraceSummary,
  type TraceView,
} from '../core/otel/traces';
import { createRedactor } from '../core/redaction';
import { RequestIndex, type RequestList } from '../core/request-list';
import { telemetryFindings, type TelemetryFinding } from '../core/telemetry-findings';
import type { LogTransfer } from './log-transfer';

// A trend line is 100 units wide; more points than this only make the message bigger.
const METRIC_TREND_POINTS = 60;
/** How many requests the Requests tab lists, newest first. */
const REQUEST_LIST_LIMIT = 200;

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

/** The Requests, Metrics, and AI calls tabs, read from logs, spans, and metrics, each cached until its store changes. */
export class TelemetryViews {
  private readonly requests = new RequestIndex();
  private requestCache?: { basis: string; list: RequestList };
  private spanTraceCache?: { revision: number; traces: TraceSummary[] };
  private mapCache?: { revision: number; map: ServiceMap };
  private telemetryCache?: { basis: string; findings: TelemetryFinding[]; version: number };
  private aiCallCache?: { revision: number; calls: GenAiCall[]; summary: GenAiSummary };

  constructor(private readonly sources: TelemetrySources) {}

  /** Spans and retained logs that share a trace id, or with `by`, the logs that share a request id. */
  traceView(traceId: string, by?: 'requestId'): TraceView {
    if (by === 'requestId') {
      const read = this.sources.store.reversePage({ query: `requestId:${JSON.stringify(traceId)}` }, 500);
      const logs = correlatedLogs(read.events, 'requestId', traceId);
      return { ...buildTrace(traceId, [], logs), ...(read.hasMore ? { logsLimited: true as const } : {}) };
    }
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
  /**
   * The Requests tab: operations, and the newest requests of `operation` or of all of them, from the requests the
   * index has read and the retained traces. Asked again as logs arrive, it reads only the logs that are new.
   */
  requestList(operation?: string): RequestList {
    const { spans, ingestion, state, store } = this.sources;
    const basis = `${spans.revision}:${ingestion.sequence}:${state.generation}:${operation ?? ''}`;
    if (this.requestCache?.basis !== basis) {
      this.requests.catchUp(store, state.generation);
      const list = this.requests.list({ operation, spanTraces: this.spanTraces(), limit: REQUEST_LIST_LIMIT });
      this.requestCache = { basis, list };
    }
    return this.requestCache.list;
  }
  /** Every retained trace with spans, summarized again only when the spans change. */
  private spanTraces(): TraceSummary[] {
    const { spans } = this.sources;
    if (this.spanTraceCache?.revision !== spans.revision)
      this.spanTraceCache = { revision: spans.revision, traces: summarizeTraces(spans.entries(), [], Infinity) };
    return this.spanTraceCache.traces;
  }
  /** Which services called which, over every retained trace, or those with a log or a span that `scope` matches. */
  serviceMap(scope: TraceScope = {}): ServiceMap {
    const { spans, store } = this.sources;
    if (narrows(scope)) return serviceMap(tracesIn(scope, store, spans));
    if (this.mapCache?.revision !== spans.revision)
      this.mapCache = { revision: spans.revision, map: serviceMap(spans.entries()) };
    return this.mapCache.map;
  }
  /** One trace as frames, each as wide as the time it took. */
  flameGraph(traceId: string): FlameGraph {
    const id = traceId.toLowerCase();
    return flameGraph(id, this.sources.spans.trace(id));
  }
  /** What trace `b` did differently from trace `a`. */
  compareTraces(a: string, b: string): TraceComparison {
    const side = (traceId: string) => ({ traceId, spans: this.sources.spans.trace(traceId) });
    return compareTraces(side(a.toLowerCase()), side(b.toLowerCase()));
  }
  /** Retained traces of the same operation to compare one with. */
  compareCandidates(traceId: string): CompareCandidates {
    return compareCandidates(traceId.toLowerCase(), this.spanTraces());
  }
  /** Semantic convention findings in received spans and metrics, recomputed only when either changes. */
  telemetryFindings(): { findings: TelemetryFinding[]; version: number } {
    const { spans, metrics } = this.sources;
    const basis = `${spans.revision}:${metrics.revision}`;
    if (this.telemetryCache?.basis !== basis) {
      this.telemetryCache = {
        basis,
        version: (this.telemetryCache?.version ?? 0) + 1,
        findings: telemetryFindings(spans.entries(false), metrics.names()),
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
