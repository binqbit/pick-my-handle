/**
 * Pure helpers behind `VerdictBar`: per-state counts, proportion-bar segments,
 * the worded headline, and the celebration gate. Kept free of React so they can
 * be tested directly.
 *
 * The state presentation map lives here (not in SpiritCard) so the verdict
 * legend does not depend on card internals.
 */
import type { AvailabilityResult, AvailabilityState } from '@pmh/core';

export type VerdictFilter = 'all' | AvailabilityState;
export type VerdictCounts = Record<AvailabilityState, number>;
/** Non-colour cue for each state's bar segment and legend swatch. */
export type VerdictPattern = 'solid' | 'hatched' | 'dotted' | 'dashed';

/** Display order for segments, chips, and headline parts. */
export const VERDICT_STATES: readonly AvailabilityState[] = [
  'available',
  'taken',
  'invalid',
  'unverified',
];

export interface VerdictStateMeta {
  /** Chip label. */
  label: string;
  /** Headline word ("7 free"). */
  word: string;
  emoji: string;
  pattern: VerdictPattern;
}

export const VERDICT_STATE_META: Readonly<Record<AvailabilityState, VerdictStateMeta>> = {
  available: { label: 'Available', word: 'free', emoji: '🎃', pattern: 'solid' },
  taken: { label: 'Taken', word: 'taken', emoji: '👻', pattern: 'hatched' },
  invalid: { label: 'Invalid', word: 'haunted by rules', emoji: '🕸️', pattern: 'dotted' },
  unverified: { label: 'Unverified', word: 'silent', emoji: '🔮', pattern: 'dashed' },
};

/** Longest the headline ember burst may stay on screen (Requirement 8.6). */
export const VERDICT_BURST_MS = 3000;

export function verdictCounts(results: readonly AvailabilityResult[]): VerdictCounts {
  const counts: VerdictCounts = { available: 0, taken: 0, invalid: 0, unverified: 0 };
  for (const r of results) counts[r.state] += 1;
  return counts;
}

export function countTotal(counts: VerdictCounts): number {
  return VERDICT_STATES.reduce((sum, s) => sum + counts[s], 0);
}

export interface VerdictSegment {
  state: AvailabilityState;
  count: number;
  /** count / total, in [0, 1]. 0 when there are no results. */
  fraction: number;
  /** Sum of the fractions of the segments before this one. */
  offset: number;
  pattern: VerdictPattern;
}

/** One segment per state, in `VERDICT_STATES` order (zero-width ones included). */
export function verdictSegments(counts: VerdictCounts): VerdictSegment[] {
  const total = countTotal(counts);
  let offset = 0;
  return VERDICT_STATES.map((state) => {
    const count = counts[state];
    const fraction = total > 0 ? count / total : 0;
    const seg = { state, count, fraction, offset, pattern: VERDICT_STATE_META[state].pattern };
    offset += fraction;
    return seg;
  });
}

export interface HeadlinePart {
  state: AvailabilityState;
  count: number;
  word: string;
}

export interface VerdictHeadline {
  total: number;
  /** Noun after the total: "spirit" or "spirits". */
  noun: string;
  /** True when every result is unverified (e.g. agent offline, checks blocked). */
  allUnverified: boolean;
  /** Non-zero state counts in display order. Empty when `allUnverified` or no results. */
  parts: HeadlinePart[];
}

export function verdictHeadline(counts: VerdictCounts): VerdictHeadline {
  const total = countTotal(counts);
  const allUnverified = total > 0 && counts.unverified === total;
  const parts = allUnverified
    ? []
    : VERDICT_STATES.filter((s) => counts[s] > 0).map((state) => ({
        state,
        count: counts[state],
        word: VERDICT_STATE_META[state].word,
      }));
  return { total, noun: total === 1 ? 'spirit' : 'spirits', allUnverified, parts };
}

/** The headline as one plain sentence, e.g. "12 spirits answered. 7 free, 3 taken, 1 haunted by rules, 1 silent." */
export function verdictHeadlineText(counts: VerdictCounts): string {
  const h = verdictHeadline(counts);
  if (h.total === 0) return 'No spirits answered.';
  if (h.allUnverified) {
    return h.total === 1
      ? '1 spirit answered, but it could not be verified.'
      : `${h.total} spirits answered, but none could be verified.`;
  }
  return `${h.total} ${h.noun} answered. ${h.parts.map((p) => `${p.count} ${p.word}`).join(', ')}.`;
}

/**
 * Celebration gate (Requirements 8.6, 8.7): true only if some result is
 * `available` and was not produced by a test/mock source. All-unverified or
 * test-only availability never celebrates.
 */
export function shouldCelebrate(results: readonly AvailabilityResult[]): boolean {
  return results.some((r) => r.state === 'available' && r.source.kind !== 'test');
}
