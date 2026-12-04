/**
 * Pure hold-to-confirm state machine for the Plan `SealGate`.
 *
 * - A pointer press fills `progress` from 0 to 1 over `holdMs`; reaching 1
 *   emits `confirm` once and moves to `confirmed`.
 * - Releasing (or cancelling / leaving) before the hold completes resets to
 *   `idle` with `progress = 0` and never confirms.
 * - `keyboardActivate` (keyboard or assistive-tech activation) confirms
 *   immediately, without a hold.
 * - While `confirmed`, every event except `reset` is ignored, so `confirm` is
 *   emitted at most once per gesture.
 */

export const SEAL_HOLD_MS = 600;

export type SealPhase = 'idle' | 'holding' | 'confirmed';

export interface SealState {
  phase: SealPhase;
  /** Timestamp of the pointerdown that started the current hold (`null` unless holding). */
  start: number | null;
  /** Hold progress in `[0, 1]`; non-decreasing while holding. */
  progress: number;
}

export type SealEvent =
  | { type: 'pointerdown'; now: number }
  | { type: 'tick'; now: number }
  | { type: 'pointerup'; now: number }
  | { type: 'pointercancel' }
  | { type: 'pointerleave' }
  | { type: 'keyboardActivate' }
  /** Return to `idle` (e.g. after un-confirm). */
  | { type: 'reset' };

export interface SealStep {
  state: SealState;
  /** True only on the step that confirmed. */
  confirm: boolean;
}

export const SEAL_IDLE: SealState = { phase: 'idle', start: null, progress: 0 };
export const SEAL_CONFIRMED: SealState = { phase: 'confirmed', start: null, progress: 1 };

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

/** Advances a hold to `now`, confirming when `holdMs` has elapsed. */
function advance(state: SealState, now: number, holdMs: number): SealStep {
  const start = state.start ?? now;
  const p = Math.max(state.progress, clamp01((now - start) / holdMs));
  if (p >= 1) return { state: SEAL_CONFIRMED, confirm: true };
  return { state: { phase: 'holding', start, progress: p }, confirm: false };
}

export function sealStep(
  state: SealState,
  event: SealEvent,
  holdMs: number = SEAL_HOLD_MS,
): SealStep {
  const none = (s: SealState): SealStep => ({ state: s, confirm: false });

  if (event.type === 'reset') return none(SEAL_IDLE);
  if (state.phase === 'confirmed') return none(state);

  switch (event.type) {
    case 'keyboardActivate':
      return { state: SEAL_CONFIRMED, confirm: true };
    case 'pointerdown':
      // A second pointerdown during a hold keeps the original start time.
      if (state.phase === 'holding') return none(state);
      return none({ phase: 'holding', start: event.now, progress: 0 });
    case 'tick':
      if (state.phase !== 'holding') return none(state);
      return advance(state, event.now, holdMs);
    case 'pointerup': {
      if (state.phase !== 'holding') return none(state);
      // A release after the full hold still counts (a frame may have been missed).
      const step = advance(state, event.now, holdMs);
      return step.confirm ? step : none(SEAL_IDLE);
    }
    case 'pointercancel':
    case 'pointerleave':
      return none(SEAL_IDLE);
  }
}
