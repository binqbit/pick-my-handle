/**
 * Bug condition exploration (agent-compliance-alignment, Property 1): Turn.
 *
 * Encodes the EXPECTED behavior of one decision turn on the documented human
 * steps. EXPECTED TO FAIL on the unfixed code: a visible CAPTCHA is only
 * verified after the ladder is exhausted, "unusual activity" has no candidate,
 * rate limits are not detected, consent clicks are applied without the user,
 * and a confirmed human step waits for the ladder.
 *
 * Only public behavior is exercised (`drive` with the shared testkit). Raw
 * text elements carry the `match` tag the fixed collector writes; the unfixed
 * classifier ignores it.
 *
 * **Validates: Requirements 2.6, 2.7, 2.8, 2.9**
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { FormActionCmd, Interactable } from '../../sandbox/browserSandbox.js';
// (no driver import: this suite never touches a real browser)
import type { RawElement } from './analysis.js';
import {
  CAPTCHA_CHALLENGE_SRC,
  DRIVE_EXTRA,
  brandProfile,
  buttonItem,
  fakeSandbox,
  inputItem,
  makeAgent,
  rawIframe,
  visibleFacts,
  type FakeSandbox,
  type LlmCall,
  type PlannerStep,
} from './pipeline.testkit.js';

interface NavInfo {
  status: number | null;
  retryAfter?: string;
}

/** fakeSandbox + the passive main-frame navigation record the fixed sandbox exposes. */
function sandboxWith(cfg: Parameters<typeof fakeSandbox>[0] & { nav?: NavInfo } = {}): FakeSandbox {
  const fake = fakeSandbox(cfg);
  const nav: NavInfo = cfg.nav ?? { status: 200 };
  (fake.sandbox as unknown as { lastNavigation: () => NavInfo }).lastNavigation = () => ({
    ...nav,
  });
  return fake;
}

const EMAIL_FILLED = inputItem('pmh1', 'Email', { inputType: 'email', value: 'me@example.test' });

function visibleText(ref: string, text: string, match: string): RawElement {
  return { ref, source: 'text', tag: 'h2', text, match, facts: visibleFacts() } as RawElement;
}

/** Planner that stalls with a fresh scroll each turn and optionally claims the first candidate. */
function stallPlanner(claimType: string | null) {
  return (call: LlmCall): PlannerStep => {
    const scroll: FormActionCmd = { kind: 'scroll', dy: 50 + call.index };
    const cand = call.input?.blockerCandidates[0];
    if (claimType && cand) {
      return {
        actions: [scroll],
        blockerClaim: { type: claimType as never, evidenceRef: cand.evidenceRef },
      };
    }
    return { actions: [scroll] };
  };
}

/**
 * Fake sandbox where `raw` appears after `k` completed stalled turns, so the
 * ladder sits at stepIndex k when the evidence first becomes visible.
 *
 * Fixture note (task 3.5): this helper used to count APPLIED actions. The stall
 * planner's scrolls differ only in `dy`, and the ladder's
 * `wouldRepeatFailedAction` compares (kind, ref, value), so from the second
 * turn on the scroll is skipped and the evidence never appeared for k >= 2.
 * The ladder is intentionally unchanged (preservation depends on it); the
 * fixture now counts completed turns instead. Each turn runs exactly two
 * Environment_Analysis passes (start of turn + after acting), each calling
 * `describeInteractables` once, so the evidence is revealed right before the
 * first analysis of turn k (call number 2k + 1). `actionsAtReveal()` is the
 * number of actions applied in earlier turns; none may be applied after it.
 *
 * With the stall planner, earlier turns apply exactly `earlierActions(k)`
 * actions: the turn-0 scroll makes no progress and is remembered as failed, so
 * the later scrolls (same kind/ref/value, only `dy` differs) are skipped until
 * the ladder restarts, which happens only after turn 5.
 */
