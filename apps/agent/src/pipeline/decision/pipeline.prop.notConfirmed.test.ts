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

const blockerTypeArb = fc.constantFrom<BlockerType>('captcha', 'code', 'deviceVerification', 'payment');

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
      return { verdict: 'not_confirmed', type: s.type, reason: s.reason, whatIsVisible: s.whatIsVisible };
    case 'throw':
      return new Error(s.message);
    case 'http':
      return { status: s.status, body: s.body };
    case 'garbage':
      return s.content;
  }
}

/** Scrolls (no change) until the ladder is exhausted, claims once on call 5, then scrolls. */
function claimOnceAfterStall(type: BlockerType): (call: LlmCall) => PlannerStep {
  return (call) => {
    const cand = call.input?.blockerCandidates[0];
    if (call.index === 5 && cand) return { actions: [], blockerClaim: { type, evidenceRef: cand.evidenceRef } };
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

  it('does not hand off and feeds the verdict back to exactly the next planner input (Validates: Requirements 4.6, 4.7)', async () => {
    await fc.assert(
      fc.asyncProperty(blockerTypeArb, notConfirmedArb, async (claimType, scenario) => {
        const fake = fakeSandbox({
          interactables: [inputItem('pmh1', 'Email', { inputType: 'email', value: 'me@example.test' })],
          raw: [rawIframe('pmh-blk-0', CAPTCHA_CHALLENGE_SRC)],
        });
        const { agent, llm, records } = makeAgent({
          planner: claimOnceAfterStall(claimType),
          verifier: () => verifierStep(scenario),
        });

        const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, 8);

        // The claim was made and verified exactly once, and never produced a hand-off.
        expect(llm.verifierCount).toBe(1);
        expect(outcome.status).not.toBe('handoff');
        expect(records.some((r) => r.event === 'handoffRequested')).toBe(false);
        expect(agent.getLastHandoff()).toBeUndefined();

        const verdictRec = records.find((r) => r.event === 'verificationCompleted');
        const verdict = verdictRec!.args[1] as VerifierResult;
        expect(verdict.verdict).toBe('not_confirmed');
        if (scenario.kind === 'verdict') expect(verdict.reason).toBe(scenario.reason);

        // Planner call 5 claimed; call 6 carries the rejection; call 7 does not.
        expect(llm.plannerCount).toBe(8);
        const calls = llm.plannerCalls;
        for (const i of [0, 1, 2, 3, 4, 5]) expect(calls[i]!.input!.previousBlockerRejected).toBeUndefined();
        expect(calls[6]!.input!.previousBlockerRejected).toEqual({ type: claimType, reason: verdict.reason });
        expect(calls[7]!.input!.previousBlockerRejected).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  });
});
