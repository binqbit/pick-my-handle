import type { BrandProfile } from '@pmh/core';
import type { BrowserSandbox, FormActionCmd, InteractableSnapshot } from '../../sandbox/browserSandbox.js';
import { analyzeEnvironment } from './analysis.js';
import type { DecisionLogger, LadderAdvanceCause } from './decisionLog.js';
import { consumeGrant, grants, isConsentAction } from './consent.js';
import { buildConsentRequest, buildCredentialsRequest, buildHandoff } from './handoff.js';
import {
  advance,
  currentStep,
  initLadder,
  isExhausted,
  pickAnotherOption,
  recordAttempt,
  restart,
  wouldRepeatFailedAction,
  type LadderState,
} from './ladder.js';
import { createOpenAiLlmClient } from './llmClient.js';
import { isPlannerFailure, planTurn } from './planner.js';
import {
  PLATFORM_CHALLENGE_TYPES,
  type BlockerCandidate,
  type BlockerType,
  type ConsentGrant,
  type DecisionPipelineOutcome,
  type EnvironmentSnapshot,
  type LlmClient,
  type PlannerOutput,
  type RateLimitSignal,
  type VerifierResult,
} from './types.js';
import { runVerificationPass } from './verifier.js';
import { isSubmitLabel } from '../../sandbox/submitGuard.js';

export interface DecisionPipelineOptions {
  openAiApiKey: string | null;
  openAiModel: string;
  /** Reasoning depth (low|medium|high). Default high. */
  reasoningEffort?: string;
  /** Attach a viewport screenshot to each planning call. Default true. */
  vision?: boolean;
  /** Technical progress line, shown as the node "detail" on the card. */
  onProgress?: (line: string) => void;
  /** Return true to make the agent stop acting ASAP (user pressed Stop). */
  shouldStop?: () => boolean;
  /** A human, first-person message for the CHAT. */
  onSay?: (message: string) => void;
  /** Test seam: LLM client for Planner and Verifier. Default: OpenAI when a key exists. */
  llm?: LlmClient;
  /** Test seam: Decision_Log writer. Default: no-op. */
  decisionLogger?: DecisionLogger;
  /** Test seam: delay function (the ladder's wait step and waits after a failed capture/plan). */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Form-submit guard (Req 5.11, 5.12). Asked right before a click on a submit
   * control (Next / Continue / Create …); `false` skips that click. After an
   * allowed submit the observed page outcome is reported with `resolve`.
   */
  submitGate?: SubmitGate;
}

export interface SubmitGate {
  /**
   * `allowed`: go ahead. `wait`: an earlier submit still awaits its result, skip
   * the click. `blocked`: the earlier result is undetermined; stop and let the
   * user confirm (never re-submit automatically).
   */
  allow(): 'allowed' | 'wait' | 'blocked';
  resolve(outcome: 'accepted' | 'rejected'): void;
}

/** Note on the `stopped` outcome when the drive halts for the user's submit confirmation. */
export const SUBMIT_UNKNOWN_NOTE = 'submit outcome unknown';

export interface DriveExtra {
  username?: string;
  email?: string;
  password: string;
  serviceName?: string;
  resuming?: boolean;
  /** Override goal: sign in instead of registering. */
  goal?: 'login' | 'register';
  /** A one-shot free-text instruction from the user's chat. */
  hint?: string;
  /** Id used in the Decision_Log. Defaults to the service name. */
  nodeId?: string;
  /**
   * The blocker of the previous hand-off (type + evidenceRef). Optional: when
   * omitted, the agent instance's own last hand-off (see `getLastHandoff`) is used.
   */
  resumeFrom?: { blockerType: BlockerType; evidenceRef: string };
  /** One-shot user permission for a specific consent step (see consent gate). */
  consentGrant?: ConsentGrant;
}

const NOOP_LOGGER: DecisionLogger = {
  plannerDecision: async () => {},
  blockerClaimed: async () => {},
  verificationCompleted: async () => {},
  handoffRequested: async () => {},
  ladderAdvanced: async () => {},
};

