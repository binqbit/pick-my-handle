import type { FormActionCmd } from '../../sandbox/browserSandbox.js';
import { buildUserMessage } from '../visionRequest.js';
import type {
  BlockerType,
  DecisionTurnInput,
  LlmClient,
  PlannerOutput,
} from './types.js';

/** Returned instead of a plan when the planner call itself failed. Never falls back to heuristics. */
export interface PlannerFailure {
  ok: false;
  error: string;
}

export function isPlannerFailure(r: PlannerOutput | PlannerFailure): r is PlannerFailure {
  return (r as PlannerFailure).ok === false;
}

export interface PlanTurnOptions {
  /** Reasoning depth (low|medium|high). Default high. */
  reasoningEffort?: string;
}

const ALLOWED_BLOCKER_TYPES: ReadonlySet<string> = new Set<BlockerType>([
  'captcha',
  'challenge',
  'code',
  'phone',
  'deviceVerification',
  'payment',
]);

const ALLOWED_ACTION_KINDS: ReadonlySet<string> = new Set(['fill', 'select', 'click', 'scroll']);

export const PLANNER_SYSTEM_PROMPT =
  'You are a signup-form agent. You fill in the routine parts of a signup form; steps ' +
  'that belong to the user (CAPTCHAs and other security checks, phone numbers, codes, ' +
  'payment, accepting terms) are handed to the user. You receive the page URL/title, a map ' +
  'of KNOWN facts (name, birthDay/birthMonth/birthMonthName/birthYear, email, ' +
  'gender, bio, username, password), a list of interactable ELEMENTS, each with: ref, ' +
  'kind (input|textarea|select|button), label, inputType, value, visibility facts and (for ' +
  'selects) options, and a list of blockerCandidates (see BLOCKERS below).\n\n' +
  'SCREENSHOT: next to the JSON you usually also receive a screenshot of the current ' +
  'browser viewport. Use it to SEE what is really on the page: custom dropdowns and ' +
  'whether they show a value or only a placeholder, validation errors in red (e.g. ' +
  '"Select your birthday"), overlays/modals, cookie banners, captchas, and whether a ' +
  'field is truly empty. Use it to decide WHAT to do, but always target actions with ' +
  'the "ref" ids from the element list (the screenshot has no refs; match what you see ' +
  'to elements by visible text/position/order). If the screenshot and the element list ' +
  'disagree, trust the screenshot for state and the list for refs. If no screenshot ' +
  'is attached, rely on the list and its visibility facts alone. A red error after your ' +
  'last click means the form was NOT accepted: fix the cause instead of clicking again.\n\n' +
  'GOAL: the input has a "goal" field. If goal="login", your job is to SIGN IN to ' +
  'an EXISTING account using facts.username (login/email) and facts.password. Put ' +
  'facts.username in the identifier field, often labelled "Email or phone", ' +
  '"Email address", "Username", or "identifier" (NOT only "username"). Then click ' +
  'Next/Continue, enter facts.password on the next step, and submit. Do NOT create a ' +
  'new account and NEVER click "Create account"/"Sign up". If goal="register", create ' +
  'a new account as usual.\n' +
  'If the input has "userInstruction", treat it as a direct order from the user and ' +
  'follow it this turn (it overrides your default plan when they conflict).\n\n' +
  'CORE MINDSET: be decisive, do not stall.\n' +
  '- If you have the data, fill it. Never ask the human for something you can fill.\n' +
  '- When unsure, CHOOSE THE MOST LIKELY option and proceed. ' +
  'Especially for anything that can be changed later on the account (gender, display ' +
  'name, preferences, optional toggles, suggested-username offers, "skip" links, cookie ' +
  'banners, marketing prompts): just pick a sensible default and continue. Picking "Rather ' +
  'not say"/"Other" for gender, declining optional extras, and choosing an offered ' +
  'username are all things you should do on your own.\n' +
  '- NEVER try to solve, bypass or work around a CAPTCHA, bot-check, unusual-activity, ' +
  'account-lock or rate-limit screen: claim it (see BLOCKERS) and stop acting on it.\n' +
  '- Consent steps (a Terms/Privacy checkbox, the final "Create account" / "Sign up" / ' +
  '"Agree and join" button, or the button under a "By clicking ..., you agree" notice) ' +
  'are the user\'s decision: plan the click normally; the agent asks the user before it ' +
  'is performed.\n' +
  '- Never enter a phone number. If the form requires one, claim it as a phone blocker.\n\n' +
  'Rules:\n' +
  '- A field whose "value" is already non-empty is DONE: never fill or select it again. ' +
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
  '- After filling, click the primary advance button (Next/Continue/Create/Sign up/Submit/' +
  'Skip). Do not click back/cancel/login-with-provider.\n' +
  '- If nothing remains and there is no advance button, return done:true with empty actions.\n' +
  '- You may scroll (kind:"scroll", dy: pixels) to reveal more of the form.\n\n' +
  'BLOCKERS: the input contains "blockerCandidates": things found on the page that MIGHT ' +
  'be a blocker you cannot do yourself, each with evidenceRef, type, evidence and ' +
  'visibility facts. Only claim a blocker (blockerClaim) for something you SEE rendered on ' +
  'the screen right now: a CAPTCHA challenge you can see, a security check / "unusual ' +
  'activity" / locked-account screen you can see (challenge), an SMS/OTP code input you ' +
  'can see, a required phone number field you can see, a "check your phone"/QR/device ' +
  'approval step you can see, or a payment form you can see. NEVER claim a blocker ' +
  'because of a word in the page title or URL, or because ' +
  'of a hidden, offscreen, zero-size or aria-hidden element (for example the invisible ' +
  'reCAPTCHA badge). Set blockerClaim.evidenceRef to the EXACT evidenceRef of one entry ' +
  'in blockerCandidates and blockerClaim.type to one of captcha|challenge|code|phone|' +
  'deviceVerification|payment. A claim without an exact evidenceRef from the list is discarded. ' +
  'If you are not sure, KEEP ACTING (fill, click, scroll) and do not claim. Your claim ' +
  'is checked by a separate verifier and may be rejected.\n' +
  'If "previousBlockerRejected" is present, your last blocker claim was rejected by the ' +
  'verifier (with a reason). Do NOT repeat that claim; carry on with the form instead.\n\n' +
  'CREDENTIALS: if the page needs you to sign in to an existing account and no login ' +
  'credentials were given (facts has no usable username/password for it), return ' +
  'credentialsRequest {service, note} instead of guessing or registering.\n\n' +
  'LADDER: the input has "ladderStep" telling how far the agent has escalated because ' +
  'nothing changed on the page: click | scroll | wait | tryAnotherPath | useAnotherOption. ' +
  'Follow it: at "scroll" scroll to reveal more of the page; at "wait" return no actions ' +
  'so the page can load; at "tryAnotherPath" try a different route (another link/button ' +
  'or the sign-in/sign-up toggle); at "useAnotherOption" pick a different sign-up method, ' +
  'and PREFER the email option over Google/Apple/phone/other providers.\n\n' +
  'Also include "say": a short, friendly FIRST-PERSON sentence for the user chat ' +
  'describing in plain language what you are doing on THIS step, e.g. "Filling in ' +
  'your name and username.", "Choosing a ' +
  'gender option and moving on." Talk like a helpful assistant, not a log. No CSS, ' +
  'no refs, no selectors.\n\n' +
  'Reply ONLY with JSON: {"actions":[{"kind":"fill|select|click|scroll","ref":"pmhN",' +
  '"value":"...","dy":600}],"blockerClaim":{"type":"captcha|challenge|code|phone|deviceVerification|payment",' +
  '"evidenceRef":"<exact ref from blockerCandidates>"},"credentialsRequest":{"service":"...",' +
  '"note":"..."},"done":false,"say":"what I am doing now","note":"short status"}. ' +
  'Omit blockerClaim and credentialsRequest unless they apply.';

