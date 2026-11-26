import type { BrandProfile } from '@pmh/core';
import type { BrowserSandbox, FormActionCmd, InteractableSnapshot } from '../sandbox/browserSandbox.js';
import { sendWithImageFallback, type RawResponse, type UserMessage } from './visionRequest.js';

export interface FormAgentOptions {
  openAiApiKey: string | null;
  openAiModel: string;
  /** Reasoning depth for reasoning models (low|medium|high). Default high. */
  reasoningEffort?: string;
  /** Attach a viewport screenshot to each planning call. Default true. */
  vision?: boolean;
  /** Technical progress line, shown as the node "detail" on the card. */
  onProgress?: (line: string) => void;
  /** Return true to make the agent stop acting ASAP (user pressed Stop). */
  shouldStop?: () => boolean;
  /**
   * A human, first-person message for the CHAT — what the agent is doing or
   * needs, in plain language ("Starting the Gmail signup…", "I've entered your
   * name and date of birth.", "Please scan the QR code on your phone.").
   */
  onSay?: (message: string) => void;
}

/** What the planner decided for one turn. */
export interface PlanTurn {
  /** Actions to perform this turn, in order. */
  actions: FormActionCmd[];
  /** Set when the agent genuinely needs the human (captcha/otp/password/payment). */
  needsHuman?: { reason: 'captcha' | 'code' | 'payment' | 'login'; note?: string };
  /** True when the agent believes this step/page is complete and it advanced. */
  done?: boolean;
  /** Short human note for the trace/UI. */
  note?: string;
  /**
   * A first-person, human sentence for the chat describing what the agent is
   * about to do or just did on this step (not technical selector spam).
   */
  say?: string;
}

/**
 * The agent's "brain" for arbitrary signup forms.
 *
 * Instead of brittle CSS selectors, it SNAPSHOTS the page's interactable
 * elements (inputs/selects/buttons with their labels + select options), asks the
 * LLM what to do given the known profile, APPLIES the chosen actions, then
 * RE-SNAPSHOTS to verify and continue. It only hands control to the user for a
 * genuine blocker it cannot do (CAPTCHA, an OTP/SMS code, payment, or a login it
 * has no credentials for). The agent types its own generated password.
 */
export class FormAgent {
  constructor(private readonly opts: FormAgentOptions) {}

  private report(line: string): void {
    this.opts.onProgress?.(line);
  }

