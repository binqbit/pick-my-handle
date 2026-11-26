import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { buildHandoff, BLOCKER_HUMAN_NAMES } from './handoff.js';
import type { AllowedBlockerType, VerifierResult } from './types.js';

const typeArb = fc.constantFrom<AllowedBlockerType>(
  'captcha',
  'code',
  'deviceVerification',
  'payment',
);

const nonEmpty = fc.string({ minLength: 1 }).filter((s) => s.trim().length > 0);

const confirmedArb: fc.Arbitrary<VerifierResult> = fc.record({
  verdict: fc.constant<'confirmed'>('confirmed'),
  type: typeArb,
  whatIsVisible: nonEmpty,
  reason: nonEmpty,
});

describe('handoff message', () => {
  /**
   * **Feature: agent-decision-rework, Property 13: Hand-off message always names the verified type, evidence, and reason**
   *
   * **Validates: Requirements 5.5, 5.6**
   */
  it('Property 13: Hand-off message always names the verified type, evidence, and reason', () => {
    fc.assert(
      fc.property(confirmedArb, fc.option(fc.string(), { nil: null }), (verified, shot) => {
        const msg = buildHandoff(verified, shot);
        expect(msg.chatText).toContain(BLOCKER_HUMAN_NAMES[verified.type as AllowedBlockerType]);
        expect(msg.chatText).toContain(verified.whatIsVisible);
        expect(msg.chatText).toContain(verified.reason);
        expect(msg.screenshotBase64).toBe(shot);
        expect(msg.blockerType).toBe(verified.type);
      }),
      { numRuns: 100 },
    );
  });
});