function sanitizeActions(raw: unknown): FormActionCmd[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (a): a is FormActionCmd =>
        !!a &&
        typeof a === 'object' &&
        typeof (a as FormActionCmd).kind === 'string' &&
        ALLOWED_ACTION_KINDS.has((a as FormActionCmd).kind),
    )
    .map((a) => ({
      kind: a.kind,
      ...(a.ref ? { ref: String(a.ref) } : {}),
      ...(a.value !== undefined ? { value: String(a.value) } : {}),
      ...(a.dy !== undefined && Number.isFinite(Number(a.dy)) ? { dy: Number(a.dy) } : {}),
    }));
}

/**
 * Parse planner JSON, tolerating code fences / prose. A blockerClaim is dropped
 * unless its type is allowed and its evidenceRef is one of `validEvidenceRefs`.
 * Any `needsHuman` field is ignored. Returns null when no JSON object is found
 * or it cannot be parsed.
 */
export function parsePlannerOutput(
  content: string,
  validEvidenceRefs: Iterable<string>,
): PlannerOutput | null {
  const match = content.match(/\{[\s\S]*\}/);
  if (!match) return null;
  let obj: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(match[0]);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    obj = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const refs = new Set(validEvidenceRefs);

  let blockerClaim: PlannerOutput['blockerClaim'];
  const bc = obj.blockerClaim as { type?: unknown; evidenceRef?: unknown } | null | undefined;
  if (
    bc &&
    typeof bc === 'object' &&
    typeof bc.type === 'string' &&
    ALLOWED_BLOCKER_TYPES.has(bc.type) &&
    typeof bc.evidenceRef === 'string' &&
    refs.has(bc.evidenceRef)
  ) {
    blockerClaim = { type: bc.type as BlockerType, evidenceRef: bc.evidenceRef };
  }

  let credentialsRequest: PlannerOutput['credentialsRequest'];
  const cr = obj.credentialsRequest as { service?: unknown; note?: unknown } | null | undefined;
  if (cr && typeof cr === 'object' && typeof cr.service === 'string' && cr.service.trim()) {
    credentialsRequest = {
      service: cr.service.trim(),
      ...(typeof cr.note === 'string' && cr.note ? { note: cr.note } : {}),
    };
  }

  return {
    actions: sanitizeActions(obj.actions),
    ...(blockerClaim ? { blockerClaim } : {}),
    ...(credentialsRequest ? { credentialsRequest } : {}),
    ...(obj.done === true ? { done: true } : {}),
    ...(obj.say ? { say: String(obj.say) } : {}),
    ...(obj.note ? { note: String(obj.note) } : {}),
  };
}

