import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { FormActionCmd } from '../../sandbox/browserSandbox.js';
import type { RawElement } from './analysis.js';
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
  type PlannerStep,
} from './pipeline.testkit.js';

/**
 * **Feature: agent-decision-rework, Property 4: Verifier call only happens when a blocker claim exists**
 *
 * **Validates: Requirements 4.9**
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

const rawArb: fc.Arbitrary<RawElement[]> = fc
  .record({ visible: fc.boolean(), badge: fc.boolean(), hidden: fc.boolean() })
  .map(({ visible, badge, hidden }) => {
    const raw: RawElement[] = [];
    if (visible) raw.push(rawIframe('pmh-blk-0', CAPTCHA_CHALLENGE_SRC));
    if (badge) raw.push(rawBadgeIframe());
    if (hidden) raw.push(rawHiddenText());
    return raw;
  });

const FORBIDDEN = ['blockerClaimed', 'verificationCompleted', 'handoffRequested'];

function build(raw: RawElement[]) {
  return fakeSandbox({
    interactables: [
      inputItem('pmh1', 'Email', { inputType: 'email' }),
      buttonItem('pmh2', 'Continue'),
      buttonItem('pmh3', 'Continue with Google'),
    ],
    raw,
  });
}

describe('Property 4: no claim, no verification', () => {
  it('planner scripts without a blockerClaim never call the verifier or log claim/verify/handoff', async () => {
    await fc.assert(
      fc.asyncProperty(scriptArb, rawArb, fc.integer({ min: 8, max: 14 }), async (script, raw, maxTurns) => {
        const fake = build(raw);
        const { agent, llm, records } = makeAgent({ planner: script as PlannerStep[] });
        const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, maxTurns);

        expect(outcome.status).not.toBe('handoff');
        expect(llm.verifierCount).toBe(0);
        expect(records.filter((r) => FORBIDDEN.includes(r.event))).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });

  it('claims with an unknown evidenceRef are dropped and never trigger verification', async () => {
    await fc.assert(
      fc.asyncProperty(
        scriptArb,
        rawArb,
        fc.constantFrom('captcha', 'code', 'deviceVerification', 'payment'),
        fc.string({ minLength: 1, maxLength: 12 }).map((s) => `unknown-${s}`),
        async (script, raw, type, badRef) => {
          const fake = build(raw);
          const claiming = script.map((s) => ({ ...s, blockerClaim: { type, evidenceRef: badRef } }));
          const { agent, llm, records } = makeAgent({ planner: claiming as PlannerStep[] });
          // maxTurns large enough to exhaust the ladder (5 stalled turns) and beyond
          const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, 12);

          expect(outcome.status).not.toBe('handoff');
          expect(llm.verifierCount).toBe(0);
          expect(records.filter((r) => FORBIDDEN.includes(r.event))).toEqual([]);
        },
      ),
      { numRuns: 100 },
    );
  });
});
