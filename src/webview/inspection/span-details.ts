import type { SpanDetail } from '../../core/otel/traces';
import { create } from '../dom';
import { renderEventFields } from './details';

export function formatDuration(ms: number): string {
  if (ms < 1) return `${ms.toFixed(2)} ms`;
  if (ms < 1000) return `${Math.round(ms * 10) / 10} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

/** What the host said of an open span: nothing yet, the span, that it is gone, or why it could not be read. */
export type SpanAnswer = SpanDetail | 'loading' | 'missing' | { error: string };

/** What a view already knows of a span, shown before the host answers. */
export interface SpanFacts {
  service: string;
  kind?: string;
  durationMs: number;
  selfMs: number;
  offsetMs: number;
  statusMessage?: string;
}

/** A button on a span's details: what it does, its label, and its tooltip. */
export type SpanAction = readonly [action: string, label: string, title: string];

const ACTIONS: readonly SpanAction[] = [
  ['logs', 'Show this span’s logs', 'Show every retained event with this span id'],
  ['copyId', 'Copy span ID', 'Copy this span’s id to the clipboard'],
  ['copy', 'Copy span', 'Copy this span as JSON, redacted like exports'],
];

/** A span's details, as the waterfall and the flame graph show them; `more` adds a view's own buttons before the rest. */
export function spanDetails(span: SpanFacts, detail: SpanAnswer, more: readonly SpanAction[] = []): HTMLElement[] {
  const known = typeof detail === 'object' && 'spanId' in detail ? detail : undefined;
  const statusMessage = span.statusMessage ?? known?.statusMessage;
  const content: HTMLElement[] = [
    create(
      'p',
      'trace-detail-facts',
      [
        span.service,
        span.kind ?? known?.kind,
        `${formatDuration(span.durationMs)}, ${formatDuration(span.selfMs)} of it its own`,
        `starts at +${formatDuration(span.offsetMs)}`,
        known?.scope,
      ]
        .filter(Boolean)
        .join(' · '),
    ),
  ];
  if (statusMessage) content.push(create('p', 'trace-detail-error', `Error: ${statusMessage}`));
  const buttons = create('div', 'trace-detail-actions');
  for (const [action, label, title] of [...more, ...ACTIONS]) {
    const button = create('button', '', label);
    button.dataset.spanAction = action;
    button.title = title;
    buttons.append(button);
  }
  content.push(buttons);
  if (!known) {
    const note =
      detail === 'loading'
        ? 'Loading…'
        : detail === 'missing'
          ? 'This span is no longer retained.'
          : `Could not load this span: ${(detail as { error: string }).error}`;
    return [...content, create('p', 'trace-detail-note', note)];
  }
  const attributes: [string, unknown][] = [
    ['span id', known.spanId],
    ...(known.parentSpanId ? ([['parent span id', known.parentSpanId]] as [string, unknown][]) : []),
    ...Object.entries(known.attributes),
  ];
  content.push(create('h4', '', 'Attributes'), renderEventFields(attributes, { label: 'Span attributes' })!);
  if (known.events.length) content.push(create('h4', '', `Events · ${known.events.length}`));
  for (const event of known.events) {
    content.push(create('p', 'trace-detail-event', `+${formatDuration(Math.max(0, event.offsetMs))} · ${event.name}`));
    const fields = Object.entries(event.attributes);
    if (fields.length) content.push(renderEventFields(fields, { label: `Attributes of ${event.name}` })!);
  }
  return content;
}
