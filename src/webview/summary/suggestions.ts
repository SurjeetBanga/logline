import type { CompletionTarget } from '../../core/query/query-completion';
import { AGGREGATE_FUNCTIONS, type AggregateFunction } from '../../core/query/stage';
import type { Suggestion } from '../suggestion-list';

const WHAT: Record<AggregateFunction, string> = {
  count: 'How many logs',
  sum: 'Total of a field',
  avg: 'Average of a field',
  min: 'Smallest value',
  max: 'Largest value',
  p50: 'Half are at or below',
  p95: '95% are at or below',
  p99: '99% are at or below',
};

/**
 * What the search box suggests: as they come, or, while a summary is typed after a `|`, by the part being typed, with
 * what each function does. Only the last field after `by` finishes a summary; the parts before it can be followed by
 * more, so picking one leaves it in the box, ready for the next.
 */
export function stageSuggestions(target: CompletionTarget, values: string[]): Suggestion[] {
  const { stage, prefix } = target;
  return values.map((value) => {
    const part = value.slice(prefix.length);
    if (!stage || part.endsWith(':')) return { value };
    const name = part.replace('(', '') as AggregateFunction;
    if (stage === 'function' && AGGREGATE_FUNCTIONS.includes(name))
      return name === 'count'
        ? { value: `${value} `, label: name, detail: WHAT[name], unfinished: true }
        : { value, label: `${name}( )`, detail: WHAT[name], unfinished: true };
    if (stage === 'by') return { value, label: 'by', detail: 'Group by a field', unfinished: true };
    if (stage === 'field') return { value: `${value} `, label: part.slice(0, -1), unfinished: true };
    return { value, label: part };
  });
}
