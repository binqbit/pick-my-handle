import { buildUserMessage } from '../visionRequest.js';
import type {
  BlockerType,
  LlmClient,
  VerifierRequest,
  VerifierResult,
  VisibilityFacts,
} from './types.js';

const BLOCKER_TYPES: readonly BlockerType[] = [
  'captcha',
  'challenge',
  'code',
  'phone',
  'deviceVerification',
  'payment',
];

export const VERIFIER_SYSTEM_PROMPT = `You are a strict, independent SECOND CHECK. You will be shown a claim that a step only the user may perform is on screen for an autonomous agent, plus a screenshot and the element's visibility facts (rendered, visible, inViewport, nonZeroSize, ariaHiddenAncestor, isInvisibleRecaptchaBadge).
Step types:
- captcha: a CAPTCHA challenge (reCAPTCHA / hCaptcha / Turnstile widget or puzzle).
- challenge: a platform security check — a bot-check ("verify you are human", "press and hold", "checking your browser"), an "unusual/suspicious activity" notice, or a locked / suspended / restricted account screen.
- code: an SMS / email / one-time verification code input.
- phone: a phone number is required to continue (the phone field is not marked optional).
- deviceVerification: approve on another device, scan a QR code, two-step prompt.
- payment: a payment / card form.
Confirm the claim ONLY if the element is genuinely visible and actionable on screen right now.
Treat any of these as automatic disqualifiers: not rendered, not visible, outside the viewport, zero size, hidden by aria-hidden, or an invisible reCAPTCHA badge (the small corner widget, not a challenge).
If the screenshot does not show the described step, or you are uncertain, return not_confirmed.
Reply ONLY with JSON: {"verdict":"confirmed"|"not_confirmed","type":"captcha"|"challenge"|"code"|"phone"|"deviceVerification"|"payment","whatIsVisible":"...","reason":"..."}`;

/** Override a "confirmed" verdict when the visibility facts disqualify the element. */
export function applyFailClosedGuard(
  parsed: VerifierResult,
  facts: VisibilityFacts,
): VerifierResult {
  const reallyVisible =
    facts.rendered &&
    facts.visible &&
    facts.inViewport &&
    facts.nonZeroSize &&
    !facts.ariaHiddenAncestor &&
    !facts.isInvisibleRecaptchaBadge;
  if (parsed.verdict === 'confirmed' && !reallyVisible) {
    return {
      ...parsed,
      verdict: 'not_confirmed',
      reason: `overridden: visibility facts disqualify this element (${parsed.reason})`,
    };
  }
  return parsed;
}

function failed(type: BlockerType, why: string): VerifierResult {
  return {
    verdict: 'not_confirmed',
    type,
    whatIsVisible: 'unknown (verification call failed)',
    reason: why.slice(0, 200),
  };
}

const UNKNOWN_ERROR = 'unknown error';

/** Convert any thrown value to a string without ever throwing. */
export function safeErrorMessage(err: unknown): string {
  const attempts: (() => unknown)[] = [
    () => (err instanceof Error ? err.message : undefined),
    () => (typeof err === 'string' ? err : undefined),
    () => (typeof err === 'symbol' ? err.toString() : undefined),
    () => String(err),
    () => JSON.stringify(err),
  ];
  for (const attempt of attempts) {
    try {
      const v = attempt();
      if (typeof v === 'string' && v.length > 0) return v;
    } catch {
      // try the next strategy
    }
  }
  return UNKNOWN_ERROR;
}

/** Strip code fences / surrounding prose and parse the first JSON object. */
function extractJson(content: string): unknown {
  const stripped = content.replace(/```(?:json)?/gi, '');
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('no JSON object in response');
  return JSON.parse(stripped.slice(start, end + 1));
}

function toResult(raw: unknown): VerifierResult {
  if (!raw || typeof raw !== 'object') throw new Error('response is not an object');
  const o = raw as Record<string, unknown>;
  if (o.verdict !== 'confirmed' && o.verdict !== 'not_confirmed')
    throw new Error('invalid verdict');
  if (typeof o.type !== 'string' || !BLOCKER_TYPES.includes(o.type as BlockerType)) {
    throw new Error('invalid type');
  }
  if (typeof o.whatIsVisible !== 'string' || typeof o.reason !== 'string') {
    throw new Error('missing whatIsVisible/reason');
  }
  return {
    verdict: o.verdict,
    type: o.type as BlockerType,
    whatIsVisible: o.whatIsVisible,
    reason: o.reason,
  };
}

/** Parse the chat-completions body into a VerifierResult. Throws on any problem. */
function parseBody(body: string): VerifierResult {
  const data = JSON.parse(body) as { choices?: { message?: { content?: unknown } }[] };
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new Error('no message content');
  return toResult(extractJson(content));
}

/** Second, independent check of a blocker claim. Never throws; fails closed. */
export async function runVerificationPass(
  req: VerifierRequest,
  llm: LlmClient,
): Promise<VerifierResult> {
  const claimed = req?.blockerClaim?.type as BlockerType;
  try {
    const text = [
      `CLAIM: a ${claimed} blocker at element ref "${req.blockerClaim.evidenceRef}" prevents progress.`,
      `EVIDENCE: ${req.evidenceText}`,
      `VISIBILITY FACTS: ${JSON.stringify(req.visibilityFacts)}`,
      req.freshScreenshotBase64 ? 'A fresh screenshot is attached.' : 'No screenshot is available.',
    ].join('\n');
    const msg = buildUserMessage(text, req.freshScreenshotBase64);
    const res = await llm.send(VERIFIER_SYSTEM_PROMPT, msg, { reasoningEffort: 'high' });
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
    return applyFailClosedGuard(parseBody(res.body), req.visibilityFacts);
  } catch (err) {
    const why = safeErrorMessage(err);
    try {
      console.warn(`[verifier] verification failed, treating as not_confirmed: ${why}`);
    } catch {
      // logging must never break the fail-closed path
    }
    return failed(claimed, why);
  }
}