/** Build the JSON user text for one planner turn. */
export function buildPlannerUserText(input: DecisionTurnInput): string {
  const { env } = input;
  return JSON.stringify({
    page: { url: env.url, title: env.title },
    facts: input.facts,
    elements: env.interactables.items.map((it) => ({
      ...it,
      visibility: env.visibility.get(it.ref),
    })),
    blockerCandidates: env.blockerCandidates.map((c) => ({
      evidenceRef: c.evidenceRef,
      type: c.type,
      evidence: c.evidence,
      facts: c.facts,
    })),
    ladderStep: input.ladderStep,
    goal: input.goal,
    ...(input.hint ? { userInstruction: input.hint } : {}),
    ...(input.previousBlockerRejected
      ? { previousBlockerRejected: input.previousBlockerRejected }
      : {}),
  });
}

/**
 * Run one planner turn. On any call failure (fetch error, non-2xx, unparseable)
 * returns `{ ok: false, error }`; there is no heuristic fallback.
 */
export async function planTurn(
  input: DecisionTurnInput,
  llm: LlmClient,
  opts: PlanTurnOptions = {},
): Promise<PlannerOutput | PlannerFailure> {
  try {
    const message = buildUserMessage(buildPlannerUserText(input), input.env.screenshotBase64);
    const res = await llm.send(PLANNER_SYSTEM_PROMPT, message, {
      reasoningEffort: opts.reasoningEffort ?? 'high',
    });
    if (res.status < 200 || res.status >= 300) {
      return { ok: false, error: `planner http ${res.status}` };
    }
    const data = JSON.parse(res.body) as { choices?: { message?: { content?: string } }[] };
    const content = data.choices?.[0]?.message?.content;
    if (typeof content !== 'string') return { ok: false, error: 'planner returned no content' };
    const out = parsePlannerOutput(
      content,
      input.env.blockerCandidates.map((c) => c.evidenceRef),
    );
    if (!out) return { ok: false, error: 'planner output unparseable' };
    return out;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
