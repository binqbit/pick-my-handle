import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { FormActionCmd } from '../../sandbox/browserSandbox.js';
import type { RawElement } from './analysis.js';
import {
  DRIVE_EXTRA,
  brandProfile,
  buttonItem,
  fakeSandbox,
  hiddenFacts,
  inputItem,
  makeAgent,
  rawBadgeIframe,
  rawHiddenText,
  rawIframe,
  visibleFacts,
  type LlmCall,
  type PlannerStep,
} from './pipeline.testkit.js';

/**
 * **Feature: agent-compliance-alignment, Property 2: Preservation**
 * Behaviour of DecisionPipelineAgent.drive outside the bug condition (Reddit
 * false CAPTCHA, neutral non-consent buttons, a plain stall) is unchanged.
 * Only action sequences and outcomes are compared, never timing.
 *
 * **Validates: Requirements 3.7, 3.11**
 */

const EMAIL = 'me@example.test';
const HANDOFF_EVENTS = ['blockerClaimed', 'verificationCompleted', 'handoffRequested'];

const strip = (a: FormActionCmd) => ({ kind: a.kind, ref: a.ref, value: a.value });

// ---------------------------------------------------------------------------
// Reddit end-to-end (3.7)
// ---------------------------------------------------------------------------

type Placement =
  | 'title'
  | 'url'
  | 'displayNone'
  | 'opacity0'
  | 'ariaHidden'
  | 'grecaptchaBadge'
  | 'dataSizeInvisible';

function rawFor(p: Placement, i: number): RawElement[] {
  const ref = `pmh-blk-${i}`;
  const src = 'https://www.google.com/recaptcha/api2/bframe?hl=en';
  switch (p) {
    case 'title':
    case 'url':
      return [];
    case 'displayNone':
      return [rawIframe(ref, src, hiddenFacts({ rendered: false, nonZeroSize: false }))];
    case 'opacity0':
      return [
        {
          ref,
          source: 'text',
          tag: 'div',
          text: 'captcha required',
          facts: visibleFacts({ visible: false }),
        },
      ];
    case 'ariaHidden':
      return [rawHiddenText(ref)];
    case 'grecaptchaBadge':
      return [rawBadgeIframe(ref)];
    case 'dataSizeInvisible':
      return [
        {
          ref,
          source: 'container',
          tag: 'div',
          className: 'g-recaptcha',
          dataSize: 'invisible',
          facts: visibleFacts(),
        },
      ];
  }
}

const placementsArb = fc.uniqueArray(
  fc.constantFrom<Placement>(
    'title',
    'url',
    'displayNone',
    'opacity0',
    'ariaHidden',
    'grecaptchaBadge',
    'dataSizeInvisible',
  ),
  { minLength: 1, maxLength: 7 },
);

function fillEmailThenDone(call: LlmCall): PlannerStep {
  if (call.index === 0) {
    const email = call.input?.elements.find((e) => /email/i.test(e.label) && e.kind === 'input');
    return { actions: [{ kind: 'fill', ref: email!.ref, value: EMAIL }] };
  }
  return { actions: [], done: true };
}

describe('Property 2 (preservation): Reddit false CAPTCHA end-to-end', () => {
  it('0 verification passes, 0 hand-offs, email filled', async () => {
    await fc.assert(
      fc.asyncProperty(placementsArb, async (placements) => {
        const fake = fakeSandbox({
          title: placements.includes('title') ? 'Sign up — reCAPTCHA protected' : 'Sign up',
          url: placements.includes('url')
            ? 'https://www.reddit.test/register?captcha=1'
            : 'https://www.reddit.test/register',
          interactables: [
            buttonItem('pmh1', 'Continue with Phone'),
            buttonItem('pmh2', 'Continue with Google'),
            buttonItem('pmh3', 'Continue with Apple'),
            inputItem('pmh4', 'Email', { inputType: 'email' }),
            buttonItem('pmh5', 'Continue', { disabled: true }),
          ],
          raw: placements.flatMap((p, i) => rawFor(p, i)),
        });
        const { agent, llm, records } = makeAgent({ planner: fillEmailThenDone });
        const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, 6);

        expect(outcome).toMatchObject({ status: 'completed', completion: 'formDone' });
        expect(llm.verifierCount).toBe(0);
        expect(fake.value('pmh4')).toBe(EMAIL);
        for (const c of llm.plannerCalls) expect(c.input!.blockerCandidates).toEqual([]);
        expect(records.some((r) => HANDOFF_EVENTS.includes(r.event))).toBe(false);
      }),
      { numRuns: 60 },
    );
  });
});

