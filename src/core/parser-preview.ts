// What the Parse lines like this… form shows: how a rule reads the sample and the recent lines of its
// source before it is saved.
import {
  compileParsers,
  groupIndices,
  LEVEL_GROUPS,
  levelProblem,
  MESSAGE_GROUPS,
  TIME_GROUPS,
  type ParserSetting,
} from './text-parsers';

/** Where a named group matched in the sample line. */
export interface GroupSpan {
  name: string;
  start: number;
  end: number;
}

/** One recent line as the rule reads it. */
export interface PreviewRow {
  text: string;
  matched: boolean;
  /** Every named group the rule filled, by its name in the pattern, the time as epoch milliseconds. */
  values: Record<string, string | number>;
}

export interface ParserPreview {
  /** What is wrong with the rule, when it cannot be used. */
  problem?: string;
  /** The sample's named groups, when the rule matches it. */
  groups: GroupSpan[];
  matched: number;
  total: number;
  /** The newest lines, at most `ROWS`, newest last. */
  rows: PreviewRow[];
  /** The group names, in the order of the pattern. */
  names: string[];
}

const ROWS = 8;
const GROUP_NAME = /\(\?<([A-Za-z_$][\w$]*)>/g;

/** How the rule reads the sample and the recent lines, at most 200 of them. */
export function previewParser(
  rule: ParserSetting,
  sample: string,
  lines: readonly string[],
  receivedAt = new Date(),
): ParserPreview {
  const names = [...new Set([...rule.pattern.matchAll(GROUP_NAME)].map((match) => match[1]))];
  const { parsers, problems } = compileParsers([rule]);
  const empty = { groups: [], matched: 0, total: lines.length, rows: [], names };
  if (problems.length) return { ...empty, problem: problems[0].problem };
  const [parser] = parsers;
  const wrongLevel = levelProblem(rule.levels);
  if (wrongLevel) {
    parser.dispose();
    return { ...empty, problem: wrongLevel };
  }
  try {
    let matched = 0;
    const read = lines.slice(-200).map((text) => {
      const match = parser.match(text, receivedAt);
      if (match) matched++;
      const values: Record<string, string | number> = { ...match?.fields };
      // Under the name the pattern gives the group, such as `timestamp` or `msg`.
      const set = (groups: ReadonlySet<string>, value: string | number | undefined) => {
        const name = names.find((each) => groups.has(each));
        if (name !== undefined && value !== undefined) values[name] = value;
      };
      set(TIME_GROUPS, match?.timeMs);
      set(LEVEL_GROUPS, match?.level);
      set(MESSAGE_GROUPS, match?.message);
      return { text, matched: !!match, values };
    });
    return {
      groups: sampleGroups(rule.pattern, sample, parser.match(sample, receivedAt) !== undefined),
      matched,
      total: read.length,
      rows: read.slice(-ROWS),
      names,
    };
  } finally {
    parser.dispose();
  }
}

/** Where each named group matched the sample. */
function sampleGroups(pattern: string, sample: string, matches: boolean): GroupSpan[] {
  if (!matches) return [];
  const indices = groupIndices(pattern, sample);
  if (!indices) return [];
  return Object.entries(indices)
    .filter((entry): entry is [string, [number, number]] => entry[1] !== undefined && entry[1][1] > entry[1][0])
    .map(([name, [start, end]]) => ({ name, start, end }))
    .sort((a, b) => a.start - b.start);
}