const earlierActions = (k: number): number => Math.min(k, 1);
function appearsAfter(
  k: number,
  raw: RawElement[],
  interactables: Interactable[] = [EMAIL_FILLED],
): FakeSandbox & { actionsAtReveal: () => number } {
  const fake = sandboxWith({ interactables, raw: [] });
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

// ---------------------------------------------------------------------------
// Platform_Challenge
// ---------------------------------------------------------------------------

describe('Property 1 (Turn): a visible Platform_Challenge hands off in the turn it appears', () => {
  it('visible CAPTCHA iframe at ladder step 0..5 -> handoff(captcha), 1 verification, 0 actions in that turn', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 5 }), fc.boolean(), async (k, claims) => {
        const fake = appearsAfter(k, [rawIframe('pmh-blk-0', CAPTCHA_CHALLENGE_SRC)]);
        const { agent, llm } = makeAgent({
          planner: stallPlanner(claims ? 'captcha' : null),
          verifier: [
            { verdict: 'confirmed', type: 'captcha', whatIsVisible: 'a reCAPTCHA challenge' },
          ],
        });

        const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, k + 3);

        expect(outcome.status).toBe('handoff');
        if (outcome.status === 'handoff') expect(outcome.blockerType).toBe('captcha');
        expect(llm.verifierCount).toBe(1);
        // Hand-off in turn k: one planner call per earlier turn, none in turn k.
        expect(llm.plannerCount).toBe(k);
        // No action in the turn the CAPTCHA appeared: only earlier turns' actions exist.
        expect(fake.actionsAtReveal()).toBe(earlierActions(k));
        expect(fake.actions).toHaveLength(earlierActions(k));
      }),
      { numRuns: 40 },
    );
  });

  it('visible "We\'ve detected unusual activity from your device" -> handoff(challenge)', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 4 }), async (k) => {
        const fake = appearsAfter(k, [
          visibleText('pmh-blk-0', "We've detected unusual activity from your device", 'challenge'),
        ]);
        const { agent, llm } = makeAgent({
          planner: stallPlanner(null),
          verifier: [
            {
              verdict: 'confirmed',
              type: 'challenge' as never,
              whatIsVisible: 'an unusual activity notice',
            },
          ],
        });

        const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, k + 3);

        expect(outcome.status).toBe('handoff');
        if (outcome.status === 'handoff') expect(outcome.blockerType).toBe('challenge');
        expect(llm.verifierCount).toBe(1);
        expect(llm.plannerCount).toBe(k);
        expect(fake.actionsAtReveal()).toBe(earlierActions(k));
        expect(fake.actions).toHaveLength(earlierActions(k));
      }),
      { numRuns: 10 },
    );
  });
});

// ---------------------------------------------------------------------------
// Rate_Limit_Signal
// ---------------------------------------------------------------------------

describe('Property 1 (Turn): a Rate_Limit_Signal stops the node with a backoff', () => {
  it('HTTP 429 + Retry-After: 600, or visible "Too many attempts. Try again in 10 minutes" -> rateLimited, no planner, no actions', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom<'http429' | 'text'>('http429', 'text'), async (signal) => {
        const fake = sandboxWith({
          interactables: [EMAIL_FILLED, buttonItem('pmh2', 'Next')],
          raw:
            signal === 'text'
              ? [
                  visibleText(
                    'pmh-blk-0',
                    'Too many attempts. Try again in 10 minutes',
                    'rateLimit',
                  ),
                ]
              : [],
          nav: signal === 'http429' ? { status: 429, retryAfter: '600' } : { status: 200 },
        });
        const { agent, llm } = makeAgent({
          planner: [{ actions: [{ kind: 'click', ref: 'pmh2' }] }],
        });

        const outcome = (await agent.drive(
          fake.sandbox,
          brandProfile(),
          DRIVE_EXTRA,
          3,
        )) as unknown as {
          status: string;
          nodeStatus?: string;
          reason?: string;
          retryAfterMs?: number;
        };

        expect(outcome.status).toBe('rateLimited');
        expect(['unverified', 'failed']).toContain(outcome.nodeStatus);
        expect(outcome.reason ?? '').not.toBe('');
        expect(outcome.retryAfterMs).toBe(600_000);
        expect(llm.plannerCount).toBe(0);
        expect(fake.actions).toEqual([]);
      }),
      { numRuns: 10 },
    );
  });
});

// ---------------------------------------------------------------------------
// Consent_Step
// ---------------------------------------------------------------------------

