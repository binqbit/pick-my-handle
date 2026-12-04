/**
 * Consent gate with the user's standing permission (`autoConsent`).
 * On: consent actions run, are logged (Decision_Log + chat) and the drive does
 * not pause. Off: unchanged pause (`consentRequired`, no consent action applied).
 */
import { describe, expect, it } from 'vitest';
import type { Interactable } from '../../sandbox/browserSandbox.js';
import type { RawElement } from './analysis.js';
import { autoConsentChatText } from './pipeline.js';
import { buildPlannerUserText, PLANNER_SYSTEM_PROMPT } from './planner.js';
import {
  DRIVE_EXTRA,
  brandProfile,
  buttonItem,
  fakeSandbox,
  inputItem,
  makeAgent,
  visibleFacts,
} from './pipeline.testkit.js';
import type { DecisionLogger } from './decisionLog.js';

const USERNAME = inputItem('pmh1', 'Username', { value: 'kiroween_test' });
const NOTICE: RawElement = {
  ref: 'pmh-blk-0',
  source: 'text',
  tag: 'p',
  text: 'By signing up, you agree to the Terms of Service and Privacy Policy',
  match: 'consentNotice',
  facts: visibleFacts(),
} as RawElement;

/** X-like page: username filled, "Next" under a terms notice; Next moves on to a done page. */
function xPage(items: Interactable[] = [USERNAME, buttonItem('pmh2', 'Next')]) {
  return fakeSandbox({
    url: 'https://x.com/i/flow/signup',
    interactables: items,
    raw: [NOTICE],
    effects: {
      'click:pmh2': (s) => {
        s.url = 'https://x.com/home';
        s.items = [];
        s.raw = [];
      },
    },
  });
}

function withAutoLog() {
  const auto: unknown[][] = [];
  return {
    auto,
    extend: (logger: DecisionLogger): DecisionLogger => ({
      ...logger,
      consentAutoAccepted: async (...args: unknown[]) => {
        auto.push(args);
      },
    }),
  };
}