  /** Emit a human, first-person chat message (deduped against the last one). */
  private lastSaid = '';
  private say(message: string): void {
    const m = message.trim();
    if (!m || m === this.lastSaid) return;
    this.lastSaid = m;
    this.opts.onSay?.(m);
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
    if (profile.phone) f.phone = profile.phone;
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
      // planner/hand-off instead of looping on it forever.
      const tries = this.dobTries.get(it.ref) ?? 0;
      if (tries >= 2) continue;
      this.dobTries.set(it.ref, tries + 1);

      const action = it.kind === 'select' ? ('select' as const) : ('fill' as const);
      const res = await sandbox.applyFormAction({ kind: action, ref: it.ref, value });
      if (res.ok) changed = true;
    }
    return changed;
  }
  private dobTries = new Map<string, number>();

  /**
   * Run the smart fill/advance loop on the current page until the step is done,
   * a real blocker appears, or we exhaust the turn budget. Returns the final
   * outcome so the orchestrator can either advance or pause for the human.
   */
  async drive(
    sandbox: BrowserSandbox,
    profile: BrandProfile,
    extra: {
      username?: string;
      email?: string;
      password: string;
      decisive?: boolean;
      serviceName?: string;
      resuming?: boolean;
      /** Override goal: sign in instead of registering. */
      goal?: 'login' | 'register';
      /** A one-shot free-text instruction from the user's chat. */
      hint?: string;
    },
    maxTurns = 8,
  ): Promise<{
    status: 'completed' | 'needsHuman' | 'stopped';
    reason?: 'captcha' | 'code' | 'payment' | 'login';
    /** How a 'completed' ended: the form looked finished, or we ran out of turns. */
    completion?: 'formDone' | 'exhausted';
    note?: string;
  }> {
    const facts = this.facts(profile, extra);
    const decisive = extra.decisive === true;
    const where = extra.serviceName ? ` on ${extra.serviceName}` : '';
    const goal: 'login' | 'register' = extra.goal ?? 'register';
    // Count consecutive turns that clicked but changed NOTHING on the page — so
    // we don't spam the same Submit click forever (a dead giveaway to anti-bot).
    let noProgress = 0;

    // Opening line so the chat reads like a conversation, not a log.
    if (goal === 'login') {
      this.say(`Signing in${where} with the login you gave me.`);
    } else if (extra.resuming) {
      this.say(`Thanks — picking up where we left off${where}.`);
    } else {
      this.say(`Starting the signup${where}. I'll fill in what I can and let you know if I need anything.`);
    }

    for (let turn = 0; turn < maxTurns; turn++) {
      // The user pressed Stop — halt immediately before touching the page.
      if (this.opts.shouldStop?.()) {
        this.say('Stopped. Press Continue when you want me to carry on.');
        return { status: 'stopped', note: 'stopped by user' };
      }
      await sandbox.waitReady();
      const snap = await sandbox.describeInteractables();
      const sig = pageSignature(snap);

      // Hard safety: a CAPTCHA/OTP/payment present always means the human acts.
      const blocker = detectBlocker(snap);
      if (blocker) {
        this.report(`needs you: ${blocker}`);
        this.say(humanBlockerMessage(blocker));
        return { status: 'needsHuman', reason: blocker };
      }

      // A device/phone verification step (scan QR, check your phone, 2FA, SMS
      // code) can't be done by the agent — hand it to the user, never complete.
      const verify = await sandbox.pendingVerification();
      if (verify.pending) {
        this.report(`needs you: ${verify.message ?? 'verification'}`);
        this.say(humanVerifyMessage(verify.reason, verify.message));
        return { status: 'needsHuman', reason: 'code' };
      }

      // Date of birth is filled DETERMINISTICALLY (never by the LLM) so the agent
      // can't transcribe a wrong/current date. If we set anything, re-snapshot so
      // the planner sees the updated values and moves on.
      const dob = await this.fillDobDeterministically(sandbox, snap, facts);
      if (dob) {
        this.report('filled date of birth');
        this.say('Entered the date of birth.');
        await sandbox.waitReady(3_000);
        continue;
      }

      // Empty, visible, fillable NON-secret inputs still on the page. If these
      // remain, we must NOT keep hammering a Submit button — fill them first, or
      // hand off if we can't.
      const emptyFillable = snap.items.filter(
        (it) => (it.kind === 'input' || it.kind === 'textarea' || it.kind === 'select') &&
          !it.disabled && !it.isOtp && !it.isPassword && !(it.value && it.value.trim()),
      );

      // Fresh viewport screenshot each turn (so after a no-op click the model
      // sees e.g. a red validation error). Null when vision is off/failed.
      const screenshot = await this.captureScreenshot(sandbox);
      const plan = await this.plan(snap, facts, decisive, { goal, hint: turn === 0 ? extra.hint : undefined, screenshot });
      // Relay the planner's own human sentence about this step.
      if (plan.say) this.say(plan.say);

      // ANTI-LOOP: we've clicked a couple of times with NO change to the page
      // (counter maintained at the end of each turn) and there are still empty
      // fields we can't fill → we're stuck re-submitting an invalid form. Stop
      // clicking and hand off, instead of spamming Submit (a bot giveaway).
      if (noProgress >= 2 && emptyFillable.length > 0) {
        const labels = emptyFillable.map((f) => f.label || f.inputType || 'a field').slice(0, 4).join(', ');
        this.report(`stuck: form not advancing, still empty: ${labels}`);
        this.say(
          `I'm stuck on ${extra.serviceName ?? 'this step'}: the form won't submit because some required fields are still empty (${labels}) and I don't have values for them. Could you fill them in the live view, then press “✓ I did it”? (Or “🤖 You decide” to let me pick.)`,
        );
        return { status: 'needsHuman', reason: 'login' as const, note: 'form not advancing; missing required fields' };
      }

      if (plan.needsHuman && decisive) {
        // The user explicitly handed the choice to us — don't pause, just try to
        // advance with a best-effort click instead of bailing to the human.
        this.report('you handed this to me — picking the most likely option');
        this.say('You left this to me — I picked the most likely option and moved on.');
        const advance = snap.items.find(
          (it) => it.kind === 'button' && /continue|next|sign ?up|create|submit|agree|accept|skip|done|confirm/i.test(it.label),
        );
        if (advance) {
          await sandbox.applyFormAction({ kind: 'click', ref: advance.ref });
          await sandbox.waitReady(6_000);
          continue;
        }
        return { status: 'completed', completion: 'formDone', note: 'nothing I could safely do; continuing' };
      }
      if (plan.needsHuman) {
        this.report(`needs you: ${plan.needsHuman.reason}${plan.needsHuman.note ? ` — ${plan.needsHuman.note}` : ''}`);
        this.say(humanBlockerMessage(plan.needsHuman.reason, plan.needsHuman.note));
        return { status: 'needsHuman', reason: plan.needsHuman.reason, note: plan.needsHuman.note };
      }

      if (plan.actions.length === 0) {
        // Nothing to do and not blocked → the step is effectively complete.
        this.report(plan.note ?? 'step complete');
        return { status: 'completed', completion: 'formDone', note: plan.note };
      }

      // Apply actions in order, verifying each. A small gap between actions
      // keeps the pacing human rather than firing them back-to-back. If the plan
      // mixes fills and a click, DO the fills but DEFER the click to next turn,
      // so we never submit a form we just (partially) filled without re-checking.
      let clickedAdvance = false;
      let filledSomething = false;
      const willFill = plan.actions.some((a) => a.kind === 'fill' || a.kind === 'select');
      for (const action of plan.actions) {
        if (this.opts.shouldStop?.()) {
          this.say('Stopped. Press Continue when you want me to carry on.');
          return { status: 'stopped', note: 'stopped by user' };
        }
        // Skip a Submit/advance click this turn if we also filled fields — let
        // the next turn re-read the page and validate before advancing.
        if (action.kind === 'click' && willFill) continue;
        await new Promise((r) => setTimeout(r, 250 + Math.floor(Math.random() * 500)));
        const res = await sandbox.applyFormAction(action);
        const what = action.value ? `"${truncate(action.value)}" ` : '';
        this.report(
          res.ok
            ? `${action.kind} ${what}→ ok`
            : `${action.kind} ${what}→ couldn't (${shortError(res.message)})`,
        );
        if (action.kind === 'click' && res.ok) clickedAdvance = true;
        if ((action.kind === 'fill' || action.kind === 'select') && res.ok) filledSomething = true;
      }

      // Let the resulting page settle, then recompute the signature. A click is
      // only PROGRESS if it actually changed the page (navigation or a field
      // changed). A "successful" click that leaves the page identical is a no-op
      // — exactly the stuck-Submit case — so it must NOT reset the counter.
      await sandbox.waitReady(6_000);
      const afterSig = pageSignature(await sandbox.describeInteractables());
      const changed = afterSig !== sig;
      if (filledSomething || changed) noProgress = 0;
      else if (clickedAdvance) noProgress += 1; // clicked but nothing moved

      if (plan.done && !clickedAdvance && !filledSomething) {
        return { status: 'completed', completion: 'formDone', note: plan.note };
      }
    }

    // Budget exhausted without a hard blocker. The caller decides what to do:
    // a non-critical service node may continue, but a foundation node (email/
    // registrar) that isn't actually finished must NOT be falsely marked done.
    this.report('reached the step limit here');
    return { status: 'completed', completion: 'exhausted', note: 'reached the step limit' };
  }

  /** Set once the model rejects images or screenshots keep failing; stops retries. */
  private visionBroken = false;

  private visionOn(): boolean {
    return this.opts.vision !== false && !this.visionBroken;
  }

  private async captureScreenshot(sandbox: BrowserSandbox): Promise<string | null> {
    if (!this.opts.openAiApiKey || !this.visionOn()) return null;
    try {
      return await sandbox.screenshotBase64();
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn('[vision] screenshot failed, text-only this turn:', e instanceof Error ? e.message : e);
      return null;
    }
  }

  /**
   * Ask the LLM to choose the next actions. Falls back to a deterministic
   * heuristic planner when there is no key (or on any LLM error) so the agent
   * still makes progress offline.
   */
  private async plan(
    snap: InteractableSnapshot,
    facts: Record<string, string>,
    decisive = false,
    ctx: { goal?: 'login' | 'register'; hint?: string; screenshot?: string | null } = {},
  ): Promise<PlanTurn> {
    if (!this.opts.openAiApiKey) return heuristicPlan(snap, facts, ctx.goal ?? 'register');
    try {
      const text = JSON.stringify({
        page: { url: snap.url, title: snap.title },
        facts,
        elements: snap.items,
        // When true, the user explicitly handed the decision to you:
        // do NOT return needsHuman — make the most likely choice yourself.
        mustDecide: decisive,
        // "login" = SIGN IN with facts.username/password on an existing
        // account (find a Sign in link/form); "register" = create one.
        goal: ctx.goal ?? 'register',
        // A direct instruction from the user to follow this turn.
        ...(ctx.hint ? { userInstruction: ctx.hint } : {}),
      });
      // No `temperature` on purpose (reasoning models reject non-default values).
      const send = async (msg: UserMessage): Promise<RawResponse> => {
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.opts.openAiApiKey}`,
          },
          body: JSON.stringify({
            model: this.opts.openAiModel,
            // Make the model THINK harder about which action to take (reasoning
            // models only; ignored by non-reasoning ones). Default to "high".
            reasoning_effort: this.opts.reasoningEffort ?? 'high',
            messages: [{ role: 'system', content: SYSTEM_PROMPT }, msg],
          }),
        });
        return { status: res.status, body: await res.text() };
      };
      const out = await sendWithImageFallback(text, ctx.screenshot, send);
      if (out.imageRejected) {
        this.visionBroken = true;
        // eslint-disable-next-line no-console
        console.warn('[vision] model rejected image input; disabling vision for this run. Detail:', out.body.slice(0, 200));
      }
      if (out.status < 200 || out.status >= 300) throw new Error(`openai ${out.status}`);
      const data = JSON.parse(out.body) as { choices?: { message?: { content?: string } }[] };
      const content = data.choices?.[0]?.message?.content ?? '{}';
      return parsePlan(content);
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn('⚠️  FormAgent LLM plan failed, using heuristic:', e instanceof Error ? e.message : e);
      return heuristicPlan(snap, facts, ctx.goal ?? 'register');
    }
  }
}

const SYSTEM_PROMPT =
  'You are an AUTONOMOUS signup-form agent. Your job is to complete the signup ' +
  'YOURSELF with as little human help as possible. You receive the page URL/title, a map ' +
  'of KNOWN facts (name, birthDay/birthMonth/birthMonthName/birthYear, email, phone, ' +
  'gender, bio, username, password), and a list of interactable ELEMENTS, each with: ref, ' +
  'kind (input|textarea|select|button), label, inputType, value, and (for selects) options.\n\n' +
  'SCREENSHOT: next to the JSON you usually also receive a screenshot of the current ' +
  'browser viewport. Use it to SEE what is really on the page: custom dropdowns and ' +
  'whether they show a value or only a placeholder, validation errors in red (e.g. ' +
  '"Select your birthday"), overlays/modals, cookie banners, captchas, and whether a ' +
  'field is truly empty. Use it to decide WHAT to do, but always target actions with ' +
  'the "ref" ids from the element list (the screenshot has no refs; match what you see ' +
  'to elements by visible text/position/order). If the screenshot and the element list ' +
  'disagree, trust the screenshot for state and the list for refs. If no screenshot ' +
  'is attached, rely on the list alone. A red error after your last click means the ' +
  'form was NOT accepted: fix the cause instead of clicking again.\n\n' +
  'GOAL: the input has a "goal" field. If goal="login", your job is to SIGN IN to ' +
  'an EXISTING account using facts.username (login/email) and facts.password. Put ' +
  'facts.username in the identifier field — it is often labelled "Email or phone", ' +
  '"Email address", "Username", or "identifier" (NOT only "username"). Then click ' +
  'Next/Continue, enter facts.password on the next step, and submit. Do NOT create a ' +
  'new account and NEVER click "Create account"/"Sign up". If goal="register", create ' +
  'a new account as usual.\n' +
  'If the input has "userInstruction", treat it as a direct order from the user and ' +
  'follow it this turn (it overrides your default plan when they conflict).\n\n' +
  'CORE MINDSET — be decisive, do not stall:\n' +
  '- If you have the data, fill it. Never ask the human for something you can fill.\n' +
  '- When unsure, CHOOSE THE MOST LIKELY option and proceed — do NOT pause for it. ' +
  'Especially for anything that can be changed later on the account (gender, display ' +
  'name, preferences, optional toggles, suggested-username offers, "skip" links, cookie/' +
  'consent/marketing prompts): just pick a sensible default and continue. Picking "Rather ' +
  'not say"/"Other" for gender, accepting required terms, declining optional extras, and ' +
  'choosing an offered username are all things you should do on your own.\n' +
  '- Prefer progress over perfection. There is almost always a reasonable default.\n\n' +
  'Rules:\n' +
  '- A field whose "value" is already non-empty is DONE — never fill or select it again. ' +
  'Once every field you can fill has a value, CLICK the advance button.\n' +
  '- Fill empty fields you have a fact for, mapping intelligently by label.\n' +
  '- Date-of-birth fields (Month/Day/Year/birthday/age) are normally filled for you ' +
  'from facts.birthYear/birthMonthName/birthDay. If one is STILL empty, fill/select it ' +
  'yourself from those facts (never invent a different date, never stop for it). ' +
  'Day options may be "7" not "07". Never click advance while a birthday dropdown is empty.\n' +
  '- For a <select> or custom dropdown (role=combobox/listbox), use kind:"select" with ' +
  'value = the exact visible OPTION text (closest match).\n' +
  '- Gender: pick the option matching the gender fact, else a neutral one ("Rather not ' +
  'say"/"Prefer not to say"/"Other"). Never pause for gender.\n' +
  '- Type the password into password fields (you generated it; it is allowed).\n' +
  '- ONLY return needsHuman for a TRULY blocking step you physically cannot do: a CAPTCHA, ' +
  'an SMS/OTP verification code, a payment, or signing into an existing account you have no ' +
  'credentials for. Everything else you handle yourself. Do NOT return needsHuman just ' +
  'because a field is unfamiliar or a choice feels uncertain.\n' +
  '- After filling, click the primary advance button (Next/Continue/Create/Sign up/Submit/' +
  'Agree/Accept/Skip). Do not click back/cancel/login-with-provider.\n' +
  '- If nothing remains and there is no advance button, return done:true with empty actions.\n' +
  '- You may scroll (kind:"scroll", dy: pixels) to reveal more of the form.\n\n' +
  'Also include "say": a short, friendly FIRST-PERSON sentence for the user chat ' +
  'describing in plain language what you are doing on THIS step — e.g. "Filling in ' +
  'your name and username.", "Accepting the terms and continuing.", "Choosing a ' +
  'gender option and moving on." Talk like a helpful assistant, not a log. No CSS, ' +
  'no refs, no selectors.\n\n' +
  'Reply ONLY with JSON: {"actions":[{"kind":"fill|select|click|scroll","ref":"pmhN",' +
  '"value":"...","dy":600}],"needsHuman":{"reason":"captcha|code|payment|login","note":"..."},' +
  '"done":false,"say":"what I am doing now","note":"short status"}. Omit needsHuman unless truly blocked.';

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

/**
 * A compact signature of the page's interactable state: the URL plus each
 * field's label + whether it's filled. Two turns with the SAME signature means
 * nothing changed (no navigation, no field got filled) — used to detect a
 * stuck "keep clicking Submit" loop.
 */
function pageSignature(snap: InteractableSnapshot): string {
  const fields = snap.items
    .filter((it) => it.kind === 'input' || it.kind === 'textarea' || it.kind === 'select')
    .map((it) => `${it.label}:${it.value && it.value.trim() ? '1' : '0'}`)
    .join('|');
  return `${snap.url}#${fields}`;
}

/** A hard safety net independent of the LLM: detect blockers from the snapshot. */
function detectBlocker(snap: InteractableSnapshot): 'captcha' | 'code' | 'payment' | null {
  const text = `${snap.title} ${snap.url}`.toLowerCase();
  if (/captcha|recaptcha|hcaptcha|turnstile/.test(text)) return 'captcha';
  for (const it of snap.items) {
    if (it.isOtp) return 'code';
    const l = it.label.toLowerCase();
    if (/\bcvc\b|card number|credit card|security code/.test(l)) return 'payment';
  }
  return null;
}

/** Parse the planner JSON, tolerating code fences / extra prose. */
function parsePlan(content: string): PlanTurn {
  const match = content.match(/\{[\s\S]*\}/);
  if (!match) return { actions: [] };
  const obj = JSON.parse(match[0]) as Partial<PlanTurn> & { actions?: unknown };
  const actions: FormActionCmd[] = Array.isArray(obj.actions)
    ? obj.actions
        .filter((a): a is FormActionCmd => !!a && typeof a === 'object' && typeof (a as FormActionCmd).kind === 'string')
        .map((a) => ({
          kind: a.kind,
          ...(a.ref ? { ref: a.ref } : {}),
          ...(a.value !== undefined ? { value: String(a.value) } : {}),
          ...(a.dy !== undefined ? { dy: Number(a.dy) } : {}),
        }))
    : [];

  // Only honor needsHuman when it names a HARD blocker AND there's nothing we
  // could do instead. If the model also proposed actions, prefer making
  // progress (be autonomous) over stalling.
  const HARD = new Set(['captcha', 'code', 'payment', 'login']);
  const rawReason = (obj.needsHuman as { reason?: string } | undefined)?.reason;
  const needsHuman =
    obj.needsHuman && rawReason && HARD.has(rawReason) && actions.length === 0
      ? (obj.needsHuman as PlanTurn['needsHuman'])
      : undefined;

  return {
    actions,
    ...(needsHuman ? { needsHuman } : {}),
    ...(obj.done ? { done: true } : {}),
    ...((obj as { say?: unknown }).say ? { say: String((obj as { say?: unknown }).say) } : {}),
    ...(obj.note ? { note: String(obj.note) } : {}),
  };
}

/** Friendly chat message when the agent needs the user for a blocker. */
function humanBlockerMessage(reason: string, note?: string): string {
  const extra = note ? ` ${note}` : '';
  switch (reason) {
    case 'captcha':
      return `I've filled everything I can, but there's a CAPTCHA to solve. Could you solve it in the live view, then confirm?${extra}`;
    case 'code':
      return `I need a verification code to continue. Please enter the code (sent to your phone/email) in the live view, then confirm.${extra}`;
    case 'payment':
      return `This step asks for payment details, which I won't enter. Please complete payment in the live view, then confirm.${extra}`;
    case 'login':
    default:
      return `I need you to sign in / finish this step in the live view, then confirm.${extra}`;
  }
}

/** Friendly chat message for a device/phone verification step. */
function humanVerifyMessage(reason: string | undefined, message?: string): string {
  if (reason === 'phone') {
    return "I've filled the form, but it needs a phone number to continue. Please add/confirm your phone in the live view, then let me know.";
  }
  const what = message && /qr|scan/.test(message) ? 'scan the QR code with your phone' : 'approve it on your phone / enter the code';
  return `I've entered your details. Now it needs you to ${what} to verify. Do that in the live view, then confirm and I'll continue.`;
}

/**
 * Offline planner: label-based matching for the common fields + a primary
 * advance button. Good enough to make progress without a key.
 */
function heuristicPlan(snap: InteractableSnapshot, facts: Record<string, string>, goal: 'login' | 'register' = 'register'): PlanTurn {
  const actions: FormActionCmd[] = [];
  const match = (label: string, keys: RegExp): boolean => keys.test(label.toLowerCase());

  // LOGIN flow: fill the identifier (email/phone/login) and password only, then
  // advance. Don't treat the login field as a "username to claim".
  if (goal === 'login') {
    for (const it of snap.items) {
      if (it.disabled || it.value?.trim()) continue;
      if (it.kind === 'input') {
        if (it.isOtp) continue;
        if (it.isPassword) {
          pushFill(actions, it.ref, facts.password);
          continue;
        }
        // Google uses "Email or phone"; others "Email address"/"Username".
        if (match(it.label, /email|phone|identifier|user|login|account/)) {
          pushFill(actions, it.ref, facts.username || facts.email);
        }
      }
    }
    if (actions.length > 0) return { actions, say: 'Entering your login details.', note: 'login fill' };
    const next = snap.items.find(
      (it) => it.kind === 'button' && /next|continue|sign ?in|log ?in|submit/i.test(it.label) && !/create|sign ?up|forgot/i.test(it.label),
    );
    if (next) return { actions: [{ kind: 'click', ref: next.ref }], say: 'Continuing to the next sign-in step.', note: 'login advance' };
    return { actions: [], done: true, note: 'login: nothing to do' };
  }

  for (const it of snap.items) {
    if (it.disabled) continue;
    if (it.kind === 'button') continue;
    if (it.value && it.value.trim()) continue; // already filled

    if (it.isPassword) {
      actions.push({ kind: 'fill', ref: it.ref, value: facts.password ?? '' });
      continue;
    }
    if (it.isOtp) continue; // never

    const label = it.label;
    // Date-of-birth fields are handled deterministically elsewhere — skip here.
    if (match(label, /month|\bmm\b|\bday\b|\bdd\b|year|yyyy|birth/)) continue;

    if (it.kind === 'select') {
      if (match(label, /gender|sex/)) pushSelect(actions, it.ref, genderOption(facts.gender));
      continue;
    }
    // text/number inputs
    if (match(label, /user|handle|login/)) pushFill(actions, it.ref, facts.username);
    else if (match(label, /first/)) pushFill(actions, it.ref, facts.firstName);
    else if (match(label, /last|surname|family/)) pushFill(actions, it.ref, facts.lastName);
    else if (match(label, /e.?mail/)) pushFill(actions, it.ref, facts.email);
    else if (match(label, /phone|mobile|tel/)) pushFill(actions, it.ref, facts.phone);
    else if (match(label, /bio|about|description/)) pushFill(actions, it.ref, facts.bio);
    else if (match(label, /\bname\b/)) pushFill(actions, it.ref, facts.displayName);
  }

  if (actions.length > 0) return { actions, note: 'heuristic fill' };

  // Nothing to fill → try to advance.
  const advance = snap.items.find(
    (it) => it.kind === 'button' && /continue|next|sign ?up|create|submit|agree|accept/i.test(it.label) && !/back|cancel|log ?in/i.test(it.label),
  );
  if (advance) return { actions: [{ kind: 'click', ref: advance.ref }], note: 'advance' };
  return { actions: [], done: true, note: 'nothing to do' };
}

/** Map our gender fact to the visible option text sites commonly use. */
function genderOption(gender?: string): string {
  if (gender === 'female') return 'Female';
  if (gender === 'male') return 'Male';
  return 'Rather not say';
}

function pushFill(actions: FormActionCmd[], ref: string, value?: string): void {
  if (value) actions.push({ kind: 'fill', ref, value });
}
function pushSelect(actions: FormActionCmd[], ref: string, value?: string): void {
  if (value) actions.push({ kind: 'select', ref, value });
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
