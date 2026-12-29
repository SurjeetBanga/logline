import * as fc from 'fast-check';

/**
 * Settings for the property tests. The seed is fixed, so CI runs the same cases every time; FUZZ_SEED picks
 * another, and FUZZ_RUNS multiplies the number of cases (FUZZ_RUNS=100 npm test) to search further.
 */
export function fuzz(runs: number): fc.Parameters<unknown> {
  const factor = Number(process.env.FUZZ_RUNS ?? 1);
  return {
    seed: Number(process.env.FUZZ_SEED ?? 20261129),
    numRuns: Math.max(1, Math.round(runs * (Number.isFinite(factor) && factor > 0 ? factor : 1))),
  };
}

/** Cut `text` into pieces at the given fractions of its length, in order. */
export function splitAt(text: string, cuts: readonly number[]): string[] {
  const points = [...new Set(cuts.map((cut) => Math.floor(cut * (text.length + 1))))].sort((a, b) => a - b);
  const parts: string[] = [];
  let from = 0;
  for (const point of points) {
    parts.push(text.slice(from, point));
    from = point;
  }
  parts.push(text.slice(from));
  return parts;
}

/** Fractions in [0, 1) that `splitAt` turns into split points. */
export const cuts = fc.array(fc.double({ min: 0, max: 1, noNaN: true, maxExcluded: true }), { maxLength: 8 });

/**
 * A term a person might type into a search: quotes, backslashes, brackets, and the operator characters of
 * query languages, with the words OR, AND, and NOT. It starts with a letter, so it is never read as a number.
 */
export const nastyTerm = fc
  .array(
    fc.oneof(
      { weight: 5, arbitrary: fc.constantFrom('a', 'Z', 'k', '1', '_', '.', ' ', '-') },
      {
        weight: 8,
        arbitrary: fc.constantFrom(
          ...'"\\\'`(){}[]|&*?:/$%!=<>^~;#+@,'.split(''),
          '\n',
          '\t',
          'é',
          '😀',
          '\\"',
          '\\\\',
        ),
      },
      { weight: 1, arbitrary: fc.constantFrom('OR', 'AND', 'NOT', ' OR ', ' AND ', '\\u0022', '*', '.*') },
    ),
    { minLength: 1, maxLength: 10 },
  )
  .map((parts) => `k${parts.join('')}`);

/** The ways a term is typed into a search: free text, then fields of each kind, negated, and in an OR. */
export const termShapes: readonly ((quoted: string) => string)[] = [
  (quoted) => quoted,
  (quoted) => `-${quoted}`,
  (quoted) => `message:${quoted}`,
  (quoted) => `user:${quoted}`,
  (quoted) => `-user:${quoted}`,
  (quoted) => `service:${quoted}`,
  (quoted) => `level:${quoted}`,
  (quoted) => `status:${quoted}`,
  (quoted) => `user:${quoted} OR host:other`,
  (quoted) => `a ${quoted} b`,
];

/** The reference a term's query is compared with: one word, or two when the term has a space. */
export const benign = (term: string): string => (/\s/.test(term) ? 'k x' : 'kx');

/** A query with every double-quoted string (a backslash escapes the next character) replaced by `""`. */
export function withoutStrings(query: string): string {
  return query.replace(/"(?:\\.|[^"\\])*"/gs, '""');
}

/** A value with every string replaced, so only the shape of objects and arrays is left. */
export function shapeOf(value: unknown): unknown {
  if (typeof value === 'string') return '§';
  if (Array.isArray(value)) return value.map(shapeOf);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, shapeOf(child)]));
  return value;
}

/** Text typed into the search box, as typed: terms, fields, quotes left open, regular expressions, and OR. */
export const rawSearch = fc
  .array(
    fc.oneof(
      nastyTerm,
      fc.constantFrom(
        ' ',
        ' OR ',
        '-',
        '"',
        ':',
        '\\',
        '/',
        '/a.*/',
        'level:',
        'user:',
        '@user:',
        'exists:',
        'last:5m',
        'status:5xx',
      ),
    ),
    { maxLength: 8 },
  )
  .map((parts) => parts.join(''));
