import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { SandboxManager } from '../../sandbox/manager.js';
import { analyzeEnvironment } from './analysis.js';
import {
  CAPTCHA_CHALLENGE_SRC,
  DRIVE_EXTRA,
  FAKE_SCREENSHOT,
  brandProfile,
  buttonItem,
  fakeSandbox,
  inputItem,
  makeAgent,
  rawBadgeIframe,
  rawHiddenText,
  rawIframe,
  type LlmCall,
  type PlannerStep,
} from './pipeline.testkit.js';

const EMAIL = 'me@example.test';

/** Planner: fill the email field on the first call, then report done. */
function fillEmailThenDone(call: LlmCall): PlannerStep {
  if (call.index === 0) {
    const email = call.input?.elements.find((e) => /email/i.test(e.label) && e.kind === 'input');
    return {
      actions: [{ kind: 'fill', ref: email!.ref, value: EMAIL }],
      say: 'Filling in your email.',
    };
  }
  return { actions: [], done: true };
}

/**
 * Planner for a stalled page: scrolls (changes nothing) every turn and claims
 * the first candidate it is offered (unless it was just rejected).
 */
function stallAndClaim(type: 'captcha'): (call: LlmCall) => PlannerStep {
  return (call) => {
    const cand = call.input?.blockerCandidates[0];
    if (cand && !call.input?.previousBlockerRejected) {
      return {
        actions: [{ kind: 'scroll', dy: 50 }],
        blockerClaim: { type, evidenceRef: cand.evidenceRef },
      };
    }
    return { actions: [{ kind: 'scroll', dy: 50 }] };
  };
}

// ---------------------------------------------------------------------------
// Unit level (fake sandbox): runs without Chrome
// ---------------------------------------------------------------------------

describe('regression: Reddit-like negative fixture (fake sandbox)', () => {
  const build = () =>
    fakeSandbox({
      title: 'Sign up — reCAPTCHA protected',
      interactables: [
        buttonItem('pmh1', 'Continue with Phone'),
        buttonItem('pmh2', 'Continue with Google'),
        buttonItem('pmh3', 'Continue with Apple'),
        inputItem('pmh4', 'Email', { inputType: 'email' }),
        buttonItem('pmh5', 'Continue', { disabled: true }),
      ],
      raw: [rawBadgeIframe(), rawHiddenText()],
    });

  it('fills the email, never verifies, never hands off, sees no blocker candidates', async () => {
    const fake = build();
    const { agent, llm, records } = makeAgent({ planner: fillEmailThenDone });
    const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, 6);

    expect(outcome.status).not.toBe('handoff');
    expect(outcome).toMatchObject({ status: 'completed', completion: 'formDone' });
    expect(llm.verifierCount).toBe(0);
    expect(fake.value('pmh4')).toBe(EMAIL);
    for (const c of llm.plannerCalls) expect(c.input!.blockerCandidates).toEqual([]);
    expect(
      records.some((r) => r.event === 'handoffRequested' || r.event === 'blockerClaimed'),
    ).toBe(false);
  });

  it('a claim on the hidden badge cannot be made: it is dropped before verification', async () => {
    const fake = build();
    const { agent, llm } = makeAgent({
      planner: (call) =>
        call.index < 7
          ? {
              actions: [{ kind: 'scroll', dy: 10 }],
              blockerClaim: { type: 'captcha', evidenceRef: 'pmh-blk-badge' },
            }
          : { actions: [], done: true },
    });
    const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, 10);
    expect(outcome.status).not.toBe('handoff');
    expect(llm.verifierCount).toBe(0);
  });
});

