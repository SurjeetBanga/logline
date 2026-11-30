/** A silence in the logs: no event between `from` and `to`. */
export interface LogGap {
  from: number;
  to: number;
  durationMs: number;
}

/** The shortest silence counted as a gap, however close together the other logs are. */
const MIN_GAP_MS = 5000;
/** How many times the usual spacing between logs a silence must last to be a gap. */
const SPACINGS = 10;
/** How many gaps an analysis lists. */
const MAX_GAPS = 5;

/**
 * The longest silences between consecutive logs: each longer than ten times the median spacing between them and
 * than five seconds, longest first, at most five. `times` are the logs' times in ascending order; only those from
 * `from` to `to` count, so a far-off timestamp the charts leave out makes no gap.
 */
export function findGaps(times: ArrayLike<number>, from = -Infinity, to = Infinity): LogGap[] {
  let start = 0;
  let end = times.length;
  while (start < end && times[start] < from) start++;
  while (end > start && times[end - 1] > to) end--;
  const count = end - start - 1;
  if (count < 1) return [];
  const spacings = new Float64Array(count);
  let longest = 0;
  for (let index = 0; index < count; index++) {
    spacings[index] = times[start + index + 1] - times[start + index];
    if (spacings[index] > longest) longest = spacings[index];
  }
  // Most analyses have no silence long enough, and need no median.
  if (longest <= MIN_GAP_MS) return [];
  const threshold = Math.max(SPACINGS * median(spacings), MIN_GAP_MS);
  const gaps: LogGap[] = [];
  for (let index = start; index < end - 1; index++) {
    const durationMs = times[index + 1] - times[index];
    if (durationMs > threshold) gaps.push({ from: times[index], to: times[index + 1], durationMs });
  }
  return gaps.sort((a, b) => b.durationMs - a.durationMs || a.from - b.from).slice(0, MAX_GAPS);
}

/** The middle value, found in place without sorting: the values are reordered. */
export function median(values: Float64Array): number {
  const middle = values.length >> 1;
  let low = 0;
  let high = values.length - 1;
  while (low < high) {
    const pivot = values[(low + high) >> 1];
    let left = low;
    let right = high;
    while (left <= right) {
      while (values[left] < pivot) left++;
      while (values[right] > pivot) right--;
      if (left <= right) {
        const swap = values[left];
        values[left++] = values[right];
        values[right--] = swap;
      }
    }
    if (middle <= right) high = right;
    else if (middle >= left) low = left;
    else break;
  }
  return values[middle];
}
