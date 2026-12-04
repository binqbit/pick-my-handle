/**
 * **Feature: agent-decision-rework, Property 7: Ladder never repeats an identical failed action at the same page state**
 *
 * **Validates: Requirements 3.3**
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  LADDER_ORDER,
  advance,
  recordAttempt,
  wouldRepeatFailedAction,
  type LadderState,
} from './ladder.js';
import type { FormActionCmd } from './types.js';

const text = fc.string({ minLength: 1, maxLength: 12 });

const actionArb: fc.Arbitrary<FormActionCmd> = fc.record(
  {
    kind: fc.constantFrom('fill', 'select', 'click', 'scroll') as fc.Arbitrary<
      FormActionCmd['kind']
    >,
    ref: text,
    value: text,
    dy: fc.integer({ min: -2000, max: 2000 }),
  },
  { requiredKeys: ['kind'] },
);

const stateArb: fc.Arbitrary<LadderState> = fc
  .record({
    stepIndex: fc.integer({ min: 0, max: LADDER_ORDER.length }),
    signatureAtStepStart: text,
    attemptedActions: fc.array(actionArb, { maxLength: 5 }),
  })
  .map((s) => s);

const NUM_RUNS = 150;

describe('Property 7: ladder never repeats an identical failed action at the same page state', () => {
  it('a failed action is flagged as a repeat; differing candidates are not (unless separately recorded)', () => {
    fc.assert(
      fc.property(stateArb, actionArb, text, (state, action, suffix) => {
        const next = recordAttempt(state, action, false);
        expect(wouldRepeatFailedAction(next, action)).toBe(true);
        expect(wouldRepeatFailedAction(next, { ...action })).toBe(true);

        // identical kind/ref/value, different dy => still the same action
        expect(wouldRepeatFailedAction(next, { ...action, dy: (action.dy ?? 0) + 1 })).toBe(true);

        const diffKind: FormActionCmd = {
          ...action,
          kind: action.kind === 'click' ? 'fill' : 'click',
        };
        const diffRef: FormActionCmd = { ...action, ref: (action.ref ?? '') + suffix };
        const diffValue: FormActionCmd = { ...action, value: (action.value ?? '') + suffix };
        for (const cand of [diffKind, diffRef, diffValue]) {
          const alreadyFailed = state.attemptedActions.some(
            (a) =>
              a.kind === cand.kind &&
              (a.ref ?? '') === (cand.ref ?? '') &&
              (a.value ?? '') === (cand.value ?? ''),
          );
          expect(wouldRepeatFailedAction(next, cand)).toBe(alreadyFailed);
        }

        // recording the same failure twice does not duplicate it
        const again = recordAttempt(next, action, false);
        expect(again.attemptedActions.length).toBe(next.attemptedActions.length);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('advance to a changed signature clears attempts so the same action is allowed again', () => {
    fc.assert(
      fc.property(stateArb, actionArb, text, (state, action, sig) => {
        const failed = recordAttempt(state, action, false);
        const newSig = failed.signatureAtStepStart + sig; // always different
        const moved = advance(failed, newSig);
        expect(moved.attemptedActions).toEqual([]);
        expect(moved.signatureAtStepStart).toBe(newSig);
        expect(wouldRepeatFailedAction(moved, action)).toBe(false);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('advance at the same signature keeps the failed action blocked', () => {
    fc.assert(
      fc.property(stateArb, actionArb, (state, action) => {
        const failed = recordAttempt(state, action, false);
        const moved = advance(failed, failed.signatureAtStepStart);
        expect(wouldRepeatFailedAction(moved, action)).toBe(true);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('progressed attempts are never recorded as failed', () => {
    fc.assert(
      fc.property(stateArb, actionArb, (state, action) => {
        const next = recordAttempt(state, action, true);
        expect(next).toEqual(state);
        expect(next.attemptedActions).toEqual(state.attemptedActions);
        const wasBlocked = wouldRepeatFailedAction(state, action);
        expect(wouldRepeatFailedAction(next, action)).toBe(wasBlocked);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