describe('consent gate with autoConsent', () => {
  it('off (default): the planned Next under a terms notice is not clicked; the node pauses', async () => {
    const fake = xPage();
    const { agent } = makeAgent({ planner: [{ actions: [{ kind: 'click', ref: 'pmh2' }] }] });
    const outcome = await agent.drive(
      fake.sandbox,
      brandProfile(),
      { ...DRIVE_EXTRA, serviceName: 'X' },
      3,
    );
    expect(outcome.status).toBe('consentRequired');
    expect(fake.actions.filter((a) => a.ref === 'pmh2')).toEqual([]);
  });

  it('autoConsent: false behaves like the default', async () => {
    const fake = xPage();
    const { agent } = makeAgent({ planner: [{ actions: [{ kind: 'click', ref: 'pmh2' }] }] });
    const outcome = await agent.drive(
      fake.sandbox,
      brandProfile(),
      { ...DRIVE_EXTRA, serviceName: 'X', autoConsent: false },
      3,
    );
    expect(outcome.status).toBe('consentRequired');
    expect(fake.actions).toEqual([]);
  });

  it('on: the consent click runs, is logged and announced, and the drive does not pause', async () => {
    const fake = xPage();
    const { auto, extend } = withAutoLog();
    const base = makeAgent();
    const { agent, said, llm } = makeAgent({
      planner: (call) =>
        call.index === 0
          ? { actions: [{ kind: 'click', ref: 'pmh2' }] }
          : { actions: [], done: true },
      options: { decisionLogger: extend(base.logger) },
    });
    const outcome = await agent.drive(
      fake.sandbox,
      brandProfile(),
      { ...DRIVE_EXTRA, serviceName: 'X', autoConsent: true },
      3,
    );

    expect(outcome.status).not.toBe('consentRequired');
    expect(fake.actions).toContainEqual({ kind: 'click', ref: 'pmh2' });
    expect(auto).toHaveLength(1);
    expect(auto[0]![1]).toMatchObject({
      label: 'Next',
      kind: 'button',
      pageKey: 'https://x.com/i/flow/signup',
    });
    expect(said).toContain(autoConsentChatText('X', 'Next', 'button'));
    expect(said.join('\n')).toContain("Accepted X's Terms of Service on your behalf");
    // The planner is told about the standing permission.
    expect(llm.plannerCalls[0]!.input?.autoConsent).toBe(true);
  });

  it('on: a terms checkbox is ticked on every consent page of the drive (standing, not one-shot)', async () => {
    const fake = fakeSandbox({
      url: 'https://example.test/signup',
      interactables: [
        inputItem('pmh3', 'I agree to the Terms', { inputType: 'checkbox' }),
        buttonItem('pmh2', 'Sign up'),
      ],
      effects: {
        'click:pmh3': (s) => {
          s.items = [buttonItem('pmh2', 'Sign up')];
        },
        'click:pmh2': (s) => {
          s.url = 'https://example.test/step2';
          s.items = [buttonItem('pmh4', 'Agree and join')];
        },
        'click:pmh4': (s) => {
          s.url = 'https://example.test/home';
          s.items = [];
        },
      },
    });
    const { auto, extend } = withAutoLog();
    const base = makeAgent();
    const steps = [
      { actions: [{ kind: 'click' as const, ref: 'pmh3' }] },
      { actions: [{ kind: 'click' as const, ref: 'pmh2' }] },
      { actions: [{ kind: 'click' as const, ref: 'pmh4' }] },
      { actions: [], done: true },
    ];
    const { agent } = makeAgent({
      planner: steps,
      options: { decisionLogger: extend(base.logger) },
    });
    const outcome = await agent.drive(
      fake.sandbox,
      brandProfile(),
      { ...DRIVE_EXTRA, autoConsent: true },
      6,
    );

    expect(outcome.status).not.toBe('consentRequired');
    expect(fake.actions.map((a) => a.ref)).toEqual(['pmh3', 'pmh2', 'pmh4']);
    expect(auto.map((a) => (a[1] as { label: string }).label)).toEqual([
      'I agree to the Terms',
      'Sign up',
      'Agree and join',
    ]);
  });

  it('on + goal=login: a create-account control is still never clicked', async () => {
    const fake = fakeSandbox({
      interactables: [
        inputItem('pmh1', 'Email', { value: 'me@example.test' }),
        buttonItem('pmh2', 'Create account'),
      ],
    });
    const { agent } = makeAgent({ planner: [{ actions: [{ kind: 'click', ref: 'pmh2' }] }] });
    const outcome = await agent.drive(
      fake.sandbox,
      brandProfile(),
      { ...DRIVE_EXTRA, username: 'me@example.test', goal: 'login', autoConsent: true },
      3,
    );
    expect(fake.actions.filter((a) => a.ref === 'pmh2')).toEqual([]);
    expect(outcome.status).toBe('consentRequired');
  });

  it('on: the generated password is still the only secret typed (not logged in clear)', async () => {
    const fake = xPage([
      inputItem('pmh5', 'Password', { inputType: 'password' }),
      buttonItem('pmh2', 'Next'),
    ]);
    const { agent, records } = makeAgent({
      planner: (call) =>
        call.index === 0
          ? { actions: [{ kind: 'fill', ref: 'pmh5', value: DRIVE_EXTRA.password }] }
          : call.index === 1
            ? { actions: [{ kind: 'click', ref: 'pmh2' }] }
            : { actions: [], done: true },
    });
    await agent.drive(
      fake.sandbox,
      brandProfile(),
      { ...DRIVE_EXTRA, serviceName: 'X', autoConsent: true },
      4,
    );
    expect(fake.actions).toEqual([
      { kind: 'fill', ref: 'pmh5', value: DRIVE_EXTRA.password },
      { kind: 'click', ref: 'pmh2' },
    ]);
    expect(JSON.stringify(records)).not.toContain(DRIVE_EXTRA.password);
  });
});

describe('planner prompt / input with autoConsent', () => {
  it('input carries autoConsent only when on', () => {
    const env = {
      url: 'u',
      title: 't',
      interactables: { url: 'u', title: 't', items: [] },
      visibility: new Map(),
      blockerCandidates: [],
    } as never;
    const on = JSON.parse(
      buildPlannerUserText({
        env,
        facts: {},
        ladderStep: 'click',
        goal: 'register',
        autoConsent: true,
      }),
    );
    const off = JSON.parse(
      buildPlannerUserText({ env, facts: {}, ladderStep: 'click', goal: 'register' }),
    );
    expect(on.autoConsent).toBe(true);
    expect('autoConsent' in off).toBe(false);
  });

  it('prompt explains autoConsent and never tells the model to stop at consent', () => {
    expect(PLANNER_SYSTEM_PROMPT).toContain('"autoConsent": true');
    expect(PLANNER_SYSTEM_PROMPT).toContain('never stop or wait because of them');
  });
});
