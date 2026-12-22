import { stageIndex, TERM } from './stage';

/**
 * Split terms without altering quoted literals or whitespace inside ranges. The summary stage a search ends in,
 * such as `| count by route`, is one last token (`isStageToken`).
 */
export function queryTokens(input: string): string[] {
  const stage = stageIndex(input);
  if (stage < 0) return input.match(TERM) ?? [];
  return [...(input.slice(0, stage).match(TERM) ?? []), input.slice(stage).trim()];
}
