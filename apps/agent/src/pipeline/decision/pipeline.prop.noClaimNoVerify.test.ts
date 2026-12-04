import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { FormActionCmd } from '../../sandbox/browserSandbox.js';
import { pageSignature, type RawElement } from './analysis.js';
import {
  CAPTCHA_CHALLENGE_SRC,
  DRIVE_EXTRA,
  brandProfile,
  buttonItem,
  fakeSandbox,
  inputItem,
  makeAgent,
  rawBadgeIframe,
  rawHiddenText,
  rawIframe,
  type FakeSandbox,
  type PlannerStep,
} from './pipeline.testkit.js';

/**
 * **Feature: agent-decision-rework, Property 4: Verifier call only happens for a visible candidate**
 *
 * Rewritten for agent-compliance-alignment (task 3.5). The old version
 * required a Planner blockerClaim before any verification. design.md moves
 * verification ahead of the Planner: a visible candidate is verified in the
 * turn it appears, with or without a claim. What still holds:
 * - with no visible candidate (only a hidden badge or aria-hidden text), the
 *   verifier is never called, whatever the Planner claims;
 * - a claim whose evidenceRef is not a known candidate never adds a
 *   verification;
 * - a not_confirmed candidate gives no hand-off and is not re-verified on the
 *   same page state.
 *
 * **Validates: Requirements 2.6, 2.9, 3.7**
 */

const actionArb: fc.Arbitrary<FormActionCmd> = fc.oneof(
  fc.record({ kind: fc.constant('scroll' as const), dy: fc.integer({ min: -600, max: 600 }) }),
  fc.record({ kind: fc.constant('click' as const), ref: fc.constantFrom('pmh1', 'pmh2', 'pmh3') }),
  fc.record({
    kind: fc.constant('fill' as const),
    ref: fc.constantFrom('pmh1', 'pmh9'),
    value: fc.string({ maxLength: 12 }),
  }),
);

const stepArb = fc.record(
  {
    actions: fc.array(actionArb, { maxLength: 3 }),
    done: fc.boolean(),
    note: fc.string({ maxLength: 20 }),
    say: fc.string({ maxLength: 30 }),
  },
  { requiredKeys: ['actions'] },
);

const scriptArb = fc.array(stepArb, { minLength: 1, maxLength: 12 });

const rawArb: fc.Arbitrary<{ visible: boolean; raw: RawElement[] }> = fc
  .record({ visible: fc.boolean(), badge: fc.boolean(), hidden: fc.boolean() })
  .map(({ visible, badge, hidden }) => {
    const raw: RawElement[] = [];
    if (visible) raw.push(rawIframe('pmh-blk-0', CAPTCHA_CHALLENGE_SRC));
    if (badge) raw.push(rawBadgeIframe());
    if (hidden) raw.push(rawHiddenText());
    return { visible, raw };
  });

const FORBIDDEN = ['blockerClaimed', 'verificationCompleted', 'handoffRequested'];

function build(raw: RawElement[]): FakeSandbox {
  return fakeSandbox({
    interactables: [
      inputItem('pmh1', 'Email', { inputType: 'email' }),
      buttonItem('pmh2', 'Continue'),
      buttonItem('pmh3', 'Continue with Google'),
    ],
    raw,
  });
}

/**
 * Drive with a not_confirmed verifier that records the page signature each
 * verification ran on.
 */
async function run(raw: RawElement[], script: PlannerStep[], maxTurns: number) {
  const fake = build(raw);
  const verifiedOn: string[] = [];
  const { agent, llm, records } = makeAgent({
    planner: script,
    verifier: () => {
      verifiedOn.push(
        pageSignature({ url: fake.state.url, title: fake.state.title, items: fake.state.items }),
      );
      return { verdict: 'not_confirmed', type: 'captcha', reason: 'scripted rejection' };
    },
  });
  const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, maxTurns);
  return { outcome, llm, records, verifiedOn };
}

describe('Property 4: verification only for a visible candidate', () => {
  it('no visible candidate: the verifier is never called; a visible one is verified before the first planner call, at most once per page state, and never hands off when not_confirmed', async () => {
    await fc.assert(
      fc.asyncProperty(
        scriptArb,
        rawArb,
        fc.integer({ min: 8, max: 14 }),
        async (script, { visible, raw }, maxTurns) => {
          const { outcome, llm, records, verifiedOn } = await run(
            raw,
            script as PlannerStep[],
            maxTurns,
          );

          expect(outcome.status).not.toBe('handoff');
          expect(records.some((r) => r.event === 'handoffRequested')).toBe(false);
          if (!visible) {
            expect(llm.verifierCount).toBe(0);
            expect(records.filter((r) => FORBIDDEN.includes(r.event))).toEqual([]);
            return;
          }
          // Verified in the turn it appears: before any planner call.
          expect(llm.calls[0]!.kind).toBe('verifier');
          expect(llm.verifierCount).toBeGreaterThanOrEqual(1);
          for (const c of llm.verifierCalls) expect(c.text).toContain('pmh-blk-0');
          // A rejected candidate is not re-verified on the same page state.
          expect(new Set(verifiedOn).size).toBe(verifiedOn.length);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('claims with an unknown evidenceRef are dropped and never add a verification', async () => {
    await fc.assert(
      fc.asyncProperty(
        scriptArb,
        rawArb,
        fc.constantFrom('captcha', 'challenge', 'code', 'phone', 'deviceVerification', 'payment'),
        fc.string({ minLength: 1, maxLength: 12 }).map((s) => `unknown-${s}`),
        async (script, { visible, raw }, type, badRef) => {
          const claiming = script.map((s) => ({
            ...s,
            blockerClaim: { type, evidenceRef: badRef },
          }));
          // maxTurns large enough to exhaust the ladder (5 stalled turns) and beyond
          const { outcome, llm, records, verifiedOn } = await run(
            raw,
            claiming as PlannerStep[],
            12,
          );

          expect(outcome.status).not.toBe('handoff');
          // Every verification is of the real visible candidate, never of the unknown ref,
          // and at most once per page state.
          for (const c of llm.verifierCalls) {
            expect(c.text).toContain('pmh-blk-0');
            expect(c.text).not.toContain(badRef);
          }
          expect(new Set(verifiedOn).size).toBe(verifiedOn.length);
          if (!visible) {
            expect(llm.verifierCount).toBe(0);
            expect(records.filter((r) => FORBIDDEN.includes(r.event))).toEqual([]);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
