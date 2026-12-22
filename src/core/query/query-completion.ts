import { AGGREGATE_FUNCTIONS, MAX_BY_FIELDS } from './stage';

/** Which part of a summary stage is being typed: its function, its field, or the fields after `by`. */
export type StagePart = 'function' | 'field' | 'by' | 'byField';

export interface CompletionTarget {
  /** What stays in front of the completed part. */
  prefix: string;
  negate: string;
  field: string | undefined;
  fieldText: string | undefined;
  value: string;
  /** Set after a `|` that a summary stage can follow. */
  stage?: StagePart;
  /** The start of the field name being typed in a stage, whose text is then `value`. */
  partial?: string;
}

const CALLS = AGGREGATE_FUNCTIONS.filter((name) => name !== 'count').join('|');
const SUMMARY = `(?:count(?:\\(\\s*\\))?|(?:${CALLS})\\([^()]*\\))`;
const STAGE_FIELD = new RegExp(`^\\s*(?:${CALLS})\\(\\s*([^\\s(),]*)$`, 'i');
const STAGE_BY = new RegExp(`^\\s*${SUMMARY}\\s+(?:b|by)?$`, 'i');
const STAGE_BY_FIELD = new RegExp(
  `^\\s*${SUMMARY}\\s+by\\s+(?:[^\\s,]+\\s*,\\s*){0,${MAX_BY_FIELDS - 1}}([^\\s,]*)$`,
  'i',
);

/** What is being typed in a stage after its function's name, or undefined when `text` does not read as one. */
function stageTarget(input: string, text: string): CompletionTarget | undefined {
  const target = (stage: StagePart, partial: string) => ({
    prefix: input.slice(0, input.length - partial.length),
    negate: '',
    field: undefined,
    fieldText: undefined,
    // Not the partial name alone, which would be taken for a word to search for.
    value: text.trimStart(),
    stage,
    partial,
  });
  const field = STAGE_FIELD.exec(text) ?? undefined;
  if (field) return target('field', field[1]);
  if (STAGE_BY.test(text)) return target('by', /\S*$/.exec(text)![0]);
  const by = STAGE_BY_FIELD.exec(text);
  return by ? target('byField', by[1]) : undefined;
}

/** The final query term and the prefix which native datalist replacements must retain. */
export function completionTarget(input: string): CompletionTarget {
  const tokens = [...input.matchAll(/(?:[^\s"]+|"(?:\\.|[^"\\])*"?)+/g)];
  const pipe = tokens.map((token) => token[0]).lastIndexOf('|');
  const stage = pipe < 0 ? undefined : stageTarget(input, input.slice(tokens[pipe].index + 1));
  if (stage) return stage;
  const last = /\s$/.test(input) ? undefined : tokens.at(-1);
  const text = last?.[0] ?? '';
  const match = text.match(/^(-?)(@?([A-Za-z_][A-Za-z0-9_.]*):)?(.*)$/)!;
  let value = match[4];
  try {
    if (value.startsWith('"')) value = JSON.parse(value);
  } catch {
    value = value.slice(1);
  }
  // Only the word straight after the `|` can be a function; it can still be a word or a field to search for.
  const first = pipe >= 0 && pipe === tokens.length - (last ? 2 : 1) && /^[a-z0-9]*$/i.test(text);
  return {
    prefix: input.slice(0, last?.index ?? input.length),
    negate: match[1],
    field: match[3],
    fieldText: match[2],
    value,
    ...(first ? { stage: 'function' as const } : {}),
  };
}

export function completeQuery(input: string, fields: string[], values: { value: string }[]): string[] {
  const target = completionTarget(input);
  const prefix = target.prefix + target.negate;
  const names = fields.filter((field) => /^[A-Za-z_][A-Za-z0-9_.]*$/.test(field));
  let options: string[];
  if (target.stage === 'by') options = [`${prefix}by `];
  else if (target.stage === 'field') options = names.map((field) => `${prefix}${field})`);
  else if (target.stage === 'byField') options = names.map((field) => prefix + field);
  else if (target.field) options = values.map(({ value }) => prefix + target.fieldText + JSON.stringify(value));
  else options = names.map((field) => `${prefix}${field}:`);
  // With nothing typed after the `|`, only what makes it a summary.
  if (target.stage === 'function' && !target.value) options = [];
  if (target.stage === 'function')
    options.unshift(
      ...AGGREGATE_FUNCTIONS.filter((name) => name.startsWith(target.value.toLowerCase())).map(
        (name) => `${prefix}${name}${name === 'count' ? '' : '('}`,
      ),
    );
  return options.filter((value) => value.length <= 256 && !(target.stage && value === input));
}