/** Labels of sign-in providers the agent should not prefer over email. */
const PROVIDER_LABEL = /google|apple|phone|facebook|github|microsoft|twitter/i;

/** Order in which visible human-step candidates are verified: platform challenges first. */
const HUMAN_STEP_ORDER: readonly BlockerType[] = [
  ...PLATFORM_CHALLENGE_TYPES,
  'code',
  'phone',
  'deviceVerification',
  'payment',
];

/**
 * The agent's decision pipeline.
 *
 * Per turn: analyse the environment, hand any visible human step to the user,
 * fill DOB deterministically, ask the Planner for actions under the current
 * Strategy Ladder step, apply them, re-analyse, and update the ladder.
 *
 * Human steps (CAPTCHA and other platform challenges, code, phone, device
 * verification, payment) belong to the user. The agent never tries to solve
 * or work around them. A visible candidate goes to the Verification Pass in
 * the turn it appears, before DOB and the Planner (platform challenges first),
 * and a `confirmed` verdict hands off right away without any Strategy_Ladder
 * step. A Planner blockerClaim is verified right away too, whatever the ladder
 * state. At most one Verification Pass runs per turn. A `not_confirmed`
 * element is not re-verified on the same page state and the turn goes on as
 * usual (the rejection is fed to the Planner).
 *
 * The Strategy_Ladder only handles stalls without a human step and never
 * stands in front of a hand-off. Hand-offs come only from `handOff` below,
 * after a fresh `confirmed` verdict in the same `drive()` call, which also
 * satisfies the resume rule (Req 5.9): a blocker still visible after resume is
 * re-verified before another hand-off.
 *
 * Resume state: the instance remembers its last hand-off (`getLastHandoff`),
 * and callers that build a new agent per drive pass it as `extra.resumeFrom`.
 */
export class DecisionPipelineAgent {
  private readonly llm: LlmClient | undefined;
  private readonly logger: DecisionLogger;
  private readonly sleep: (ms: number) => Promise<void>;
  private lastSaid = '';
  private lastHandoff: { blockerType: BlockerType; evidenceRef: string } | undefined;
  private readonly dobTries = new Map<string, number>();

