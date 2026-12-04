/**
 * Email verification codes are the agent's own job: the planner signals
 * `emailCodeRequest`, the pipeline returns `emailCodeNeeded` (never loops or
 * hands off), and with `emailCode` in the facts the planner types it.
 * SMS/phone codes stay with the user.
 */
import { describe, expect, it } from 'vitest';
import type { RawElement } from './analysis.js';
import { isEmailCodeContext, isPhoneCodeContext } from './pipeline.js';
import { PLANNER_SYSTEM_PROMPT, parsePlannerOutput } from './planner.js';
import {
  DRIVE_EXTRA,
  brandProfile,
  buttonItem,
  fakeSandbox,
  inputItem,
  makeAgent,
  visibleFacts,
} from './pipeline.testkit.js';

const EMAIL = DRIVE_EXTRA.email;
const codeInput = (): RawElement => ({
  ref: 'pmh-blk-0',
  source: 'input',
  tag: 'input',
  inputType: 'text',
  descriptor: 'one-time-code confirmation code',
  facts: visibleFacts(),
});

describe('parsePlannerOutput: emailCodeRequest', () => {
  it('parses a full request', () => {
    const out = parsePlannerOutput(
      '{"actions":[],"emailCodeRequest":{"service":"Instagram","sentTo":"k***t@gmail.com","kind":"code"}}',
      [],
    );
    expect(out?.emailCodeRequest).toEqual({
      service: 'Instagram',
      sentTo: 'k***t@gmail.com',
      kind: 'code',
    });
  });

  it('defaults kind to code, keeps link, drops empty fields', () => {
    expect(
      parsePlannerOutput('{"actions":[],"emailCodeRequest":{}}', [])?.emailCodeRequest,
    ).toEqual({ kind: 'code' });
    expect(
      parsePlannerOutput('{"actions":[],"emailCodeRequest":{"kind":"link","service":"  "}}', [])
        ?.emailCodeRequest,
    ).toEqual({ kind: 'link' });
  });

  it('is absent when not given or malformed', () => {
    expect(parsePlannerOutput('{"actions":[]}', [])?.emailCodeRequest).toBeUndefined();
    expect(
      parsePlannerOutput('{"actions":[],"emailCodeRequest":"yes"}', [])?.emailCodeRequest,
    ).toBeUndefined();
    expect(
      parsePlannerOutput('{"actions":[],"emailCodeRequest":[1]}', [])?.emailCodeRequest,
    ).toBeUndefined();
  });

  it('prompt describes the role and the email-code rule', () => {
    expect(PLANNER_SYSTEM_PROMPT).toContain('YOUR ROLE');
    expect(PLANNER_SYSTEM_PROMPT).toContain('emailCodeRequest');
    expect(PLANNER_SYSTEM_PROMPT).toContain('NEVER wait for it');
    expect(PLANNER_SYSTEM_PROMPT).toContain('facts.emailCode');
  });
});

describe('email / phone code context', () => {
  it('address or email wording -> email; SMS/phone -> phone', () => {
    expect(isEmailCodeContext(`Enter the confirmation code we sent to ${EMAIL}`, EMAIL)).toBe(true);
    expect(isEmailCodeContext('Check your email for a code', EMAIL)).toBe(true);
    expect(isEmailCodeContext('We texted a code to your phone', EMAIL)).toBe(false);
    expect(isPhoneCodeContext('Enter the code we sent by SMS to +38 068', EMAIL)).toBe(true);
    expect(isPhoneCodeContext(`Enter the code we sent to ${EMAIL}`, EMAIL)).toBe(false);
    expect(isEmailCodeContext('Enter the code', EMAIL)).toBe(false);
  });
});

