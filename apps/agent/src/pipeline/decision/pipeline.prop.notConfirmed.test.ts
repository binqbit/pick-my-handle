/**
 * Property 6, rewritten for agent-compliance-alignment (task 3.5).
 *
 * The old version waited for ladder exhaustion and a Planner claim before the
 * Verification Pass. Now a visible candidate is verified in the turn it
 * appears, before the Planner. What still holds: a not_confirmed verdict
 * (or a failed / garbage verifier call, fail-closed) never hands off, the
 * rejection is fed back to exactly the next planner input, and the rejected
 * candidate is not re-verified on the same page state, even when the Planner
 * keeps claiming it.
 *
 * **Validates: Requirements 2.6, 3.7**
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import {
  CAPTCHA_CHALLENGE_SRC,
  DRIVE_EXTRA,
  brandProfile,
  fakeSandbox,
  inputItem,
  makeAgent,
  rawIframe,
  type LlmCall,
  type PlannerStep,
  type VerifierStep,
} from './pipeline.testkit.js';
import type { BlockerType, VerifierResult } from './types.js';

const blockerTypeArb = fc.constantFrom<BlockerType>(
  'captcha',
  'challenge',
  'code',
  'phone',
  'deviceVerification',
  'payment',
);

/** A not_confirmed verdict, a failed call (throw / non-2xx), or garbage. */
type Scenario =
  | { kind: 'verdict'; type: BlockerType; reason: string; whatIsVisible: string }
  | { kind: 'throw'; message: string }
  | { kind: 'http'; status: number; body: string }
  | { kind: 'garbage'; content: string };

const notConfirmedArb: fc.Arbitrary<Scenario> = fc.oneof(
  fc.record({
    kind: fc.constant('verdict' as const),
    type: blockerTypeArb,
    reason: fc.fullUnicodeString({ maxLength: 120 }),
    whatIsVisible: fc.string({ maxLength: 40 }),
  }),
  fc.record({ kind: fc.constant('throw' as const), message: fc.string({ maxLength: 80 }) }),
  fc.record({
    kind: fc.constant('http' as const),
    status: fc.oneof(fc.integer({ min: 100, max: 199 }), fc.integer({ min: 300, max: 599 })),
    body: fc.string({ maxLength: 80 }),
  }),
  fc.record({
    kind: fc.constant('garbage' as const),
    content: fc.string({ maxLength: 80 }).filter((s) => !s.includes('confirmed')),
  }),
);

function verifierStep(s: Scenario): VerifierStep {
  switch (s.kind) {
    case 'verdict':
      return {
        verdict: 'not_confirmed',
        type: s.type,
        reason: s.reason,
        whatIsVisible: s.whatIsVisible,
      };
    case 'throw':
      return new Error(s.message);
    case 'http':
      return { status: s.status, body: s.body };
    case 'garbage':
      return s.content;
  }
}

/** Scrolls (no change) every turn; optionally keeps claiming the candidate. */
function stallPlanner(claimType: BlockerType | null): (call: LlmCall) => PlannerStep {
  return (call) => {
    const cand = call.input?.blockerCandidates[0];
    if (claimType && cand) {
      return {
        actions: [{ kind: 'scroll', dy: 50 }],
        blockerClaim: { type: claimType, evidenceRef: cand.evidenceRef },
      };
    }
    return { actions: [{ kind: 'scroll', dy: 50 }] };
  };
}

describe('**Feature: agent-decision-rework, Property 6: Not-confirmed verdicts never pause and always feed back**', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeAll(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterAll(() => {
    warn.mockRestore();
  });

  it('verified in the turn it appears, no hand-off, fed back to exactly the next planner input, not re-verified on the same page state (Validates: Requirements 2.6, 3.7)', async () => {
    await fc.assert(
      // The Planner either does not claim or keeps claiming the candidate as
      // what it is (captcha). Rejections are keyed type:evidenceRef:pageSignature
      // (design.md), so a claim of a different type is a different claim.
      fc.asyncProperty(
        fc.constantFrom<BlockerType | null>(null, 'captcha'),
        notConfirmedArb,
        async (claimType, scenario) => {
          const fake = fakeSandbox({
            interactables: [
              inputItem('pmh1', 'Email', { inputType: 'email', value: 'me@example.test' }),
            ],
            raw: [rawIframe('pmh-blk-0', CAPTCHA_CHALLENGE_SRC)],
          });
          const { agent, llm, records } = makeAgent({
            planner: stallPlanner(claimType),
            verifier: () => verifierStep(scenario),
          });

          const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, 8);

          // Verified once, before the first planner call, and never produced a hand-off.
          expect(llm.verifierCount).toBe(1);
          expect(llm.calls[0]!.kind).toBe('verifier');
          expect(outcome.status).not.toBe('handoff');
          expect(records.some((r) => r.event === 'handoffRequested')).toBe(false);
          expect(agent.getLastHandoff()).toBeUndefined();

          const verdictRec = records.find((r) => r.event === 'verificationCompleted');
          const verdict = verdictRec!.args[1] as VerifierResult;
          expect(verdict.verdict).toBe('not_confirmed');
          if (scenario.kind === 'verdict') expect(verdict.reason).toBe(scenario.reason);

          // Planner call 0 (same turn) carries the rejection; later calls do not.
          expect(llm.plannerCount).toBe(8);
          const calls = llm.plannerCalls;
          expect(calls[0]!.input!.previousBlockerRejected).toEqual({
            type: 'captcha',
            reason: verdict.reason,
          });
          for (let i = 1; i < calls.length; i++)
            expect(calls[i]!.input!.previousBlockerRejected).toBeUndefined();
        },
      ),
      { numRuns: 100 },
    );
  });
});
