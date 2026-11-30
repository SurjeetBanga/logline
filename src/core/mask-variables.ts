/** A message with its variable parts replaced: hex ids by `id`, numbers by `number`, and paths by `path`. */
export function maskVariables(message: string, id: string, number: string, path: string): string {
  let text = message.trim();
  // Each replace rescans the whole string, so skip the ones whose pattern
  // cannot possibly fire. Most log lines carry no path and no hex id at all.
  if (HAS_HEX.test(text)) text = text.replace(/[0-9a-f]{8,}(?:-[0-9a-f]{4,})*/gi, id);
  // Numbers with units (`48ms`, `1.5s`, `200KB`) vary as much as bare ones.
  if (HAS_DIGIT.test(text)) text = text.replace(/\d+(?:[.,:]\d+)*(?:[a-zµ]{1,3}\b|%)?/gi, number);
  if (text.includes('/') || text.includes('\\')) text = text.replace(/([A-Za-z]:)?[\\/]?[^\s:]+[\\/][^\s:]+/g, path);
  return text.replace(/\s+/g, ' ');
}
const HAS_HEX = /[0-9a-f]{8}/i;
const HAS_DIGIT = /\d/;