// ---------------------------------------------------------------------------
// Neutral (non-consent) actions stay AUTO (3.11)
// ---------------------------------------------------------------------------

/** CONSENT_LABEL from design.md; used only to keep generated labels outside the bug condition. */
const CONSENT_LABEL =
  /^\s*(create (an |my |your )?account|sign ?up|register|join( now)?|agree( and| &) (join|continue)|i agree|agree|i accept|accept (the )?terms.*)\s*[.!]?\s*$/i;
/** Labels the DOB filler or the useAnotherOption swap would react to; excluded to keep the trajectory simple. */
const SIDE_EFFECT_LABEL =
  /month|day|year|\bmm\b|\bdd\b|yyyy|terms|conditions|privacy|polic|agree|eula/i;

const neutralLabelArb = fc.oneof(
  fc.constantFrom(
    'Next',
    'Continue',
    'Sign up with email',
    'Use email instead',
    'Continue with Google',
    'Accept all',
  ),
  fc
    .string({ minLength: 1, maxLength: 24 })
    .filter((s) => s.trim().length > 0 && !CONSENT_LABEL.test(s) && !SIDE_EFFECT_LABEL.test(s)),
);

describe('Property 2 (preservation): neutral actions are applied as before', () => {
  it('fill email, click a non-consent button, done → same applyFormAction sequence and outcome as unfixed code', async () => {
    await fc.assert(
      fc.asyncProperty(neutralLabelArb, fc.boolean(), async (label, clickNavigates) => {
        const fake = fakeSandbox({
          interactables: [
            inputItem('pmh1', 'Email', { inputType: 'email' }),
            buttonItem('pmh2', label),
          ],
          effects: clickNavigates
            ? {
                'click:pmh2': (state) => {
                  state.url = 'https://example.test/signup/step-2';
                },
              }
            : {},
        });
        const { agent, llm, records } = makeAgent({
          planner: [
            { actions: [{ kind: 'fill', ref: 'pmh1', value: EMAIL }] },
            { actions: [{ kind: 'click', ref: 'pmh2' }] },
            { actions: [], done: true },
          ],
        });
        const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, 6);

        // Trajectory recorded from the unfixed code.
        expect(fake.actions.map(strip)).toEqual([
          { kind: 'fill', ref: 'pmh1', value: EMAIL },
          { kind: 'click', ref: 'pmh2', value: undefined },
        ]);
        expect(outcome).toMatchObject({ status: 'completed', completion: 'formDone' });
        expect(llm.plannerCount).toBe(3);
        expect(llm.verifierCount).toBe(0);
        expect(records.some((r) => HANDOFF_EVENTS.includes(r.event))).toBe(false);
      }),
      { numRuns: 100 },
    );
  });
});

// ---------------------------------------------------------------------------
// Plain stall: Strategy_Ladder still handles it, no hand-off (3.11)
// ---------------------------------------------------------------------------

describe('Property 2 (preservation): plain stall walks the Strategy_Ladder', () => {
  it('no candidates, no progress → click → scroll → wait → tryAnotherPath → useAnotherOption, no hand-off', async () => {
    const stallStep: fc.Arbitrary<PlannerStep> = fc.oneof(
      fc.constant<PlannerStep>({ actions: [] }),
      fc
        .integer({ min: -600, max: 600 })
        .map((dy): PlannerStep => ({ actions: [{ kind: 'scroll', dy }] })),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(stallStep, { minLength: 7, maxLength: 7 }), async (script) => {
        const fake = fakeSandbox({
          interactables: [
            inputItem('pmh1', 'Username', { value: 'acme' }),
            buttonItem('pmh2', 'Continue', { disabled: true }),
          ],
        });
        const { agent, llm, records } = makeAgent({ planner: script });
        const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, 7);

        const steps = llm.plannerCalls.map((c) => c.input!.ladderStep);
        expect(steps.slice(0, 5)).toEqual([
          'click',
          'scroll',
          'wait',
          'tryAnotherPath',
          'useAnotherOption',
        ]);
        expect(outcome).toMatchObject({ status: 'completed', completion: 'exhausted' });
        expect(llm.verifierCount).toBe(0);
        expect(records.some((r) => HANDOFF_EVENTS.includes(r.event))).toBe(false);
        expect(fake.actions.every((a) => a.kind === 'scroll')).toBe(true);
      }),
      { numRuns: 60 },
    );
  });
});
