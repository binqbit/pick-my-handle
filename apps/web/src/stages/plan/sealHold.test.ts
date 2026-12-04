import { describe, expect, it } from 'vitest';
import { SEAL_HOLD_MS, SEAL_IDLE, sealStep, type SealEvent, type SealState } from './sealHold';

function run(events: SealEvent[], from: SealState = SEAL_IDLE) {
  let state = from;
  let confirms = 0;
  for (const e of events) {
    const step = sealStep(state, e);
    state = step.state;
    if (step.confirm) confirms += 1;
  }
  return { state, confirms };
}

describe('sealHold reducer', () => {
  it('uses a 600 ms hold', () => {
    expect(SEAL_HOLD_MS).toBe(600);
  });

  it('fills progress monotonically while holding', () => {
    let s = sealStep(SEAL_IDLE, { type: 'pointerdown', now: 1000 }).state;
    expect(s).toEqual({ phase: 'holding', start: 1000, progress: 0 });
    s = sealStep(s, { type: 'tick', now: 1300 }).state;
    expect(s.progress).toBeCloseTo(0.5);
    // A clock that goes backwards never lowers progress.
    s = sealStep(s, { type: 'tick', now: 1100 }).state;
    expect(s.progress).toBeCloseTo(0.5);
  });

  it('early release never confirms and resets to idle', () => {
    for (const end of ['pointerup', 'pointercancel', 'pointerleave'] as const) {
      const ev: SealEvent = end === 'pointerup' ? { type: end, now: 1599 } : { type: end };
      const { state, confirms } = run([
        { type: 'pointerdown', now: 1000 },
        { type: 'tick', now: 1400 },
        ev,
        { type: 'tick', now: 5000 },
      ]);
      expect(confirms).toBe(0);
      expect(state).toEqual(SEAL_IDLE);
    }
  });

  it('a hold of at least 600 ms confirms exactly once', () => {
    const { state, confirms } = run([
      { type: 'pointerdown', now: 0 },
      { type: 'tick', now: 300 },
      { type: 'tick', now: 600 },
      { type: 'tick', now: 700 },
      { type: 'pointerup', now: 800 },
      { type: 'pointerdown', now: 900 },
      { type: 'tick', now: 2000 },
      { type: 'keyboardActivate' },
    ]);
    expect(confirms).toBe(1);
    expect(state.phase).toBe('confirmed');
    expect(state.progress).toBe(1);
  });

  it('a release after the full hold confirms even if the last frame was missed', () => {
    const { confirms } = run([
      { type: 'pointerdown', now: 0 },
      { type: 'tick', now: 500 },
      { type: 'pointerup', now: 650 },
    ]);
    expect(confirms).toBe(1);
  });

  it('keyboardActivate confirms immediately, from idle or mid-hold', () => {
    expect(run([{ type: 'keyboardActivate' }]).confirms).toBe(1);
    expect(
      run([
        { type: 'pointerdown', now: 0 },
        { type: 'tick', now: 100 },
        { type: 'keyboardActivate' },
      ]).confirms,
    ).toBe(1);
  });

  it('ignores pointerdown while confirmed; reset allows a new gesture', () => {
    const sealed = run([{ type: 'keyboardActivate' }]).state;
    expect(sealStep(sealed, { type: 'pointerdown', now: 0 }).state).toBe(sealed);
    const again = run(
      [{ type: 'reset' }, { type: 'pointerdown', now: 0 }, { type: 'tick', now: 600 }],
      sealed,
    );
    expect(again.confirms).toBe(1);
  });
});