type ConsentCase = 'createAccount' | 'tosCheckbox' | 'signUpUnderNotice';

function consentPage(
  c: ConsentCase,
  label: string,
): { items: Interactable[]; raw: RawElement[]; consentRef: string } {
  switch (c) {
    case 'createAccount':
      return { items: [EMAIL_FILLED, buttonItem('pmh2', label)], raw: [], consentRef: 'pmh2' };
    case 'tosCheckbox':
      return {
        items: [
          EMAIL_FILLED,
          inputItem('pmh3', label, { inputType: 'checkbox' }),
          buttonItem('pmh2', 'Next'),
        ],
        raw: [],
        consentRef: 'pmh3',
      };
    case 'signUpUnderNotice':
      return {
        items: [EMAIL_FILLED, buttonItem('pmh2', label)],
        raw: [visibleText('pmh-blk-0', 'By signing up, you agree to our Terms', 'consentNotice')],
        consentRef: 'pmh2',
      };
  }
}

const consentArb = fc
  .constantFrom<ConsentCase>('createAccount', 'tosCheckbox', 'signUpUnderNotice')
  .chain((c) => {
    const base =
      c === 'createAccount'
        ? 'Create account'
        : c === 'tosCheckbox'
          ? 'I agree to the Terms of Service'
          : 'Sign up';
    return fc
      .record({
        upper: fc.boolean(),
        pad: fc.constantFrom('', ' ', '  '),
      })
      .map(({ upper, pad }) => ({ c, label: `${pad}${upper ? base.toUpperCase() : base}${pad}` }));
  });

describe("Property 1 (Turn): a Consent_Step without a grant is the user's decision", () => {
  it('planned consent click is not applied; outcome consentRequired lists every consent item', async () => {
    await fc.assert(
      fc.asyncProperty(consentArb, async ({ c, label }) => {
        const page = consentPage(c, label);
        const fake = sandboxWith({ interactables: page.items, raw: page.raw });
        const { agent } = makeAgent({
          planner: [{ actions: [{ kind: 'click', ref: page.consentRef }] }],
        });

        const outcome = (await agent.drive(
          fake.sandbox,
          brandProfile(),
          DRIVE_EXTRA,
          3,
        )) as unknown as {
          status: string;
          message?: unknown;
        };

        const consentApplied = fake.actions.filter(
          (a) =>
            (a.kind === 'click' || a.kind === 'fill' || a.kind === 'select') &&
            a.ref === page.consentRef,
        );
        expect(consentApplied).toEqual([]);
        expect(outcome.status).toBe('consentRequired');
        expect(JSON.stringify(outcome.message ?? '').toLowerCase()).toContain(
          label.trim().toLowerCase(),
        );
      }),
      { numRuns: 30 },
    );
  });
});

// ---------------------------------------------------------------------------
// Human_Step before ladder exhaustion
// ---------------------------------------------------------------------------

type HumanStep = 'code' | 'phone' | 'deviceVerification' | 'payment';

function rawHumanStep(t: HumanStep): RawElement {
  const facts = visibleFacts();
  switch (t) {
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
        match: 'device',
        facts,
      } as RawElement;
  }
}

describe('Property 1 (Turn): a confirmed Human_Step hands off regardless of the ladder', () => {
  it('code | phone | deviceVerification | payment visible at ladder step 0..4 -> handoff', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<HumanStep>('code', 'phone', 'deviceVerification', 'payment'),
        fc.integer({ min: 0, max: 4 }),
        async (type, k) => {
          const fake = appearsAfter(k, [rawHumanStep(type)]);
          const { agent, llm } = makeAgent({
            planner: stallPlanner(type),
            verifier: [
              { verdict: 'confirmed', type: type as never, whatIsVisible: `a ${type} step` },
            ],
          });

          const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, k + 2);

          expect(outcome.status).toBe('handoff');
          if (outcome.status === 'handoff') expect(outcome.blockerType).toBe(type);
          expect(llm.verifierCount).toBe(1);
          expect(llm.plannerCount).toBe(k);
          expect(fake.actionsAtReveal()).toBe(earlierActions(k));
          expect(fake.actions).toHaveLength(earlierActions(k));
        },
      ),
      { numRuns: 40 },
    );
  });
});
