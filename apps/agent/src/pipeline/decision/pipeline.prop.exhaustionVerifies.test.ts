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
  type LlmCall,
  type PlannerStep,
} from './pipeline.testkit.js';
import type { RawElement } from './analysis.js';
import type { BlockerType } from './types.js';

/** A visible raw element that analysis classifies as a candidate of `type`. */
function rawFor(type: BlockerType): RawElement {
  switch (type) {
    case 'captcha':
      return rawIframe('pmh-blk-0', CAPTCHA_CHALLENGE_SRC);
    case 'code':
      return {
        ref: 'pmh-blk-0',
        source: 'input',
        tag: 'input',
        inputType: 'text',
        descriptor: 'one-time-code',
        facts: visibleFacts(),
      };
    case 'payment':
      return {
        ref: 'pmh-blk-0',
        source: 'input',
        tag: 'input',
        inputType: 'text',
        descriptor: 'cc-number',
        facts: visibleFacts(),
      };
    case 'deviceVerification':
      return {
        ref: 'pmh-blk-0',
        source: 'text',
        tag: 'div',
        text: 'Scan the QR code with your phone',
        facts: visibleFacts(),
      };
  }
}

const buildSandbox = (type: BlockerType) =>
  fakeSandbox({
    interactables: [inputItem('pmh1', 'Email', { inputType: 'email', value: 'me@example.test' })],
    raw: [rawFor(type)],
  });

/** Scrolls (no progress) every turn; claims the visible candidate when `shouldClaim(turnIndex)`. */
function planner(type: BlockerType, shouldClaim: (turn: number) => boolean, doneAfter?: number) {
  return (call: LlmCall): PlannerStep => {
    const cand = call.input?.blockerCandidates[0];
    if (doneAfter !== undefined && call.index >= doneAfter) return { actions: [], done: true };
    if (cand && shouldClaim(call.index)) {
      return { actions: [{ kind: 'scroll', dy: 50 }], blockerClaim: { type, evidenceRef: cand.evidenceRef } };
    }
    return { actions: [{ kind: 'scroll', dy: 50 }] };
  };
}

const typeArb = fc.constantFrom<BlockerType>('captcha', 'code', 'deviceVerification', 'payment');

describe('**Feature: agent-decision-rework, Property 10: Ladder exhaustion with a blocker claim always triggers verification before any pause**', () => {
  it('**Validates: Requirements 3.7, 4.1** — k >= 5 stalled turns then a claim: exactly one verification precedes the hand-off', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 5, max: 14 }), typeArb, async (k, type) => {
        const fake = buildSandbox(type);
        const llm = scriptedLlm({
          planner: planner(type, (turn) => turn >= k),
          verifier: [{ verdict: 'confirmed', type }],
        });
        // Order tracking: how many verifier calls had happened when the hand-off was logged.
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

        const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, 40);

        expect(llm.verifierCount).toBe(1);
        expect(outcome.status).toBe('handoff');
        // The verifier was called before the hand-off record was produced.
        expect(verifierCountAtHandoff).toEqual([1]);
        expect(order).toEqual(['claimed', 'verified', 'handoff']);
        // Ladder was exhausted: at least 5 stalled planner turns preceded the verified claim.
        expect(llm.plannerCount).toBeGreaterThanOrEqual(6);
        expect(llm.verifierCalls[0]!.text).toContain('pmh-blk-0');
      }),
      { numRuns: 100 },
    );
  });

  it('**Validates: Requirements 3.7, 4.1** — a claim with fewer than 5 stalled turns triggers no verification', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 5 }), typeArb, async (k, type) => {
        const fake = buildSandbox(type);
        // Claims on every turn before turn k (all non-exhausted: turn index < 5), then reports done.
        const { agent, llm, records } = makeAgent({
          planner: planner(type, (turn) => turn < k, k),
          verifier: [{ verdict: 'confirmed', type }],
        });

        const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, 10);

        expect(llm.verifierCount).toBe(0);
        expect(outcome.status).not.toBe('handoff');
        expect(records.some((r) => r.event === 'blockerClaimed' || r.event === 'handoffRequested')).toBe(false);
      }),
      { numRuns: 100 },
    );
  });
});