  constructor(private readonly opts: DecisionPipelineOptions) {
    const key = (opts.openAiApiKey ?? '').trim();
    this.llm = opts.llm ?? (key ? createOpenAiLlmClient(key, opts.openAiModel) : undefined);
    this.logger = opts.decisionLogger ?? NOOP_LOGGER;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** The blocker of the most recent hand-off from this instance, if any. */
  getLastHandoff(): { blockerType: BlockerType; evidenceRef: string } | undefined {
    return this.lastHandoff;
  }

  private report(line: string): void {
    this.opts.onProgress?.(line);
  }

  private say(message: string): void {
    const m = message.trim();
    if (!m || m === this.lastSaid) return;
    this.lastSaid = m;
    this.opts.onSay?.(m);
  }

  private async logSafe(p: Promise<void>): Promise<void> {
    try {
      await p;
    } catch (e) {
      console.warn('[decision-log] write failed:', e instanceof Error ? e.message : e);
    }
  }

  /** A click on a button whose label sends the form (Next / Continue / Create …). */
  private isSubmitClick(env: EnvironmentSnapshot, action: FormActionCmd): boolean {
    const item = env.interactables.items.find((it) => it.ref === action.ref);
    return !!item && item.kind === 'button' && isSubmitLabel(item.label);
  }

  private visionOn(): boolean {
    return this.opts.vision !== false;
  }

  private async freshScreenshot(sandbox: BrowserSandbox): Promise<string | null> {
    if (!this.visionOn()) return null;
    try {
      return await sandbox.screenshotBase64();
    } catch {
      return null;
    }
  }

  /**
   * Known, non-secret facts the planner may use to fill fields. `username` and
   * `password` are provided per-account; the password is the agent-generated one
   * it's allowed to type.
   */
  private facts(profile: BrandProfile, extra: { username?: string; email?: string; password: string }): Record<string, string> {
    const f: Record<string, string> = {};
    if (extra.username) f.username = extra.username;
    if (extra.email) f.email = extra.email;
    const brand = (profile.brandName ?? '').trim();
    const first = (profile.firstName ?? '').trim();
    f.displayName = brand || first;
    f.firstName = first || brand;
    if (profile.lastName) f.lastName = profile.lastName;
    // Never stall on a birthday: when the profile has none, derive a stable adult
    // date from the per-node password (persisted with the node), so retries and
    // restarts always type the same value.
    const birthDate = /^\d{4}-\d{2}-\d{2}$/.test(profile.birthDate ?? '')
      ? profile.birthDate
      : defaultBirthDate(extra.password);
    if (birthDate) {
      const [y, m, d] = birthDate.split('-');
      f.birthYear = y ?? '';
      f.birthMonth = m ?? '';
      f.birthDay = d ?? '';
      f.birthDateIso = birthDate;
      // Also provide the month NAME — many dropdowns show "July", not "07".
      const mi = Number(m) - 1;
      if (mi >= 0 && mi < 12) f.birthMonthName = MONTH_NAMES[mi]!;
    }
    // No phone fact: a phone number (and its SMS code) is the user's step.
    // Gender: user's choice, else neutral default.
    f.gender = profile.gender ?? 'other';
    if (profile.shortDescription) f.bio = profile.shortDescription;
    f.password = extra.password;
    return f;
  }

  /**
   * Fill date-of-birth fields directly from the known facts — month, day, year
   * (handles native inputs, custom dropdowns, and segmented fields). The LLM is
   * NOT allowed to choose date values (it tended to transcribe the current date
   * instead of the user's DOB). Returns true if it set at least one empty DOB
   * field this pass. Never overwrites a field that already has a value.
   */
  private async fillDobDeterministically(
    sandbox: BrowserSandbox,
    snap: InteractableSnapshot,
    facts: Record<string, string>,
  ): Promise<boolean> {
    if (!facts.birthYear || !facts.birthDay || !facts.birthMonth) return false;
    let changed = false;

    for (const it of snap.items) {
      if (it.kind === 'button' || it.disabled) continue;
      if ((it.value ?? '').trim()) continue; // already set
      const value = dobValueFor(it, facts);
      if (!value) continue;
      // Bounded retries per field: if a widget ignores us, leave it to the
      // planner instead of looping on it forever.
      const tries = this.dobTries.get(it.ref) ?? 0;
      if (tries >= 2) continue;
      this.dobTries.set(it.ref, tries + 1);

      const action = it.kind === 'select' ? ('select' as const) : ('fill' as const);
      const res = await sandbox.applyFormAction({ kind: action, ref: it.ref, value });
      if (res.ok) changed = true;
    }
    return changed;
  }

  /**
   * Run one Verification Pass on a candidate. A `confirmed` verdict returns the
   * hand-off outcome (the ONLY hand-off path); otherwise returns the verdict.
   */
  private async verifyAndHandOff(
    sandbox: BrowserSandbox,
    llm: LlmClient,
    nodeId: string,
    claim: { type: BlockerType; evidenceRef: string },
    candidate: BlockerCandidate,
  ): Promise<{ outcome: DecisionPipelineOutcome } | { rejected: VerifierResult }> {
    await this.logSafe(this.logger.blockerClaimed(nodeId, claim, candidate.facts));
    const shot = await this.freshScreenshot(sandbox);
    const verdict = await runVerificationPass(
      {
        blockerClaim: claim,
        freshScreenshotBase64: shot,
        visibilityFacts: candidate.facts,
        evidenceText: candidate.evidence,
      },
      llm,
    );
    await this.logSafe(this.logger.verificationCompleted(nodeId, verdict));
    if (verdict.verdict !== 'confirmed') return { rejected: verdict };
    const message = buildHandoff(verdict, shot);
    await this.logSafe(this.logger.handoffRequested(nodeId, verdict.type, message.chatText));
    this.lastHandoff = { blockerType: verdict.type, evidenceRef: claim.evidenceRef };
    this.report(`needs you: ${verdict.type}`);
    this.say(message.chatText);
    return { outcome: { status: 'handoff', blockerType: verdict.type, message } };
  }

  /**
   * Stop the node on a Rate_Limit_Signal. No action is applied and nothing is
   * retried here; the orchestrator records the backoff and does not attempt the
   * node again before `retryAt`.
   */
  private stopForRateLimit(signal: RateLimitSignal, nodeId: string): DecisionPipelineOutcome {
    const minutes = Math.max(1, Math.round(signal.retryAfterMs / 60_000));
    this.report(`rate-limited on ${nodeId}: ${signal.reason}`);
    this.say(
      `The site is rate-limiting sign-ups right now ("${signal.reason}"). I've stopped here and won't retry for about ${minutes} min.`,
    );
    return {
      status: 'rateLimited',
      nodeStatus: signal.nodeStatus,
      reason: signal.reason,
      retryAfterMs: signal.retryAfterMs,
      retryAt: signal.detectedAt + signal.retryAfterMs,
    };
  }

  /** Capture the environment; null when capture still fails after its internal retries. */
  private async analyse(sandbox: BrowserSandbox): Promise<EnvironmentSnapshot | null> {
    try {
      return await analyzeEnvironment(sandbox, { vision: this.visionOn() });
    } catch (e) {
      this.report(`couldn't read the page (${shortError(e instanceof Error ? e.message : String(e))}), retrying`);
      await this.sleep(1_000);
      return null;
    }
  }

  /**
   * The first visible human-step candidate not yet rejected on this page state:
   * platform challenges (captcha, challenge) first, then code, phone, device
   * verification, payment. Candidates are already visibility-gated by analysis,
   * so a Reddit-style false CAPTCHA never reaches this point.
   */
  private pendingHumanStep(
    env: EnvironmentSnapshot,
    rejected: ReadonlySet<string>,
    key: (type: BlockerType, ref: string, sig: string) => string,
  ): BlockerCandidate | undefined {
    const rank = (t: BlockerType) => HUMAN_STEP_ORDER.indexOf(t);
    return [...env.blockerCandidates]
      .filter((c) => !rejected.has(key(c.type, c.evidenceRef, env.pageSignature)))
      .sort((a, b) => rank(a.type) - rank(b.type))[0];
  }

  /**
   * On the `useAnotherOption` step, swap a planner click on a Google/Apple/phone
   * style button for the email option (deterministic; Req 2.3 / 3.2). Also
   * supplies a click when the planner offered none.
   */
  private applyAnotherOption(
    actions: FormActionCmd[],
    env: EnvironmentSnapshot,
    ladder: LadderState,
    done: boolean,
  ): FormActionCmd[] {
    const items = env.interactables.items;
    const pick = pickAnotherOption(items);
    const pickIsEmail = !!pick && /email/i.test(pick.label);
    if (actions.length === 0) {
      if (done || !pick) return actions;
      const c: FormActionCmd = { kind: 'click', ref: pick.ref };
      return wouldRepeatFailedAction(ladder, c) ? actions : [c];
    }
    if (!pickIsEmail) return actions;
    return actions.map((a) => {
      if (a.kind !== 'click' || !a.ref || a.ref === pick.ref) return a;
      const target = items.find((it) => it.ref === a.ref);
      if (target && PROVIDER_LABEL.test(target.label) && !/email/i.test(target.label)) {
        return { kind: 'click', ref: pick.ref };
      }
      return a;
    });
  }

  /**
   * Run the decision loop on the current page until the step is done, a
   * verified blocker / credentials need appears, or the turn budget is spent.
   */
  async drive(
    sandbox: BrowserSandbox,
    profile: BrandProfile,
    extra: DriveExtra,
    maxTurns = 8,
  ): Promise<DecisionPipelineOutcome> {
    const where = extra.serviceName ? ` on ${extra.serviceName}` : '';
    const goal: 'login' | 'register' = extra.goal ?? 'register';
    const nodeId = extra.nodeId ?? extra.serviceName ?? 'node';

    // No key: no analysis, no actions, no hand-off (Req 6).
    if (!(this.opts.openAiApiKey ?? '').trim() || !this.llm) {
      this.report('planning needs an OpenAI API key');
      this.say("I can't plan this step without an OpenAI API key. Please set OPENAI_API_KEY and restart the agent.");
      return { status: 'noKey', setting: 'OPENAI_API_KEY' };
    }
    const llm = this.llm;

    const facts = this.facts(profile, extra);

    // Login with no usable credentials: ask for them instead of guessing.
    if (goal === 'login' && !((facts.username || facts.email) && extra.password)) {
      const message = buildCredentialsRequest({ service: extra.serviceName ?? 'this service' });
      this.report('needs your login credentials');
      this.say(message.chatText);
      return { status: 'credentialsRequest', message };
    }

    if (goal === 'login') this.say(`Signing in${where} with the login you gave me.`);
    else if (extra.resuming) this.say(`Thanks, picking up where we left off${where}.`);
    else this.say(`Starting the signup${where}. I'll fill in what I can and let you know if I need anything.`);

    const resumeFrom = extra.resumeFrom ?? this.lastHandoff;
    let resumeChecked = !extra.resuming || !resumeFrom;
    let ladder: LadderState | undefined;
    let previousBlockerRejected: { type: BlockerType; reason: string } | undefined;
    // Candidates the verifier rejected, keyed `type:evidenceRef:pageSignature`:
    // never re-verified on the same page state (3.7).
    const rejected = new Set<string>();
    const rejectKey = (type: BlockerType, ref: string, sig: string) => `${type}:${ref}:${sig}`;
    // One-shot consent grant from the user ("✓ I did it" on a consent pause).
    // Lives for this drive only; each granted label is performed at most once.
    const grant = extra.consentGrant;
    const consentApplied = new Set<string>();

    const logAdvance = async (from: ReturnType<typeof currentStep>, to: ReturnType<typeof currentStep>, cause: LadderAdvanceCause) => {
      await this.logSafe(this.logger.ladderAdvanced(nodeId, from, to, cause));
    };

    for (let turn = 0; turn < maxTurns; turn++) {
      if (this.opts.shouldStop?.()) {
        this.say('Stopped. Press Continue when you want me to carry on.');
        return { status: 'stopped', note: 'stopped by user' };
      }
      await sandbox.waitReady();

      let env = await this.analyse(sandbox);
      if (!env) continue; // capture failed: waited, retry next turn (never plan on a partial snapshot)

      // Resume: the blocker we handed off may still be on screen. Every hand-off
      // below needs a fresh verification in this call, so just note it.
      if (!resumeChecked) {
        resumeChecked = true;
        const still = env.blockerCandidates.some(
          (c) => c.evidenceRef === resumeFrom!.evidenceRef && c.type === resumeFrom!.blockerType,
        );
        if (still) this.report('the earlier blocker still looks visible; it will be re-verified before asking again');
      }

      // (a)+(c) Human steps: a visible candidate is verified now, before DOB and
      // the Planner, and a confirmed one is handed to the user without any
      // ladder step. Platform challenges come first. At most one Verification
      // Pass per turn. (b) A rate limit stops the node. (f) The consent gate
      // runs on the planned actions below.
      let verifiedThisTurn = false;
      const verifyPending = async (
        candidate: BlockerCandidate | undefined,
        snapshot: EnvironmentSnapshot,
      ): Promise<DecisionPipelineOutcome | undefined> => {
        if (!candidate || verifiedThisTurn) return undefined;
        verifiedThisTurn = true;
        const claim = { type: candidate.type, evidenceRef: candidate.evidenceRef };
        const res = await this.verifyAndHandOff(sandbox, llm, nodeId, claim, candidate);
        if ('outcome' in res) return res.outcome;
        rejected.add(rejectKey(candidate.type, candidate.evidenceRef, snapshot.pageSignature));
        previousBlockerRejected = { type: candidate.type, reason: res.rejected.reason };
        return undefined;
      };

      // (a) Platform challenge first: a human may clear a bot-check, so it is
      // handed off even on a rate-limited page.
      const pending = this.pendingHumanStep(env, rejected, rejectKey);
      const challengeFirst = pending && PLATFORM_CHALLENGE_TYPES.includes(pending.type) ? pending : undefined;
      const handedChallenge = await verifyPending(challengeFirst, env);
      if (handedChallenge) return handedChallenge;

      // (b) Rate limit: stop the node, no actions, no retry until the backoff ends.
      if (env.rateLimit) return this.stopForRateLimit(env.rateLimit, nodeId);

      // (c) Other human steps (code, phone, device verification, payment).
      const handedStep = await verifyPending(challengeFirst ? undefined : pending, env);
      if (handedStep) return handedStep;

      // DOB is filled deterministically (never by the LLM); re-analyse after.
      if (await this.fillDobDeterministically(sandbox, env.interactables, facts)) {
        this.report('filled date of birth');
        this.say('Entered the date of birth.');
        await sandbox.waitReady(3_000);
        const again = await this.analyse(sandbox);
        if (!again) continue;
        env = again;
        if (env.rateLimit) return this.stopForRateLimit(env.rateLimit, nodeId);
      }

      ladder ??= initLadder(env.pageSignature);
      const wasExhausted = isExhausted(ladder);
      const step = currentStep(ladder);

      const plan = await planTurn(
        {
          env,
          facts,
          ladderStep: step,
          goal,
          ...(turn === 0 && extra.hint ? { hint: extra.hint } : {}),
          ...(previousBlockerRejected ? { previousBlockerRejected } : {}),
        },
        llm,
        this.opts.reasoningEffort ? { reasoningEffort: this.opts.reasoningEffort } : {},
      );
      previousBlockerRejected = undefined; // fed into exactly one planner input

      let out: PlannerOutput;
      if (isPlannerFailure(plan)) {
        // Transient failure: no actions, no heuristic guess, no hand-off.
        this.report(`planner unavailable this turn (${shortError(plan.error)})`);
        await this.logSafe(
          this.logger.plannerDecision(turn, nodeId, { actions: [], note: `planner failed: ${plan.error}` }, step, env.url),
        );
        out = { actions: [] };
        await this.sleep(1_500);
      } else {
        out = plan;
        // Never persist the typed password: mask it in the logged copy only.
        const logged: PlannerOutput = {
          ...out,
          actions: out.actions.map((a) =>
            a.value !== undefined && containsPassword(a.value, extra.password) ? { ...a, value: '[redacted]' } : a,
          ),
        };
        await this.logSafe(this.logger.plannerDecision(turn, nodeId, logged, step, env.url));
        if (out.say) this.say(out.say);
      }

      if (out.credentialsRequest) {
        const message = buildCredentialsRequest(out.credentialsRequest);
        this.report('needs your login credentials');
        this.say(message.chatText);
        return { status: 'credentialsRequest', message };
      }

      // Planner blocker claim: verified right away, whatever the ladder state.
      // A claim must point at a known candidate; at most one Verification Pass
      // per turn, and a rejected element is not re-verified on this page state.
      const claim = out.blockerClaim;
      if (claim && !verifiedThisTurn && !rejected.has(rejectKey(claim.type, claim.evidenceRef, env.pageSignature))) {
        const candidate = env.blockerCandidates.find((c) => c.evidenceRef === claim.evidenceRef);
        if (candidate) {
          verifiedThisTurn = true;
          const res = await this.verifyAndHandOff(sandbox, llm, nodeId, claim, candidate);
          if ('outcome' in res) return res.outcome;
          rejected.add(rejectKey(claim.type, claim.evidenceRef, env.pageSignature));
          previousBlockerRejected = { type: claim.type, reason: res.rejected.reason };
        }
      }

      // Decide this turn's actions.
      let actions = out.actions;
      if (step === 'useAnotherOption') actions = this.applyAnotherOption(actions, env, ladder, out.done === true && !claim);

      // (f) Consent gate, on the final action list (after any useAnotherOption
      // swap): a consent action runs only under a valid, unused grant from the
      // user, and at most once. Otherwise it is dropped and, after this turn's
      // other actions, the node pauses for the user's decision.
      const consent = env.consent;
      const consentBlocked = actions.some(
        (a) => isConsentAction(a, consent) && !grants(grant, a, consent, consentApplied),
      );
      // Paused for consent: only the non-consent fill/select actions of this
      // turn are applied; no click, no scroll.
      if (consentBlocked) {
        actions = actions.filter(
          (a) => !isConsentAction(a, consent) && (a.kind === 'fill' || a.kind === 'select'),
        );
      }

      const willFill = actions.some((a) => a.kind === 'fill' || a.kind === 'select');
      let clickedAdvance = false;
      let filledSomething = false;
      const applied: FormActionCmd[] = [];
      const gate = this.opts.submitGate;
      let submitted = false;

      if (actions.length === 0 && step === 'wait' && !out.done && !consentBlocked) await this.sleep(1_500);

      for (const action of actions) {
        if (this.opts.shouldStop?.()) {
          this.say('Stopped. Press Continue when you want me to carry on.');
          return { status: 'stopped', note: 'stopped by user' };
        }
        // Defer a click when we also filled fields; the next turn re-validates.
        if (action.kind === 'click' && willFill) continue;
        // Never repeat an action that already failed at this page state.
        if (wouldRepeatFailedAction(ladder, action)) continue;
        // A consent action needs the user's grant, checked right before acting
        // (each granted label at most once per drive).
        const consentItem = isConsentAction(action, consent)
          ? consent!.items.find((it) => it.ref === action.ref)
          : undefined;
        if (consentItem && !grants(grant, action, consent, consentApplied)) continue;
        // Form-submit guard: one submission at a time, no re-submit after an
        // undetermined result (Req 5.11, 5.12).
        const isSubmit = gate !== undefined && action.kind === 'click' && this.isSubmitClick(env, action);
        if (isSubmit && gate) {
          const verdict = gate.allow();
          if (verdict === 'blocked') {
            this.report('previous submission has an unknown outcome — waiting for your confirmation');
            return { status: 'stopped', note: SUBMIT_UNKNOWN_NOTE };
          }
          if (verdict === 'wait') continue;
        }
        const res = await sandbox.applyFormAction(action);
        if (isSubmit && gate) {
          if (res.ok) submitted = true;
          else gate.resolve('rejected'); // the click never reached the page
        }
        if (consentItem && grant) consumeGrant(grant, consentItem.label, consentApplied);
        const what = consentItem
          ? `"${truncate(consentItem.label)}" (you confirmed) `
          : action.value
            ? `"${truncate(action.value)}" `
            : '';
        this.report(
          res.ok ? `${action.kind} ${what}→ ok` : `${action.kind} ${what}→ couldn't (${shortError(res.message)})`,
        );
        applied.push(action);
        if (action.kind === 'click' && res.ok) clickedAdvance = true;
        if ((action.kind === 'fill' || action.kind === 'select') && res.ok) filledSomething = true;
      }

      if (consentBlocked && consent) {
        if (applied.length > 0) await sandbox.waitReady(3_000);
        const message = buildConsentRequest(consent);
        this.report('needs your decision: terms / account creation');
        this.say(message.chatText);
        return { status: 'consentRequired', consent, message };
      }

      // Re-analyse after acting (Req 1.7).
      if (applied.length > 0) await sandbox.waitReady(6_000);
      const fresh = await this.analyse(sandbox);
      const after = fresh ?? env;
      // Observed outcome of this turn's submit: the page moved on (accepted) or
      // stayed on the same form state (rejected). Without a fresh snapshot the
      // guard stays pending and its 30 s timeout makes the result undetermined.
      if (submitted && gate && fresh) {
        gate.resolve(fresh.pageSignature !== env.pageSignature ? 'accepted' : 'rejected');
      }
      // A rate limit that appears after acting stops the node now, so the last
      // turn never reaches the usability check (which may navigate).
      if (after.rateLimit) {
        const next = this.pendingHumanStep(after, rejected, rejectKey);
        if (next && PLATFORM_CHALLENGE_TYPES.includes(next.type)) {
          const handed = await verifyPending(next, after);
          if (handed) return handed;
        }
        return this.stopForRateLimit(after.rateLimit, nodeId);
      }
      const changed = after.pageSignature !== env.pageSignature;
      const progressed = filledSomething || changed;

      for (const a of applied) ladder = recordAttempt(ladder, a, progressed);

      if (out.done && !claim && !filledSomething && !clickedAdvance) {
        return { status: 'completed', completion: 'formDone', note: out.note };
      }

      if (progressed) {
        ladder = initLadder(after.pageSignature);
      } else if (wasExhausted) {
        // Exhausted and nothing verified: start over with a new approach.
        await logAdvance(step, 'click', 'exhausted');
        ladder = restart(ladder, after.pageSignature);
      } else {
        const before = ladder;
        ladder = advance(ladder, after.pageSignature);
        await logAdvance(currentStep(before), currentStep(ladder), changed ? 'noProgress' : 'repeatedSignature');
      }
    }

    this.report('reached the step limit here');
    return { status: 'completed', completion: 'exhausted', note: 'reached the step limit' };
  }
}

const MONTH_NAMES = ['January','February','March','April','May','June','July','August','September','October','November','December'];

/**
 * Deterministic adult birth date (1995-01-01 .. 2000-12-28) derived from a seed
 * (the per-node password, which is persisted), so the same node always gets the
 * same date across retries and restarts. Day is capped at 28 to stay valid in
 * every month.
 */
export function defaultBirthDate(seed: string): string {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const year = 1995 + (h % 6);
  const month = 1 + ((h >>> 8) % 12);
  const day = 1 + ((h >>> 16) % 28);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * The value to enter for a date-of-birth field (month/day/year) given its label,
 * or '' when the field is not a DOB part. Selects get the month NAME.
 */
export function dobValueFor(
  it: { kind: string; label: string },
  facts: Record<string, string>,
): string {
  const label = it.label.toLowerCase();
  const isMonth = /month|\bmm\b/.test(label);
  const isDay = /\bday\b|\bdd\b/.test(label);
  const isYear = /year|\byyyy\b/.test(label);
  if (isMonth) return it.kind === 'select' ? facts.birthMonthName || facts.birthMonth || '' : facts.birthMonth || '';
  if (isDay) return it.kind === 'select' ? String(Number(facts.birthDay)) : facts.birthDay || '';
  if (isYear) return facts.birthYear || '';
  return '';
}

/** Shortest password for which a substring match is treated as a leak. */
const MIN_SUBSTRING_PASSWORD_LENGTH = 4;

/**
 * Whether an action value must be masked in the Decision_Log. An empty password
 * never matches. Otherwise an exact match always does; a value that merely
 * contains the password does only when the password is at least 4 characters
 * (a 1-3 char password would match unrelated text such as "a" in "Acme").
 */
export function containsPassword(value: string, password: string | undefined): boolean {
  if (!password) return false;
  if (value === password) return true;
  return password.length >= MIN_SUBSTRING_PASSWORD_LENGTH && value.includes(password);
}

function truncate(s: string, n = 24): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

/**
 * Condense a Playwright error (which can be a huge multi-line "Call log") into a
 * single short clause suitable for the chat/status line.
 */
function shortError(msg: string | undefined): string {
  if (!msg) return 'failed';
  const firstLine = msg.split('\n')[0]!.trim();
  if (/timeout/i.test(firstLine)) return 'timed out';
  if (/not found/i.test(firstLine)) return 'element not found';
  if (/not visible|detached/i.test(firstLine)) return 'element not ready';
  return truncate(firstLine, 60);
}
