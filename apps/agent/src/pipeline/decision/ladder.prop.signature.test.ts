import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  LADDER_ORDER,
  advance,
  initLadder,
  isExhausted,
  restart,
  type LadderState,
} from './ladder.js';
import type { FormActionCmd } from './types.js';

const EXHAUSTED = LADDER_ORDER.length;

const actionArb: fc.Arbitrary<FormActionCmd> = fc.record({
  kind: fc.constantFrom('fill', 'select', 'click', 'scroll'),
  ref: fc.string({ minLength: 1, maxLength: 6 }),
  value: fc.string({ maxLength: 6 }),
}) as fc.Arbitrary<FormActionCmd>;

const stateArb: fc.Arbitrary<LadderState> = fc.record({
  stepIndex: fc.integer({ min: 0, max: EXHAUSTED }),
  attemptedActions: fc.array(actionArb, { maxLength: 4 }),
  signatureAtStepStart: fc.string({ maxLength: 8 }),
});

const ALLOWED_KEYS = ['attemptedActions', 'signatureAtStepStart', 'stepIndex'];

/**
 * **Feature: agent-decision-rework, Property 8: Repeated page signature advances the ladder, never hands off**
 * **Validates: Requirements 3.4, 3.6, 5.3**
 */
describe('Property 8: Repeated page signature advances the ladder, never hands off', () => {
  it('repeated signature advances stepIndex by exactly one (capped), with no hand-off notion', () => {
    fc.assert(
      fc.property(stateArb, fc.integer({ min: 1, max: 12 }), (start, turns) => {
        let state = start;
        for (let t = 0; t < turns; t++) {
          const before = state;
          const next = advance(state, state.signatureAtStepStart);
          expect(next.stepIndex).toBe(Math.min(before.stepIndex + 1, EXHAUSTED));
          expect(next.attemptedActions).toEqual(before.attemptedActions);
          expect(Object.keys(next).sort()).toEqual(ALLOWED_KEYS);
          state = next;
        }
        expect(state.stepIndex).toBe(Math.min(start.stepIndex + turns, EXHAUSTED));
      }),
      { numRuns: 200 },
    );
  });

  it('exhausted with no blocker claim: restart returns to step 0 with empty attempts', () => {
    fc.assert(
      fc.property(stateArb, fc.string({ maxLength: 8 }), (start, sig) => {
        let state: LadderState = { ...start, signatureAtStepStart: sig };
        for (let i = 0; i < EXHAUSTED + 1; i++) state = advance(state, sig);
        expect(isExhausted(state)).toBe(true);
        const restarted = restart(state, sig);
        expect(restarted).toEqual(initLadder(sig));
        expect(restarted.stepIndex).toBe(0);
        expect(restarted.attemptedActions).toEqual([]);
      }),
      { numRuns: 200 },
    );
  });

  it('advance and restart are pure: input state is not mutated', () => {
    fc.assert(
      fc.property(stateArb, fc.string({ maxLength: 8 }), (state, sig) => {
        const snapshot = structuredClone(state);
        const a = advance(state, sig);
        const r = restart(state, sig);
        expect(state).toEqual(snapshot);
        expect(a).not.toBe(state);
        expect(r).not.toBe(state);
        expect(advance(state, sig)).toEqual(a);
      }),
      { numRuns: 200 },
    );
  });
});
