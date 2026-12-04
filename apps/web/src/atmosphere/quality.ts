/**
 * Adaptive atmosphere quality (design: "Adaptive atmosphere quality").
 *
 * Tier 0 is the richest, tier 3 renders nothing. All functions are pure.
 */
import type { FxQuality } from '../motion/prefs.js';

export type QualityTier = 0 | 1 | 2 | 3;

/** Particle count per tier, indexed by tier. */
export const TIER_PARTICLES: readonly number[] = Object.freeze([70, 40, 15, 0]);

/** Frame budget in ms; a window averaging above this degrades one tier. */
export const BUDGET_MS = 20;

/** Number of frames required before a quality decision is made. */
export const WINDOW_FRAMES = 60;

const MAX_TIER: QualityTier = 3;

/** Clamps any number to an integer tier in [0, 3]; NaN becomes 0. */
export function clampTier(tier: number): QualityTier {
  if (!Number.isFinite(tier)) return tier === Infinity ? MAX_TIER : 0;
  return Math.min(MAX_TIER, Math.max(0, Math.round(tier))) as QualityTier;
}

/**
 * Returns the next tier given the latest frame times. Degrades by at most one
 * step per window and never recovers. With fewer than 60 samples the tier is
 * unchanged. The caller clears `frameTimes` after a tier change.
 */
export function adaptQuality(frameTimes: readonly number[], tier: number): QualityTier {
  const current = clampTier(tier);
  if (frameTimes.length < WINDOW_FRAMES) return current;

  let total = 0;
  for (const f of frameTimes) total += f;
  const avg = total / frameTimes.length;

  if (avg > BUDGET_MS && current < MAX_TIER) return (current + 1) as QualityTier;
  return current;
}

export interface DeviceHints {
  hardwareConcurrency?: number;
  reducedData?: boolean;
  saveData?: boolean;
}

/** Starting tier: 1 on low-core or data-saving devices, else 0. */
export function initialTier({
  hardwareConcurrency,
  reducedData,
  saveData,
}: DeviceHints): QualityTier {
  const lowCores = typeof hardwareConcurrency === 'number' && hardwareConcurrency <= 4;
  return lowCores || reducedData === true || saveData === true ? 1 : 0;
}

const FX_TIER: Readonly<Record<FxQuality, QualityTier>> = {
  high: 0,
  medium: 1,
  low: 2,
  off: 3,
};

/** Maps the user's FX choice to the minimum tier it allows. */
export function tierForFx(fx: FxQuality): QualityTier {
  return FX_TIER[fx];
}

/** The tier to render with: the more conservative of adaptive and user choice. */
export function effectiveTier(adaptive: number, fx: FxQuality): QualityTier {
  return Math.max(clampTier(adaptive), tierForFx(fx)) as QualityTier;
}