describe('regression: visible captcha positive fixture (fake sandbox)', () => {
  const build = () =>
    fakeSandbox({
      interactables: [inputItem('pmh1', 'Email', { inputType: 'email', value: EMAIL })],
      raw: [rawIframe('pmh-blk-0', CAPTCHA_CHALLENGE_SRC)],
    });

  it('verifier confirmed: one verification in the first turn, then a captcha hand-off with the screenshot', async () => {
    const fake = build();
    const { agent, llm, records } = makeAgent({
      planner: stallAndClaim('captcha'),
      verifier: [{ verdict: 'confirmed', type: 'captcha' }],
    });
    const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, 12);

    expect(llm.verifierCount).toBe(1);
    // Handed off in the turn the CAPTCHA is visible: no planner call, no action.
    expect(llm.plannerCount).toBe(0);
    expect(fake.actions).toEqual([]);
    expect(outcome.status).toBe('handoff');
    if (outcome.status !== 'handoff') return;
    expect(outcome.blockerType).toBe('captcha');
    expect(outcome.message.blockerType).toBe('captcha');
    expect(outcome.message.screenshotBase64).toBe(FAKE_SCREENSHOT);
    expect(llm.verifierCalls[0]!.text).toContain('pmh-blk-0');
    expect(llm.verifierCalls[0]!.hasImage).toBe(true);
    // Ordering: claim, verification, hand-off.
    const events = records
      .map((r) => r.event)
      .filter((e) => e !== 'plannerDecision' && e !== 'ladderAdvanced');
    expect(events).toEqual(['blockerClaimed', 'verificationCompleted', 'handoffRequested']);
    expect(agent.getLastHandoff()).toEqual({ blockerType: 'captcha', evidenceRef: 'pmh-blk-0' });
  });

  it('a claim before the ladder is exhausted is verified right away', async () => {
    // Ladder at step 0 (turn 0), the Planner would claim the candidate: the
    // Verification Pass runs in this very turn, not after 5 stalled turns.
    const fake = build();
    const { agent, llm, records } = makeAgent({
      planner: stallAndClaim('captcha'),
      verifier: [{ verdict: 'confirmed', type: 'captcha' }],
    });
    const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, 6);
    expect(outcome.status).toBe('handoff');
    expect(llm.verifierCount).toBe(1);
    expect(llm.calls.map((c) => c.kind)).toEqual(['verifier']);
    expect(records.some((r) => r.event === 'ladderAdvanced')).toBe(false);
    expect(fake.actions).toEqual([]);
  });

  it('verifier not_confirmed: no hand-off, the same-turn planner input carries previousBlockerRejected, and no re-verification on the same page state', async () => {
    const fake = build();
    const { agent, llm } = makeAgent({
      planner: stallAndClaim('captcha'),
      verifier: [{ verdict: 'not_confirmed', type: 'captcha', reason: 'nothing visible' }],
    });
    const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, 8);

    expect(outcome.status).not.toBe('handoff');
    // Verified once in turn 0; the Planner's later claims on the same page
    // state do not re-verify the rejected candidate.
    expect(llm.verifierCount).toBe(1);
    expect(llm.calls[0]!.kind).toBe('verifier');
    expect(llm.plannerCalls[0]!.input!.previousBlockerRejected).toEqual({
      type: 'captcha',
      reason: 'nothing visible',
    });
    // Only that single planner input carries it.
    expect(llm.plannerCalls[1]?.input?.previousBlockerRejected).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Real Chromium (skipped when no Chrome binary exists)
// ---------------------------------------------------------------------------

const CHROME = process.env.AGENT_BROWSER_PATH ?? '/run/current-system/sw/bin/google-chrome';
const hasChrome = existsSync(CHROME);

const REDDIT_HTML = `<!doctype html><html><head><title>Sign up — reCAPTCHA protected</title></head>
<body style="margin:0;padding:20px;font-family:sans-serif">
  <h1>Sign up</h1>
  <button>Continue with Phone</button><br><br>
  <button>Continue with Google</button><br><br>
  <button>Continue with Apple</button><br><br>
  <input type="email" name="email" aria-label="Email" placeholder="Email">
  <br><br>
  <button disabled>Continue</button>
  <div aria-hidden="true">captcha required</div>
  <div class="grecaptcha-badge" style="position:fixed;bottom:14px;right:-9999px;width:256px;height:60px">
    <iframe src="about:blank#recaptcha/api2/anchor" title="reCAPTCHA" style="width:256px;height:60px"></iframe>
  </div>
</body></html>`;

const CAPTCHA_HTML = `<!doctype html><html><head><title>Sign up</title></head>
<body style="margin:0;padding:10px;font-family:sans-serif;overflow:hidden">
  <input type="email" name="email" aria-label="Email" placeholder="Email" value="${EMAIL}">
  <iframe src="https://www.google.com/recaptcha/api2/bframe" style="width:300px;height:400px;display:block"></iframe>
</body></html>`;

describe.skipIf(!hasChrome)('regression: real Chromium', () => {
  let dir: string | undefined;
  let manager: SandboxManager | undefined;

  async function open(html: string) {
    dir = await mkdtemp(join(tmpdir(), 'pmh-regr-'));
    manager = new SandboxManager({
      headed: true,
      dataDir: dir,
      browserPath: CHROME,
      disableXvfb: true,
    });
    const sandbox = await manager.getOrCreate('regression' as never);
    await sandbox.getPage()!.setContent(html);
    return sandbox;
  }

  afterAll(async () => {
    await manager?.dispose();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('Reddit-like page: no blocker candidates, no verification, no hand-off, email filled', async () => {
    const sandbox = await open(REDDIT_HTML);
    const env = await analyzeEnvironment(sandbox, { vision: false });
    expect(env.title).toContain('reCAPTCHA');
    expect(env.blockerCandidates).toEqual([]);

    const { agent, llm } = makeAgent({ planner: fillEmailThenDone });
    const outcome = await agent.drive(sandbox, brandProfile(), DRIVE_EXTRA, 5);

    expect(outcome.status).not.toBe('handoff');
    expect(llm.verifierCount).toBe(0);
    expect(await sandbox.getPage()!.inputValue('input[name="email"]')).toBe(EMAIL);
    await manager!.dispose();
    manager = undefined;
  }, 120_000);

  it('visible captcha iframe: candidate found; confirmed -> hand-off; not_confirmed -> rejection fed back', async () => {
    const sandbox = await open(CAPTCHA_HTML);
    const env = await analyzeEnvironment(sandbox, { vision: false });
    expect(env.blockerCandidates).toHaveLength(1);
    expect(env.blockerCandidates[0]!.type).toBe('captcha');

    // Confirmed: handed off in the first turn, before any planner call.
    const confirmed = makeAgent({
      planner: stallAndClaim('captcha'),
      verifier: [{ verdict: 'confirmed', type: 'captcha' }],
    });
    const out = await confirmed.agent.drive(sandbox, brandProfile(), DRIVE_EXTRA, 12);
    expect(confirmed.llm.verifierCount).toBe(1);
    expect(confirmed.llm.plannerCount).toBe(0);
    expect(out.status).toBe('handoff');
    if (out.status === 'handoff') {
      expect(out.blockerType).toBe('captcha');
      expect(out.message.screenshotBase64).toBeTruthy();
    }

    // not_confirmed: no hand-off, the rejection goes to the same turn's
    // planner input, and the candidate is not re-verified on this page state.
    const rejected = makeAgent({
      planner: stallAndClaim('captcha'),
      verifier: [{ verdict: 'not_confirmed', type: 'captcha', reason: 'not visible' }],
    });
    const out2 = await rejected.agent.drive(sandbox, brandProfile(), DRIVE_EXTRA, 8);
    expect(out2.status).not.toBe('handoff');
    expect(rejected.llm.verifierCount).toBe(1);
    expect(rejected.llm.calls[0]!.kind).toBe('verifier');
    expect(rejected.llm.plannerCalls[0]!.input!.previousBlockerRejected).toMatchObject({
      type: 'captcha',
    });
    expect(rejected.llm.plannerCalls[1]?.input?.previousBlockerRejected).toBeUndefined();
  }, 240_000);
});
