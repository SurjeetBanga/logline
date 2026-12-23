import { queryTokens } from './query-tokens';
import { stageError } from './stage';

/** The regular expression a term is, such as `message:/time.*out/i`, as its text between slashes and its flags. */
export function regexTerm(token: string): { pattern: string; flags: string } | undefined {
  const value = token.startsWith('-') ? token.slice(1) : token;
  const match = /^(?:@?[A-Za-z_][A-Za-z0-9_.]*:)?\/(.*)\/([dgimsuvy]*)$/.exec(value);
  return match ? { pattern: match[1], flags: match[2] } : undefined;
}

/** Validate the user-visible parts of regex query syntax, and the summary stage, without loading the
 * host-only RE2/WASM runtime into the browser bundle. */
export function queryError(input = ''): string | undefined {
  for (const token of queryTokens(input)) {
    if (token === 'OR' || token.toLowerCase() === 'or') continue;
    const regex = regexTerm(token);
    if (!regex) continue;
    const { pattern, flags } = regex;
    const unsupported = [...new Set(flags.split('').filter((flag) => !'gimsuy'.includes(flag)))];
    if (unsupported.length)
      return `Unsupported regular expression flag${unsupported.length === 1 ? '' : 's'}: ${unsupported.join(', ')}`;
    if (/\(\?[=!<]|\\(?:[1-9]|k<)/.test(pattern))
      return 'Unsupported regular expression syntax. RE2 does not allow lookaround or backreferences.';
    try {
      new RegExp(pattern, flags.includes('u') ? flags : `${flags}u`);
    } catch {
      return 'Unsupported or invalid regular expression syntax.';
    }
  }
  return stageError(input);
}
