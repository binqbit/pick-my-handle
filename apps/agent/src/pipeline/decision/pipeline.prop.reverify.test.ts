import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { RawElement } from './analysis.js';
import {
  CAPTCHA_CHALLENGE_SRC,
  DRIVE_EXTRA,
  brandProfile,
  fakeSandbox,
  inputItem,
  makeAgent,
  rawIframe,
  visibleFacts,
  type LlmCall,
  type PlannerStep,
} from './pipeline.testkit.js';
import type { BlockerType } from './types.js';

/**
 * **Feature: agent-decision-rework, Property 15: A still-visible blocker after resume forces re-verification before any further hand-off**
 *
 * **Validates: Requirements 5.9**
 */

const blockerArb = fc.record({
  type: fc.constantFrom<BlockerType>('captcha', 'code', 'deviceVerification', 'payment'),
  ref: fc.nat({ max: 9999 }).map((n) => `pmh-blk-${n}`),
});

/** Raw element that classifies into exactly the given blocker type and ref. */
function rawFor(type: BlockerType, ref: string): RawElement {
  switch (type) {
    case 'captcha':
      return rawIframe(ref, CAPTCHA_CHALLENGE_SRC);
    case 'code':
      return {
        ref,
        source: 'input',
        tag: 'input',
        inputType: 'text',
        descriptor: 'one-time-code',
        facts: visibleFacts(),
      };
    case 'payment':
      return {
        ref,
        source: 'input',
        tag: 'input',
        inputType: 'text',
        descriptor: 'cc-number',
        facts: visibleFacts(),
      };
    case 'deviceVerification':
      return {
        ref,
        source: 'text',
        tag: 'div',
        text: 'check your phone to approve',
        facts: visibleFacts(),
      };
    default:
      throw new Error(`rawFor: no fixture for ${type}`);
  }
}

/**
 * Scrolls (no page change) so the ladder exhausts after 5 stalled turns, then
 * restarts every 6 turns. Claims on the k-th exhausted turn (call index
 * `base + 5 + 6k` within the current drive); earlier turns make no claim.
 */
function claimer(type: BlockerType, ref: string, k: number, base: () => number) {
  return (call: LlmCall): PlannerStep => {
    const local = call.index - base();
    if (local === 5 + 6 * k) return { actions: [], blockerClaim: { type, evidenceRef: ref } };
    return { actions: [{ kind: 'scroll', dy: 50 }] };
  };
}

function build(type: BlockerType, ref: string) {
  return fakeSandbox({
    interactables: [inputItem('pmh1', 'Email', { inputType: 'email', value: 'me@example.test' })],
    raw: [rawFor(type, ref)],
  });
}

const turnsFor = (k: number) => 6 + 6 * k; // exactly up to and including the claiming turn

describe('Property 15: re-verification after resume', () => {
  it('same agent: a second hand-off needs exactly one new verifier call; not_confirmed means no hand-off', async () => {
    await fc.assert(
      fc.asyncProperty(
        blockerArb,
        fc.nat({ max: 2 }),
        fc.nat({ max: 2 }),
        fc.boolean(),
        async (blocker, k1, k2, secondConfirms) => {
          const fake = build(blocker.type, blocker.ref);
          let base = 0;
          let inSecond = false;
          const planner: (c: LlmCall) => PlannerStep = (call) =>
            (inSecond
              ? claimer(blocker.type, blocker.ref, k2, () => base)
              : claimer(blocker.type, blocker.ref, k1, () => 0))(call);
          const { agent, llm } = makeAgent({
            planner,
            verifier: [
              { verdict: 'confirmed', type: blocker.type },
              { verdict: secondConfirms ? 'confirmed' : 'not_confirmed', type: blocker.type },
            ],
          });

          const first = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, turnsFor(k1));
          expect(first.status).toBe('handoff');
          expect(llm.verifierCount).toBe(1);
          expect(agent.getLastHandoff()).toEqual({
            blockerType: blocker.type,
            evidenceRef: blocker.ref,
          });

          base = llm.plannerCount;
          inSecond = true;
          let verifiersDuringSecond = 0;
          const second = await agent.drive(
            fake.sandbox,
            brandProfile(),
            { ...DRIVE_EXTRA, resuming: true },
            turnsFor(k2),
          );
          verifiersDuringSecond = llm.verifierCount - 1;

          // The claim turn is the last turn, so exactly one verification happened.
          expect(verifiersDuringSecond).toBe(1);
          if (secondConfirms) {
            expect(second.status).toBe('handoff');
          } else {
            expect(second.status).not.toBe('handoff');
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('new agent with extra.resumeFrom: hand-off only after a new verification in that drive', async () => {
    await fc.assert(
      fc.asyncProperty(
        blockerArb,
        fc.nat({ max: 2 }),
        fc.boolean(),
        async (blocker, k, confirms) => {
          const fake = build(blocker.type, blocker.ref);
          const { agent, llm } = makeAgent({
            planner: claimer(blocker.type, blocker.ref, k, () => 0),
            verifier: [{ verdict: confirms ? 'confirmed' : 'not_confirmed', type: blocker.type }],
          });
          expect(agent.getLastHandoff()).toBeUndefined();

          const outcome = await agent.drive(
            fake.sandbox,
            brandProfile(),
            {
              ...DRIVE_EXTRA,
              resuming: true,
              resumeFrom: { blockerType: blocker.type, evidenceRef: blocker.ref },
            },
            turnsFor(k),
          );

          expect(llm.verifierCount).toBe(1);
          expect(outcome.status).toBe(confirms ? 'handoff' : 'completed');
        },
      ),
      { numRuns: 100 },
    );
  });

  it('blocker gone after resume: no verification and no hand-off', async () => {
    await fc.assert(
      fc.asyncProperty(
        blockerArb,
        fc.nat({ max: 2 }),
        fc.nat({ max: 2 }),
        async (blocker, k1, k2) => {
          const fake = build(blocker.type, blocker.ref);
          let base = 0;
          let inSecond = false;
          const planner: (c: LlmCall) => PlannerStep = (call) =>
            (inSecond
              ? claimer(blocker.type, blocker.ref, k2, () => base)
              : claimer(blocker.type, blocker.ref, k1, () => 0))(call);
          const { agent, llm } = makeAgent({
            planner,
            verifier: [{ verdict: 'confirmed', type: blocker.type }],
          });

          const first = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, turnsFor(k1));
          expect(first.status).toBe('handoff');
          expect(llm.verifierCount).toBe(1);

          fake.state.raw = []; // the user solved it
          base = llm.plannerCount;
          inSecond = true;
          const second = await agent.drive(
            fake.sandbox,
            brandProfile(),
            { ...DRIVE_EXTRA, resuming: true },
            turnsFor(k2) + 6,
          );

          expect(second.status).not.toBe('handoff');
          expect(llm.verifierCount).toBe(1);
        },
      ),
      { numRuns: 100 },
    );
  });
});
