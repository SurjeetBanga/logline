// A first pattern for the Parse lines like this… form, from its sample line. The Logs panel runs this, so it
// needs nothing but the sample.

// The parts of a line a first pattern can name, tried in order at each point.
const PARTS: { pattern: RegExp; source: string; name: string }[] = [
  {
    pattern: /^\d{4}[-/]\d\d[-/]\d\d[T ]\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)?/,
    source: String.raw`\d{4}[-/]\d\d[-/]\d\d[T ]\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)?`,
    name: 'time',
  },
  { pattern: /^\d\d:\d\d:\d\d(?:[.,]\d+)?/, source: String.raw`\d\d:\d\d:\d\d(?:[.,]\d+)?`, name: 'time' },
  {
    pattern: /^(?:TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL|CRITICAL|VERBOSE|[DIWEF])(?=\s|\]|:|$)/,
    source: String.raw`[A-Za-z]+`,
    name: 'level',
  },
];

/**
 * A first pattern for a line: its leading time, level, and bracketed parts as groups, then the rest as the
 * message. A line with none of these gets one that takes it all as the message, to edit from there.
 */
export function suggestPattern(sample: string): string {
  const line = sample.split(/\r?\n/, 1)[0].trim();
  let rest = line;
  let source = '^';
  const used = new Set<string>();
  let tags = 0;
  for (let step = 0; step < 6 && rest; step++) {
    const bracket = /^\[([^\]]*)\]/.exec(rest);
    const inner = bracket?.[1].trim() ?? '';
    const part = PARTS.find(({ pattern, name }) => !used.has(name) && pattern.test(bracket ? inner : rest));
    if (bracket && part && part.pattern.exec(inner)?.[0] === inner) {
      used.add(part.name);
      source += String.raw`\[\s*(?<${part.name}>${part.source})\s*\]`;
      rest = rest.slice(bracket[0].length);
    } else if (!bracket && part) {
      const text = part.pattern.exec(rest)![0];
      used.add(part.name);
      source += `(?<${part.name}>${part.source})`;
      rest = rest.slice(text.length);
    } else if (bracket) {
      const name = tags++ ? `tag${tags}` : 'thread';
      source += String.raw`\[(?<${name}>[^\]]*)\]`;
      rest = rest.slice(bracket[0].length);
    } else break;
    const space = /^[\s:|-]*\s|^:/.exec(rest)?.[0] ?? '';
    if (!space) break;
    source += /^\s+$/.test(space) ? String.raw`\s+` : escape(space).replace(/ +/g, String.raw`\s+`);
    rest = rest.slice(space.length);
  }
  return `${source}(?<message>.*)$`;
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
