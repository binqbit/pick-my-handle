import type { AvailabilityState } from '@pmh/core';

/** Frame shape. Each state has its own, so state never relies on colour alone. */
export type SpiritFrame = 'lantern' | 'frost' | 'web' | 'crystal';
export type SpiritBorder = 'solid' | 'dashed';
export type SpiritEntrance = 'pop' | 'fade-up' | 'draw' | 'ripple';
/** Idle loops are subtle (bob, drift, pulse) and stop under reduced motion. */
export type SpiritIdle = 'bob' | 'drift' | 'pulse' | 'none';

export interface SpiritStateConfig {
  /** Visible text label. The state is always conveyed by this text. */
  label: string;
  /** Decorative glyph, rendered `aria-hidden`. */
  emoji: string;
  frame: SpiritFrame;
  border: SpiritBorder;
  entrance: SpiritEntrance;
  idle: SpiritIdle;
  /** One-shot ember burst on arrival. Only `available` celebrates. */
  sparks: boolean;
  /** Cobweb SVG drawn across the corner. */
  cobweb: boolean;
  /** Large background glyph (the "?" on `unverified`). */
  watermark: string | null;
  /** The reason text is shown even when it is long (no line clamp). */
  reasonAlwaysVisible: boolean;
}

/**
 * Per-state identity for `SpiritCard` and `StatePill`. A card renders only its
 * own entry, so no class, glyph, or text of another state can leak in. In
 * particular `unverified` never gets the available glyph, glow, or sparks.
 */
export const SPIRIT_STATES: Readonly<Record<AvailabilityState, Readonly<SpiritStateConfig>>> = {
  available: {
    label: 'Available',
    emoji: '🎃',
    frame: 'lantern',
    border: 'solid',
    entrance: 'pop',
    idle: 'bob',
    sparks: true,
    cobweb: false,
    watermark: null,
    reasonAlwaysVisible: false,
  },
  taken: {
    label: 'Taken',
    emoji: '👻',
    frame: 'frost',
    border: 'solid',
    entrance: 'fade-up',
    idle: 'drift',
    sparks: false,
    cobweb: false,
    watermark: null,
    reasonAlwaysVisible: false,
  },
  invalid: {
    label: 'Invalid',
    emoji: '🕸️',
    frame: 'web',
    border: 'solid',
    entrance: 'draw',
    idle: 'none',
    sparks: false,
    cobweb: true,
    watermark: null,
    reasonAlwaysVisible: true,
  },
  unverified: {
    label: 'Unverified',
    emoji: '🔮',
    frame: 'crystal',
    border: 'dashed',
    entrance: 'ripple',
    idle: 'pulse',
    sparks: false,
    cobweb: false,
    watermark: '?',
    reasonAlwaysVisible: false,
  },
};

/** Number of ember sparks in the `available` burst. */
export const EMBER_SPARK_COUNT = 6;
/** Spark burst length. One-shot, at most 600 ms. Mirrored in SpiritCard.css. */
export const EMBER_SPARK_MS = 560;

/** Entrance delay in ms, clamped to a non-negative whole number. */
export function entranceDelay(delayMs: number | undefined): number {
  if (delayMs === undefined || !Number.isFinite(delayMs) || delayMs < 0) return 0;
  return Math.round(delayMs);
}
