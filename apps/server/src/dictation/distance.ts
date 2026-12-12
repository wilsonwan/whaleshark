export function patternOf(points: string[]) {
  const masks = new Map<string, { low: number; high: number; count: number }>();
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    const mask = masks.get(point) ?? { low: 0, high: 0, count: 0 };
    mask.count++;
    if (i < 32) mask.low |= 1 << i;
    else mask.high |= 1 << (i - 32);
    masks.set(point, mask);
  }
  return { length: points.length, masks };
}

function advance(
  positive: number,
  negative: number,
  equal: number,
  carry: number,
  up: number,
  down: number,
) {
  const vertical = equal | negative;
  const sum = ((equal & positive) >>> 0) + (positive >>> 0) + carry;
  const horizontal = (sum ^ positive) | equal;
  const increase = negative | ~(horizontal | positive);
  const decrease = positive & horizontal;
  const shifted = (increase << 1) | up;
  return {
    positive: (decrease << 1) | down | ~(vertical | shifted),
    negative: shifted & vertical,
    carry: sum > 0xffffffff ? 1 : 0,
    increase,
    decrease,
  };
}

/** Myers' bit-vector Levenshtein distance for a pattern of 1 to 64 code points,
 * returned as limit + 1 once the remaining text cannot bring it within limit. */
export function editDistance(
  pattern: ReturnType<typeof patternOf>,
  right: string[],
  limit: number,
): number {
  const { length, masks } = pattern;
  const last = 1 << ((length - 1) % 32);
  let low = { positive: -1, negative: 0 };
  let high = low;
  let distance = length;
  for (let i = 0; i < right.length; i++) {
    const mask = masks.get(right[i]);
    const next = advance(low.positive, low.negative, mask?.low ?? 0, 0, 1, 0);
    low = next;
    let end = next;
    if (length > 32) {
      end = advance(
        high.positive,
        high.negative,
        mask?.high ?? 0,
        next.carry,
        next.increase >>> 31,
        next.decrease >>> 31,
      );
      high = end;
    }
    if (end.increase & last) distance++;
    if (end.decrease & last) distance--;
    if (distance - (right.length - i - 1) > limit) return limit + 1;
  }
  return distance;
}
