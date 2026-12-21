// How much backtracking a native expression of a pattern can do from one position, so a parsing rule runs it only
// where that is bounded, and otherwise takes its groups from RE2, which never backtracks.
//
// A native engine backtracks into a repeat, such as `\d+` or `.*?`, when what follows it fails. Giving a character
// back is no use when that character cannot start what follows: `\S+ ` gives back non-spaces, and a space must come
// next. Such a repeat costs at most the characters it read, once for each attempt. Any other repeat can stop at any
// of the n characters left, so each one multiplies the work by n, and each choice of an alternation or an optional
// part multiplies it by its number of ways. A repeat of anything longer than one character, such as `(a+)+`, can
// split the text in exponentially many ways, and a pattern this reader does not know is not reasoned about at all.
import { readRegex, type RegexNode } from './query/regex-plan';

/** How a native run of a pattern grows with the text: at most `ways` × n^(1 + `free`) steps from one position. */
export interface RegexCost {
  /** The choices of its alternations and optional parts, multiplied. */
  ways: number;
  /** The repeats that can give back a character what follows them can start with. */
  free: number;
}

/** The characters a part can start with: the ASCII ones exactly, and whether it may be any other. */
interface Chars {
  ascii: bigint;
  other: boolean;
}

const NONE: Chars = { ascii: 0n, other: false };
const ANY: Chars = { ascii: (1n << 128n) - 1n, other: true };
const MAX_WAYS = 1 << 20;
// The most copies of a fixed repeat of a longer part, such as `(?:ab){2}`, that are reasoned about.
const MAX_COPIES = 16;

const union = (a: Chars, b: Chars): Chars => ({ ascii: a.ascii | b.ascii, other: a.other || b.other });
const overlap = (a: Chars, b: Chars): boolean => (a.ascii & b.ascii) !== 0n || (a.other && b.other);

/** The characters of a set, written in native syntax by the reader; any, for one it could not write. */
function setChars(native: string | undefined): Chars {
  if (native === undefined) return ANY;
  const pattern = new RegExp(`^${native}$`, 'u');
  let ascii = 0n;
  for (let code = 0; code < 128; code++) if (pattern.test(String.fromCharCode(code))) ascii |= 1n << BigInt(code);
  // A negated set, or one that names a character past ASCII, may hold characters past ASCII.
  const other =
    native.startsWith('[^') ||
    [...native.matchAll(/\\u\{([0-9a-f]+)\}/gi)].some((code) => parseInt(code[1], 16) > 0x7f);
  return { ascii, other };
}

function charChars(char: string): Chars {
  const code = char.codePointAt(0)!;
  return code < 128 ? { ascii: 1n << BigInt(code), other: false } : { ascii: 0n, other: true };
}

/** A single character or set, unwrapped from groups such as `(\d)`; undefined for anything longer. */
function single(node: RegexNode): Chars | undefined {
  if (node.kind === 'char') return charChars(node.char);
  if (node.kind === 'set') return setChars(node.native);
  if (node.kind === 'group' && node.alternatives.length === 1 && node.alternatives[0].length === 1)
    return single(node.alternatives[0][0]);
  return undefined;
}

function nullable(node: RegexNode): boolean {
  if (node.kind === 'assert') return true;
  if (node.kind === 'group') return node.alternatives.some((nodes) => nodes.every(nullable));
  if (node.kind === 'repeat') return node.min === 0 || nullable(node.node);
  return false;
}

function first(node: RegexNode): Chars {
  if (node.kind === 'char') return charChars(node.char);
  if (node.kind === 'set') return setChars(node.native);
  if (node.kind === 'assert') return NONE;
  if (node.kind === 'group')
    return node.alternatives.reduce((chars, nodes) => union(chars, starts(nodes, 0, NONE)), NONE);
  return first(node.node);
}

/** What the nodes from `from` on can start with, and `after`, what follows them, when they can all be empty. */
function starts(nodes: readonly RegexNode[], from: number, after: Chars): Chars {
  let chars = NONE;
  for (let index = from; index < nodes.length; index++) {
    chars = union(chars, first(nodes[index]));
    if (!nullable(nodes[index])) return chars;
  }
  return union(chars, after);
}

class Unbounded extends Error {}

function walk(nodes: readonly RegexNode[], after: Chars, cost: RegexCost): void {
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    const follows = starts(nodes, index + 1, after);
    if (node.kind === 'group') {
      cost.ways = Math.min(cost.ways * node.alternatives.length, MAX_WAYS);
      for (const alternative of node.alternatives) walk(alternative, follows, cost);
    } else if (node.kind === 'repeat' && node.max <= 1) {
      cost.ways = Math.min(cost.ways * 2, MAX_WAYS);
      walk([node.node], follows, cost);
    } else if (node.kind === 'repeat') {
      const chars = single(node.node);
      // A part repeated a fixed number of times, such as `\d{4}` or `(?:ab){2}`, makes no choice of its own.
      if (node.min === node.max) {
        if (chars) continue;
        if (node.max > MAX_COPIES) throw new Unbounded();
        const again = union(first(node.node), follows);
        for (let copy = 0; copy < node.max; copy++) walk([node.node], copy < node.max - 1 ? again : follows, cost);
        continue;
      }
      if (!chars) throw new Unbounded();
      if (overlap(chars, follows)) cost.free++;
    }
  }
}

/**
 * How a native run of the pattern grows with the text, or undefined when it may grow exponentially or the pattern
 * has anything this reader does not know.
 */
export function regexCost(source: string, flags: string): RegexCost | undefined {
  try {
    const alternatives = readRegex(source, flags);
    const cost: RegexCost = { ways: alternatives.length, free: 0 };
    // Nothing follows the pattern's end: a match ends there.
    for (const nodes of alternatives) walk(nodes, NONE, cost);
    return cost;
  } catch {
    return undefined;
  }
}

/** The most steps a native run may take from one position before a rule takes its groups from RE2 instead. */
export const NATIVE_STEPS = 1 << 22;

/** Whether a native run from one position, over `length` characters, stays within `NATIVE_STEPS`. */
export function nativeAffordable(cost: RegexCost | undefined, length: number): boolean {
  return cost !== undefined && cost.ways * Math.max(length, 1) ** (1 + cost.free) <= NATIVE_STEPS;
}
