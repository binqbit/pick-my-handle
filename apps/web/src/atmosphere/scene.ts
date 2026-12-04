/**
 * DOM-light helpers for the Atmosphere component: engine loading after first
 * paint, parallax limits, bat timing, and pipeline activity. Pure where
 * possible so they can be unit tested.
 */
import type { PipelineNodeView } from '@pmh/core';

/** Max pointer parallax per axis, in px. */
export const POINTER_PARALLAX_PX = 6;
/** Max scroll parallax, in px. */
export const SCROLL_PARALLAX_PX = 12;
/** Hard cap on any parallax displacement (Requirement 14.9). */
export const PARALLAX_CAP_PX = 12;
/** Scroll distance (px) at which scroll parallax reaches its maximum. */
export const SCROLL_PARALLAX_RANGE = 800;

/** `requestIdleCallback` timeout so the engine still loads on a busy main thread. */
export const IDLE_TIMEOUT_MS = 1500;
/** Delay used where `requestIdleCallback` is unavailable (Safari). */
export const IDLE_FALLBACK_MS = 120;

/** Bat crossings are rare: one every 40 to 90 seconds. */
export const BAT_MIN_DELAY_MS = 40_000;
export const BAT_MAX_DELAY_MS = 90_000;
/** One crossing takes this long (keep in sync with `atmo-bat-fly` in atmosphere.css). */
export const BAT_FLIGHT_MS = 9_000;

const ACTIVE_NODE_STATUSES: ReadonlySet<PipelineNodeView['status']> = new Set([
  'opening',
  'working',
  'waitingForAgent',
  'needsHuman',
]);

/** True while any pipeline node is opening, working, or paused waiting on someone. */
export function isPipelineActive(nodes: readonly Pick<PipelineNodeView, 'status'>[]): boolean {
  return nodes.some((n) => ACTIVE_NODE_STATUSES.has(n.status));
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const finite = (v: number) => (Number.isFinite(v) ? v : 0);

export interface ParallaxInput {
  /** Pointer x in [-1, 1] (left to right). */
  px: number;
  /** Pointer y in [-1, 1] (top to bottom). */
  py: number;
  /** Window scroll offset in px. */
  scrollY: number;
}

/**
 * Silhouette offset in px for the nearest layer (farther layers scale it
 * down). Pointer moves the scene opposite the cursor by up to 6px; scrolling
 * sinks it by up to 12px; the combined offset never exceeds 12px on any axis.
 */
export function parallaxOffset({ px, py, scrollY }: ParallaxInput): { x: number; y: number } {
  const x = -clamp(finite(px), -1, 1) * POINTER_PARALLAX_PX;
  const scroll = clamp(finite(scrollY) / SCROLL_PARALLAX_RANGE, 0, 1) * SCROLL_PARALLAX_PX;
  const y = -clamp(finite(py), -1, 1) * POINTER_PARALLAX_PX * 0.5 + scroll;
  // `+ 0` turns -0 into 0.
  return {
    x: clamp(x, -POINTER_PARALLAX_PX, POINTER_PARALLAX_PX) + 0,
    y: clamp(y, -PARALLAX_CAP_PX, PARALLAX_CAP_PX) + 0,
  };
}

/**
 * Delay until the next bat, in ms. A random 40 to 90 s base is stretched or
 * shortened by the mood's `flashChance` (bats per minute, 1 = neutral) and
 * clamped back into 40 to 90 s. Returns null when bats are off for the mood.
 */
export function nextBatDelayMs(
  flashChance: number,
  rand: () => number = Math.random,
): number | null {
  if (!Number.isFinite(flashChance) || flashChance <= 0) return null;
  const base = BAT_MIN_DELAY_MS + clamp(rand(), 0, 1) * (BAT_MAX_DELAY_MS - BAT_MIN_DELAY_MS);
  return Math.round(clamp(base / flashChance, BAT_MIN_DELAY_MS, BAT_MAX_DELAY_MS));
}

type IdleWindow = Pick<
  Window,
  'requestAnimationFrame' | 'cancelAnimationFrame' | 'setTimeout' | 'clearTimeout'
> &
  Partial<Pick<Window, 'requestIdleCallback' | 'cancelIdleCallback'>>;

/**
 * Runs `cb` once the browser has painted and is idle: a rAF (runs just before
 * the first paint), then a macrotask (after the paint), then
 * `requestIdleCallback` with a timeout, or a short timer where it is missing.
 * Returns a cancel function.
 */
export function afterFirstPaint(cb: () => void, win: IdleWindow = window): () => void {
  let cancelled = false;
  let raf = 0;
  let timer: number | undefined;
  let idle: number | undefined;

  const run = () => {
    if (!cancelled) cb();
  };
  const whenIdle = () => {
    if (cancelled) return;
    if (typeof win.requestIdleCallback === 'function') {
      idle = win.requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
    } else {
      timer = win.setTimeout(run, IDLE_FALLBACK_MS);
    }
  };
  raf = win.requestAnimationFrame(() => {
    timer = win.setTimeout(whenIdle, 0);
  });

  return () => {
    cancelled = true;
    win.cancelAnimationFrame(raf);
    if (timer !== undefined) win.clearTimeout(timer);
    if (idle !== undefined) win.cancelIdleCallback?.(idle);
  };
}
