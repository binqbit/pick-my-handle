import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { Interactable } from '../../sandbox/browserSandbox.js';
import {
  brandProfile,
  buttonItem,
  fakeSandbox,
  inputItem,
  makeAgent,
  type PlannerStep,
  type VerifierStep,
} from './pipeline.testkit.js';

/**
 * **Feature: agent-decision-rework, Property 11: Situational difficulties never trigger a hand-off absent a confirmed blocker**
 *
 * **Validates: Requirements 3.5, 5.3**
 */

const labelArb = fc.oneof(
  fc.constantFrom(
    'Email',
    'Password',
    'Nickname',
    'Favourite colour',
    'Company VAT id',
    'Phone',
    'Bio',
  ),
  fc.string({ minLength: 1, maxLength: 20 }).filter((s) => s.trim().length > 0),
);

const errorSuffixArb = fc.constantFrom(
  '',
  '',
  ' (error: required)',
  ' - invalid value, shown in red',
  ' !',
);

interface PageSpec {
  fields: { label: string; stuckEmpty: boolean }[];
  buttons: string[];
}

const pageArb: fc.Arbitrary<PageSpec> = fc.record({
  fields: fc.array(
    fc.record({
      label: fc.tuple(labelArb, errorSuffixArb).map(([l, e]) => `${l}${e}`),
      stuckEmpty: fc.boolean(),
    }),
    { minLength: 0, maxLength: 5 },
  ),
  buttons: fc.array(
    fc.constantFrom('Next', 'Continue', 'Sign up', 'Use email instead', 'Continue with Google'),
    {
      minLength: 0,
      maxLength: 3,
    },
  ),
});

type StepSpec =
  | { t: 'fill'; field: number; value: string }
  | { t: 'click'; button: number }
  | { t: 'scroll' }
  | { t: 'empty' }
  | { t: 'error' }
  | { t: 'non2xx'; status: number }
  | { t: 'garbage'; text: string }
  | { t: 'done' }
  | { t: 'bogusClaim' };

const stepArb: fc.Arbitrary<StepSpec> = fc.oneof(
  fc.record({
    t: fc.constant('fill' as const),
    field: fc.nat(10),
    value: fc.string({ maxLength: 12 }),
  }),
  fc.record({ t: fc.constant('click' as const), button: fc.nat(10) }),
  fc.constant({ t: 'scroll' as const }),
  fc.constant({ t: 'empty' as const }),
  fc.constant({ t: 'error' as const }),
  fc.record({ t: fc.constant('non2xx' as const), status: fc.constantFrom(400, 429, 500, 503) }),
  fc.record({ t: fc.constant('garbage' as const), text: fc.string({ maxLength: 30 }) }),
  fc.constant({ t: 'done' as const }),
  fc.constant({ t: 'bogusClaim' as const }),
);

function toStep(s: StepSpec, fieldRefs: string[], buttonRefs: string[]): PlannerStep {
  switch (s.t) {
    case 'fill':
      return fieldRefs.length
        ? {
            actions: [
              { kind: 'fill', ref: fieldRefs[s.field % fieldRefs.length]!, value: s.value },
            ],
          }
        : { actions: [] };
    case 'click':
      return buttonRefs.length
        ? { actions: [{ kind: 'click', ref: buttonRefs[s.button % buttonRefs.length]! }] }
        : { actions: [] };
    case 'scroll':
      return { actions: [{ kind: 'scroll', dy: 600 }] };
    case 'empty':
      return { actions: [] };
    case 'error':
      return new Error('network down');
    case 'non2xx':
      return { status: s.status, body: 'upstream error' };
    case 'garbage':
      return s.text;
    case 'done':
      return { actions: [], done: true };
    case 'bogusClaim':
      // Claim with an evidenceRef that matches no candidate on the page.
      return { actions: [], blockerClaim: { type: 'captcha', evidenceRef: 'pmh-blk-nonexistent' } };
  }
}

describe('pipeline property 11: situational difficulties never hand off', () => {
  it('without a confirmed blocker the outcome is completed or stopped, never handoff/credentialsRequest', async () => {
    await fc.assert(
      fc.asyncProperty(
        pageArb,
        fc.array(stepArb, { minLength: 1, maxLength: 10 }),
        fc.constantFrom<VerifierStep | undefined>(undefined, { verdict: 'not_confirmed' }),
        fc.integer({ min: 1, max: 12 }),
        fc.boolean(),
        fc.boolean(),
        fc.option(fc.integer({ min: 0, max: 15 }), { nil: undefined }),
        async (page, steps, verifierStep, maxTurns, withPhoneBio, resuming, stopAfter) => {
          const items: Interactable[] = [
            ...page.fields.map((f, i) => inputItem(`f${i}`, f.label)),
            ...page.buttons.map((b, i) => buttonItem(`b${i}`, b)),
          ];
          const stuck = new Set(page.fields.flatMap((f, i) => (f.stuckEmpty ? [`f${i}`] : [])));
          const fake = fakeSandbox({
            interactables: items,
            raw: [], // no blocker candidate on the page
            onAction: (a, state) => {
              // Validation error: the value does not stick.
              if (a.kind === 'fill' && a.ref && stuck.has(a.ref)) {
                const it = state.items.find((i) => i.ref === a.ref);
                if (it) it.value = '';
              }
            },
          });
          const fieldRefs = page.fields.map((_, i) => `f${i}`);
          const buttonRefs = page.buttons.map((_, i) => `b${i}`);
          const planner = steps.map((s) => toStep(s, fieldRefs, buttonRefs));
          let checks = 0;
          const { agent, llm } = makeAgent({
            planner,
            ...(verifierStep ? { verifier: [verifierStep] } : {}),
            options: {
              shouldStop: () => stopAfter !== undefined && checks++ >= stopAfter,
            },
          });

          const profile = withPhoneBio
            ? brandProfile({ phone: '+15550100', shortDescription: 'hello' })
            : brandProfile();
          const outcome = await agent.drive(
            fake.sandbox,
            profile,
            {
              password: 'pw-test-1',
              serviceName: 'Fake',
              email: 'me@example.test',
              goal: 'register',
              ...(resuming ? { resuming: true } : {}),
            },
            maxTurns,
          );

          expect(outcome.status).not.toBe('handoff');
          expect(outcome.status).not.toBe('credentialsRequest');
          // A planned "Sign up" click is a Consent_Step: the agent pauses for the
          // user's decision (agent-compliance-alignment 2.8), which is not a hand-off.
          expect(['completed', 'stopped', 'consentRequired']).toContain(outcome.status);
          expect(llm.verifierCount).toBe(0);
          expect(agent.getLastHandoff()).toBeUndefined();
        },
      ),
      { numRuns: 150 },
    );
  });
});
