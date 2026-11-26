import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { applyFailClosedGuard } from './verifier.js';
import type { BlockerType, VerifierResult, VisibilityFacts } from './types.js';

const typeArb: fc.Arbitrary<BlockerType> = fc.constantFrom<BlockerType>(
  'captcha',
  'code',
  'deviceVerification',
  'payment',
);

const resultArb = (verdict: 'confirmed' | 'not_confirmed'): fc.Arbitrary<VerifierResult> =>
  fc.record({
    verdict: fc.constant(verdict),
    type: typeArb,
    whatIsVisible: fc.string(),
    reason: fc.string(),
  });

const goodFacts: VisibilityFacts = {
  rendered: true,
  visible: true,
  inViewport: true,
  nonZeroSize: true,
  ariaHiddenAncestor: false,
  isInvisibleRecaptchaBadge: false,
};

const anyFactsArb: fc.Arbitrary<VisibilityFacts> = fc.record({
  rendered: fc.boolean(),
  visible: fc.boolean(),
  inViewport: fc.boolean(),
  nonZeroSize: fc.boolean(),
  ariaHiddenAncestor: fc.boolean(),
  isInvisibleRecaptchaBadge: fc.boolean(),
});

const badFactsArb: fc.Arbitrary<VisibilityFacts> = anyFactsArb.filter(
  (f) =>
    !f.rendered ||
    !f.visible ||
    !f.inViewport ||
    !f.nonZeroSize ||
    f.ariaHiddenAncestor ||
    f.isInvisibleRecaptchaBadge,
);

describe('**Feature: agent-decision-rework, Property 2: Fail-closed visibility guard overrides the verifier\'s own verdict**', () => {
  // **Validates: Requirements 4.5**
  it('confirmed + any disqualifying fact => not_confirmed, type/whatIsVisible preserved', () => {
    fc.assert(
      fc.property(resultArb('confirmed'), badFactsArb, (r, f) => {
        const out = applyFailClosedGuard(r, f);
        expect(out.verdict).toBe('not_confirmed');
        expect(out.type).toBe(r.type);
        expect(out.whatIsVisible).toBe(r.whatIsVisible);
      }),
      { numRuns: 200 },
    );
  });

  // **Validates: Requirements 4.5**
  it('confirmed + all-good facts stays confirmed', () => {
    fc.assert(
      fc.property(resultArb('confirmed'), (r) => {
        const out = applyFailClosedGuard(r, goodFacts);
        expect(out.verdict).toBe('confirmed');
        expect(out.type).toBe(r.type);
        expect(out.whatIsVisible).toBe(r.whatIsVisible);
      }),
      { numRuns: 100 },
    );
  });

  // **Validates: Requirements 4.5**
  it('not_confirmed is never turned into confirmed', () => {
    fc.assert(
      fc.property(resultArb('not_confirmed'), anyFactsArb, (r, f) => {
        const out = applyFailClosedGuard(r, f);
        expect(out.verdict).toBe('not_confirmed');
        expect(out.type).toBe(r.type);
        expect(out.whatIsVisible).toBe(r.whatIsVisible);
      }),
      { numRuns: 200 },
    );
  });
});
