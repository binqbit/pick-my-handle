import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CAPTCHA_CHALLENGE_SRC,
  DRIVE_EXTRA,
  brandProfile,
  fakeSandbox,
  hiddenFacts,
  inputItem,
  makeAgent,
  rawIframe,
  type LlmCall,
  type PlannerStep,
  type VerifierStep,
} from './pipeline.testkit.js';
import type { BlockerType } from './types.js';

/**
 * **Feature: agent-decision-rework, Property 1: No hand-off without confirmed verification**
 *
 * **Validates: Requirements 4.1, 4.6, 5.1**
 */

const TYPES: BlockerType[] = ['captcha', 'code', 'deviceVerification', 'payment'];

interface PlannerSpec {
  change: boolean;
  claim: { type: BlockerType; ref: 'valid' | 'invalid' } | null;
  done: boolean;
}

const plannerSpecArb: fc.Arbitrary<PlannerSpec> = fc.record({
  change: fc.boolean(),
  claim: fc.option(
    fc.record({
      type: fc.constantFrom(...TYPES),
      ref: fc.constantFrom<'valid' | 'invalid'>('valid', 'invalid'),
    }),
    { nil: null },
  ),
  done: fc.boolean(),
});

const verifierArb: fc.Arbitrary<VerifierStep> = fc.oneof(
  fc.record({ verdict: fc.constant<'confirmed'>('confirmed'), type: fc.constantFrom(...TYPES) }),
  fc.record({
    verdict: fc.constant<'not_confirmed'>('not_confirmed'),
    type: fc.constantFrom(...TYPES),
  }),
  fc.constantFrom<VerifierStep>(
    new Error('boom'),
    'not json at all',
    '{"verdict":"maybe","type":"captcha","whatIsVisible":"x","reason":"y"}',
    '{"verdict":"confirmed"}',
    { status: 500, body: 'server error' },
    { status: 200, body: '{{{' },
  ),
);

function isConfirmed(step: VerifierStep): boolean {
  return (
    typeof step === 'object' &&
    !(step instanceof Error) &&
    'verdict' in step &&
    (step as { verdict?: string }).verdict === 'confirmed'
  );
}

describe('Property 1: No hand-off without confirmed verification', () => {
  it('hands off only after a confirmed verdict on a visible candidate', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(plannerSpecArb, { minLength: 1, maxLength: 12 }),
        fc.array(verifierArb, { minLength: 1, maxLength: 4 }),
        fc.boolean(),
        async (specs, verifierSteps, visible) => {
          const fake = fakeSandbox({
            interactables: [inputItem('pmh1', 'Email', { inputType: 'email' })],
            raw: [
              visible
                ? rawIframe('pmh-blk-0', CAPTCHA_CHALLENGE_SRC)
                : rawIframe('pmh-blk-0', CAPTCHA_CHALLENGE_SRC, hiddenFacts()),
            ],
          });
          const planner = (call: LlmCall): PlannerStep => {
            const s = specs[Math.min(call.index, specs.length - 1)]!;
            return {
              actions: s.change
                ? [{ kind: 'fill', ref: 'pmh1', value: `v${call.index}` }]
                : [{ kind: 'scroll', dy: 10 }],
              ...(s.claim
                ? {
                    blockerClaim: {
                      type: s.claim.type,
                      evidenceRef: s.claim.ref === 'valid' ? 'pmh-blk-0' : 'nope',
                    },
                  }
                : {}),
              ...(s.done ? { done: true } : {}),
            };
          };
          const { agent, llm, records } = makeAgent({ planner, verifier: verifierSteps });
          const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, 14);

          const handedOff = records.some((r) => r.event === 'handoffRequested');
          if (outcome.status === 'handoff') {
            expect(llm.verifierCount).toBeGreaterThanOrEqual(1);
            const lastIdx = llm.verifierCount - 1;
            expect(isConfirmed(verifierSteps[Math.min(lastIdx, verifierSteps.length - 1)]!)).toBe(
              true,
            );
            expect(visible).toBe(true); // fail-closed guard: hidden candidates never hand off
            expect(handedOff).toBe(true);
          } else {
            expect(handedOff).toBe(false);
          }
          // Hidden fixture: not a candidate, so no verification at all.
          if (!visible) expect(llm.verifierCount).toBe(0);
        },
      ),
      { numRuns: 150 },
    );
    // Coverage of both paths is asserted deterministically in 'fixtures (examples)'.
  });
});

describe('Property 1: fixtures (examples)', () => {
  it('visible candidate + confirmed hands off; hidden candidate never does', async () => {
    for (const visible of [true, false]) {
      const fake = fakeSandbox({
        interactables: [inputItem('pmh1', 'Email', { inputType: 'email' })],
        raw: [rawIframe('pmh-blk-0', CAPTCHA_CHALLENGE_SRC, visible ? undefined : hiddenFacts())],
      });
      const { agent } = makeAgent({
        planner: (call) =>
          call.index >= 5
            ? { actions: [], blockerClaim: { type: 'captcha', evidenceRef: 'pmh-blk-0' } }
            : { actions: [{ kind: 'scroll', dy: 5 }] },
        verifier: [{ verdict: 'confirmed', type: 'captcha' }],
      });
      const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, 12);
      expect(outcome.status === 'handoff').toBe(visible);
    }
  });
});
