/**
 * Property 10 (rewritten for agent-compliance-alignment, task 3.5).
 *
 * The old property required the Strategy_Ladder to be exhausted before a
 * blocker claim was verified. design.md replaces that: a visible human-step
 * candidate is verified in the turn it appears, before the Planner, whatever
 * the ladder state, and a `confirmed` verdict hands off right away.
 *
 * **Validates: Requirements 2.6, 2.9**
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { DecisionLogger } from './decisionLog.js';
import {
  CAPTCHA_CHALLENGE_SRC,
  DRIVE_EXTRA,
  brandProfile,
  fakeSandbox,
  inputItem,
  makeAgent,
  rawIframe,
  scriptedLlm,
  visibleFacts,
  type FakeSandbox,
  type LlmCall,
  type PlannerStep,
} from './pipeline.testkit.js';
import type { RawElement } from './analysis.js';
import type { BlockerType } from './types.js';

/** A visible raw element that analysis classifies as a candidate of `type`. */
function rawFor(type: BlockerType): RawElement {
  const facts = visibleFacts();
  switch (type) {
    case 'captcha':
      return rawIframe('pmh-blk-0', CAPTCHA_CHALLENGE_SRC);
    case 'challenge':
      return {
        ref: 'pmh-blk-0',
        source: 'text',
        tag: 'h2',
        text: "We've detected unusual activity from your device",
        match: 'challenge',
        facts,
      };
    case 'code':
      return {
        ref: 'pmh-blk-0',
        source: 'input',
        tag: 'input',
        inputType: 'text',
        descriptor: 'one-time-code',
        facts,
      };
    case 'phone':
      return {
        ref: 'pmh-blk-0',
        source: 'input',
        tag: 'input',
        inputType: 'tel',
        descriptor: 'tel phone number',
        facts,
      };
    case 'payment':
      return {
        ref: 'pmh-blk-0',
        source: 'input',
        tag: 'input',
        inputType: 'text',
        descriptor: 'cc-number',
        facts,
      };
    case 'deviceVerification':
      return {
        ref: 'pmh-blk-0',
        source: 'text',
        tag: 'div',
        text: 'Scan the QR code with your phone',
        facts,
      };
  }
}

/**
 * Fake sandbox whose candidate appears at the start of turn `k`. Each turn runs
 * two Environment_Analysis passes (start of turn + after acting), so the
 * evidence is revealed right before analysis number 2k + 1.
 */
function appearsAtTurn(
  k: number,
  raw: RawElement[],
): FakeSandbox & { actionsAtReveal: () => number } {
  const fake = fakeSandbox({
    interactables: [inputItem('pmh1', 'Email', { inputType: 'email', value: 'me@example.test' })],
    raw: [],
  });
  let analyses = 0;
  let atReveal = -1;
  const sb = fake.sandbox as unknown as { describeInteractables: () => Promise<unknown> };
  const describe = sb.describeInteractables.bind(sb);
  sb.describeInteractables = async () => {
    if (analyses === 2 * k && atReveal < 0) {
      fake.state.raw = raw.map((r) => ({ ...r }));
      atReveal = fake.actions.length;
    }
    analyses++;
    return describe();
  };
  return Object.assign(fake, { actionsAtReveal: () => atReveal });
}

/** Stalls with a scroll every turn; claims the first candidate when `claims` is set. */
function stallPlanner(type: BlockerType, claims: boolean) {
  return (call: LlmCall): PlannerStep => {
    const cand = call.input?.blockerCandidates[0];
    if (claims && cand) {
      return {
        actions: [{ kind: 'scroll', dy: 50 }],
        blockerClaim: { type, evidenceRef: cand.evidenceRef },
      };
    }
    return { actions: [{ kind: 'scroll', dy: 50 }] };
  };
}

const typeArb = fc.constantFrom<BlockerType>(
  'captcha',
  'challenge',
  'code',
  'phone',
  'deviceVerification',
  'payment',
);

describe('**Feature: agent-compliance-alignment, Property 10 (rewritten): a visible confirmed candidate is verified in the turn it appears, whatever the ladder state**', () => {
  it('**Validates: Requirements 2.6, 2.9** — candidate appears at turn k (ladder step 0..exhausted and after restart): one verification, then hand-off in that turn, no planner call and no action in it', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 8 }),
        typeArb,
        fc.boolean(),
        async (k, type, claims) => {
          const fake = appearsAtTurn(k, [rawFor(type)]);
          const llm = scriptedLlm({
            planner: stallPlanner(type, claims),
            verifier: [{ verdict: 'confirmed', type }],
          });
          const order: string[] = [];
          const verifierCountAtHandoff: number[] = [];
          const logger: DecisionLogger = {
            plannerDecision: async () => {},
            blockerClaimed: async () => {
              order.push('claimed');
            },
            verificationCompleted: async () => {
              order.push('verified');
            },
            handoffRequested: async () => {
              order.push('handoff');
              verifierCountAtHandoff.push(llm.verifierCount);
            },
            ladderAdvanced: async () => {},
          };
          const { agent } = makeAgent({ llm, options: { decisionLogger: logger } });

          const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, k + 3);

          expect(outcome.status).toBe('handoff');
          if (outcome.status === 'handoff') expect(outcome.blockerType).toBe(type);
          expect(llm.verifierCount).toBe(1);
          expect(verifierCountAtHandoff).toEqual([1]);
          expect(order).toEqual(['claimed', 'verified', 'handoff']);
          expect(llm.verifierCalls[0]!.text).toContain('pmh-blk-0');
          // Hand-off in turn k: one planner call per earlier turn, none in turn k.
          expect(llm.plannerCount).toBe(k);
          // No action applied in turn k.
          expect(fake.actionsAtReveal()).toBeGreaterThanOrEqual(0);
          expect(fake.actions).toHaveLength(fake.actionsAtReveal());
        },
      ),
      { numRuns: 100 },
    );
  });
});