describe('DecisionPipelineAgent: email codes', () => {
  it('planner emailCodeRequest -> emailCodeNeeded at once (no ladder loop, no hand-off)', async () => {
    const fake = fakeSandbox({
      url: 'https://www.instagram.com/accounts/emailsignup/',
      interactables: [inputItem('pmh1', 'Confirmation code'), buttonItem('pmh2', 'Next')],
      text: `Enter the confirmation code we sent to ${EMAIL}`,
    });
    const { agent, llm, records } = makeAgent({
      planner: [
        {
          actions: [],
          emailCodeRequest: { kind: 'code', service: 'Instagram' },
          note: 'code sent',
        },
      ],
    });

    const out = await agent.drive(fake.sandbox, brandProfile(), {
      ...DRIVE_EXTRA,
      serviceName: 'Instagram',
    });

    expect(out).toMatchObject({
      status: 'emailCodeNeeded',
      request: { kind: 'code', service: 'Instagram', sentTo: EMAIL },
    });
    expect(llm.plannerCount).toBe(1);
    expect(llm.verifierCount).toBe(0);
    expect(records.filter((r) => r.event === 'ladderAdvanced')).toHaveLength(0);
    expect(fake.actions).toHaveLength(0);
  });

  it('planner only "waiting for email verification" on a code-sent page -> emailCodeNeeded, not 8 turns of waiting', async () => {
    const fake = fakeSandbox({
      url: 'https://www.instagram.com/accounts/emailsignup/',
      interactables: [buttonItem('pmh9', 'Next')],
      text: `Enter the confirmation code we sent to ${EMAIL}. Resend code.`,
    });
    const { agent, llm } = makeAgent({
      planner: [{ actions: [], note: 'Waiting for email verification.' }],
    });

    const out = await agent.drive(fake.sandbox, brandProfile(), {
      ...DRIVE_EXTRA,
      serviceName: 'Instagram',
    });

    expect(out.status).toBe('emailCodeNeeded');
    expect(llm.plannerCount).toBe(1);
  });

  it('a visible code input with an email context asks the mailbox before the verifier/handoff', async () => {
    const fake = fakeSandbox({
      interactables: [inputItem('pmh1', 'Code'), buttonItem('pmh2', 'Confirm')],
      raw: [codeInput()],
      text: `We sent a code to ${EMAIL}`,
    });
    const { agent, llm } = makeAgent({ verifier: [{ verdict: 'confirmed', type: 'code' }] });

    const out = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA);

    expect(out.status).toBe('emailCodeNeeded');
    expect(llm.verifierCount).toBe(0);
    expect(llm.plannerCount).toBe(0);
  });

  it('an SMS code input stays a verified hand-off to the user', async () => {
    const fake = fakeSandbox({
      interactables: [inputItem('pmh1', 'Code')],
      raw: [codeInput()],
      text: 'Enter the 6-digit code we sent by SMS to your phone',
    });
    const { agent } = makeAgent({
      verifier: [{ verdict: 'confirmed', type: 'code', whatIsVisible: 'an SMS code' }],
    });

    const out = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA);

    expect(out.status).toBe('handoff');
    if (out.status === 'handoff') expect(out.blockerType).toBe('code');
  });

  it('with facts.emailCode the planner fills and submits it; the code is masked in the log', async () => {
    const fake = fakeSandbox({
      interactables: [inputItem('pmh1', 'Confirmation code'), buttonItem('pmh2', 'Next')],
      raw: [codeInput()],
      text: `Enter the confirmation code we sent to ${EMAIL}`,
      effects: {
        'click:pmh2': (s) => {
          s.items = [];
          s.raw = [];
          s.url = 'https://www.instagram.com/';
        },
      },
    });
    const { agent, llm, records, progress } = makeAgent({
      verifier: [{ verdict: 'confirmed', type: 'code' }],
      planner: (call) =>
        call.index === 0
          ? { actions: [{ kind: 'fill', ref: 'pmh1', value: call.input!.facts.emailCode! }] }
          : call.index === 1
            ? { actions: [{ kind: 'click', ref: 'pmh2' }] }
            : { actions: [], done: true },
    });

    const out = await agent.drive(fake.sandbox, brandProfile(), {
      ...DRIVE_EXTRA,
      emailCode: '482913',
    });

    expect(llm.plannerCalls[0]!.input!.facts.emailCode).toBe('482913');
    expect(llm.verifierCount).toBe(0); // no hand-off attempt on the code we already have
    expect(fake.actions).toEqual([
      { kind: 'fill', ref: 'pmh1', value: '482913' },
      { kind: 'click', ref: 'pmh2' },
    ]);
    expect(out).toMatchObject({ status: 'completed', completion: 'formDone' });
    const logged = JSON.stringify(records.filter((r) => r.event === 'plannerDecision'));
    expect(logged).not.toContain('482913');
    expect(logged).toContain('48****');
    expect(progress.join('\n')).not.toContain('482913');
  });

  it('a rejected code (planner asks again after typing it) is flagged previousCodeRejected', async () => {
    const fake = fakeSandbox({
      interactables: [inputItem('pmh1', 'Confirmation code'), buttonItem('pmh2', 'Next')],
      text: `That code isn't valid. We sent a new code to ${EMAIL}`,
    });
    const { agent } = makeAgent({
      planner: [
        { actions: [{ kind: 'fill', ref: 'pmh1', value: '111111' }] },
        { actions: [], emailCodeRequest: { kind: 'code' } },
      ],
    });

    const out = await agent.drive(fake.sandbox, brandProfile(), {
      ...DRIVE_EXTRA,
      emailCode: '111111',
    });

    expect(out).toMatchObject({ status: 'emailCodeNeeded', previousCodeRejected: true });
  });

  it('brand goal never asks the mailbox', async () => {
    const fake = fakeSandbox({
      interactables: [buttonItem('pmh2', 'Save')],
      text: `We sent a code to ${EMAIL}`,
    });
    const { agent } = makeAgent({
      planner: [{ actions: [], emailCodeRequest: { kind: 'code' }, done: true }],
    });
    const out = await agent.drive(fake.sandbox, brandProfile(), {
      ...DRIVE_EXTRA,
      goal: 'brand',
      brand: { description: 'd', links: [] },
    });
    expect(out.status).toBe('completed');
  });
});
