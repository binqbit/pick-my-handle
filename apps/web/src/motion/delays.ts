/**
 * Pure delay helpers for motion choreography (Requirements 3.6, 14.2).
 * No DOM access, so they can be unit- and property-tested directly.
 */

/** Coerce to a finite, non-negative number. NaN, ±Infinity and negatives become 0. */
function nonNegative(n: number): number {
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Delay for the i-th item of a staggered list: `min(i * stepMs, maxMs)`.
 * Negative or NaN inputs are clamped to 0, so the result is always in `[0, maxMs]`.
 */
export function staggerDelay(i: number, stepMs: number, maxMs: number): number {
  const max = nonNegative(maxMs);
  const idx = Number.isFinite(i) ? Math.max(0, Math.floor(i)) : 0;
  return Math.min(idx * nonNegative(stepMs), max);
}

/**
 * Entrance delays for streamed results (design: "Staggered arrival delay").
 * Items are walked in arrival order. A new bucket starts when an arrival is more
 * than `windowMs` after the current bucket's first arrival; each bucket restarts
 * at delay 0 so a late result is never held back by earlier ones.
 * Ties keep the map's insertion order. Ids with a non-finite timestamp get 0.
 */
export function arrivalDelay<K>(
  arrivalTimes: ReadonlyMap<K, number>,
  windowMs: number,
  stepMs: number,
  maxMs: number,
): Map<K, number> {
  const delays = new Map<K, number>();
  const window = nonNegative(windowMs);
  const timed: Array<[K, number]> = [];

  for (const [id, t] of arrivalTimes) {
    if (Number.isFinite(t)) timed.push([id, t]);
    else delays.set(id, 0);
  }
  timed.sort((a, b) => a[1] - b[1]);

  let bucketStart: number | null = null;
  let indexInBucket = 0;
  for (const [id, t] of timed) {
    if (bucketStart === null || t - bucketStart > window) {
      bucketStart = t;
      indexInBucket = 0;
    }
    delays.set(id, staggerDelay(indexInBucket, stepMs, maxMs));
    indexInBucket += 1;
  }

  return delays;
}
