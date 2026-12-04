import type { BrowserSandbox, InteractableSnapshot } from '../../sandbox/browserSandbox.js';
import { detectConsentStep } from './consent.js';
import { detectRateLimit } from './rateLimit.js';
import { sleep } from '../../shared/timing.js';
import { errorMessage } from '../../shared/errors.js';
import type {
  BlockerCandidate,
  BlockerType,
  EnvironmentSnapshot,
  NavInfo,
  VisibilityFacts,
} from './types.js';

/**
 * Environment Analysis (design section 1).
 *
 * The in-page script only COLLECTS raw element data plus per-element
 * VisibilityFacts. Every gating decision (is this a blocker candidate?) is made
 * Node-side in `classifyBlockerCandidates`, a pure function over plain data.
 * Page title and URL are never inspected for blocker keywords.
 */

/** One element collected in the page, with its raw facts. */
export interface RawElement {
  /** data-pmh-ref when the element is an interactable, else a synthetic `pmh-blk-N`. */
  ref: string;
  source: 'interactable' | 'iframe' | 'container' | 'input' | 'text';
  tag?: string;
  /** iframe src. */
  src?: string;
  /** class attribute (containers). */
  className?: string;
  /** data-size attribute (containers). */
  dataSize?: string;
  /** Joined name/autocomplete/id/aria-label/placeholder of an input. */
  descriptor?: string;
  inputType?: string;
  /** Text of a visible-text-node match (source 'text'). */
  text?: string;
  /** Which wording list the text matched in the page (source 'text'). */
  match?: TextMatch;
  facts: VisibilityFacts;
}

/** Wording lists the in-page text walker matches against. */
export type TextMatch = 'device' | 'challenge' | 'rateLimit' | 'consentNotice';

// ---------------------------------------------------------------------------
// Selector lists and wording used by the page analysis.
// ---------------------------------------------------------------------------

/** Challenge iframes (not the invisible anchor/badge iframe). */
const CAPTCHA_CHALLENGE_SRC =
  /recaptcha\/api2\/bframe|recaptcha\/enterprise\/bframe|hcaptcha\.com\/captcha|newassets\.hcaptcha\.com|challenges\.cloudflare\.com|turnstile/i;
/** Widget containers. */
const CAPTCHA_CONTAINER_SELECTOR = '.g-recaptcha, .h-captcha, [data-sitekey], .cf-turnstile';
const OTP_DESCRIPTOR = /otp|verif|one.?time/i;
const OTP_AUTOCOMPLETE = /one-time-code/i;
const PAYMENT_AUTOCOMPLETE = /cc-number|cc-csc|cc-exp/i;
const PAYMENT_DESCRIPTOR = /\bcard|credit.?card|cvc|cvv|security.?code/i;

/** Visible-text wording that needs the user's own device. */
export const DEVICE_VERIFICATION_TEXT = new RegExp(
  [
    'scan (the|this) (qr|code)',
    'scan it with',
    'use your (phone|camera)',
    'check your (phone|device)',
    'open the .{0,40} app',
    'approve .{0,40} on your (phone|device)',
    '2-?step',
    'two-?step',
    'two-?factor',
    '\\b2fa\\b',
    'authenticator',
    "verify (it'?s you|your identity)",
    "confirm it'?s you",
  ].join('|'),
  'i',
);

/**
 * Visible-text wording of a platform challenge: bot-check, "unusual activity",
 * account lock. The agent never tries to get past these; it hands them to the
 * user once verified.
 */
export const PLATFORM_CHALLENGE_TEXT = new RegExp(
  [
    'unusual activity',
    'suspicious activity',
    "(are you|verify (that )?you('re| are)) (a )?(human|robot)",
    'not a robot',
    'checking (if the site connection is secure|your browser)',
    'press and hold',
    '(your )?account (has been |is )?(locked|suspended|disabled|restricted)',
    "we('ve)? (detected|noticed) (unusual|suspicious)",
  ].join('|'),
  'i',
);

/** Visible-text wording of a rate limit. */
export const RATE_LIMIT_TEXT = new RegExp(
  [
    'too many (attempts|requests|tries|sign.?ups)',
    'rate.?limit',
    'try again (later|in \\d+ ?(seconds?|minutes?|hours?))',
    "you('ve| have) been (temporarily )?(blocked|limited)",
    'slow down',
  ].join('|'),
  'i',
);

/** Visible "By clicking …, you agree to …" notice (implied consent). */
export const CONSENT_NOTICE_TEXT =
  /by (clicking|continuing|signing up|creating|registering|tapping|joining).{0,80}(agree|accept|terms|polic)/i;

/** Phone-number input: autocomplete tel*, or a phone/mobile descriptor. */
const PHONE_DESCRIPTOR = /phone|mobile|(^|\s)tel(-[a-z-]+)?(\s|$)/i;
/** "Email or phone" identifier fields accept an email, so they are not a phone step. */
const EMAIL_DESCRIPTOR = /e-?mail/i;

// ---------------------------------------------------------------------------
// In-page collector. A STRING expression, not a function: tsx/esbuild injects
// `__name` helpers into functions serialized to the page, which then throw
// "ReferenceError: __name is not defined". A string is evaluated verbatim.
// ---------------------------------------------------------------------------

function buildCollectorScript(): string {
  const deviceSrc = JSON.stringify(DEVICE_VERIFICATION_TEXT.source);
  const challengeSrc = JSON.stringify(PLATFORM_CHALLENGE_TEXT.source);
  const rateLimitSrc = JSON.stringify(RATE_LIMIT_TEXT.source);
  const consentSrc = JSON.stringify(CONSENT_NOTICE_TEXT.source);
  const containerSel = JSON.stringify(CAPTCHA_CONTAINER_SELECTOR);
  return `(() => {
  const doc = document;
  const win = window;
  const out = [];
  // Counter is derived from the DOM (not a window global), so refs stay unique
  // across repeated snapshots and do not depend on page-owned globals.
  let counter = 0;
  for (const e of Array.from(doc.querySelectorAll('[data-pmh-blk]'))) {
    const m = /^pmh-blk-(\\d+)$/.exec(e.getAttribute('data-pmh-blk') || '');
    if (m && Number(m[1]) >= counter) counter = Number(m[1]) + 1;
  }
  const vw = win.innerWidth || doc.documentElement.clientWidth || 0;
  const vh = win.innerHeight || doc.documentElement.clientHeight || 0;
  const anchorRe = /recaptcha\\/(api2|enterprise)\\/anchor/i;
  // First matching list wins (a text node carries one match tag).
  const textRes = [
    ['challenge', new RegExp(${challengeSrc}, 'i')],
    ['rateLimit', new RegExp(${rateLimitSrc}, 'i')],
    ['device', new RegExp(${deviceSrc}, 'i')],
    ['consentNotice', new RegExp(${consentSrc}, 'i')],
  ];
  const matchOf = (s) => {
    for (const pair of textRes) if (pair[1].test(s)) return pair[0];
    return null;
  };

  const factsOf = (el) => {
    let rendered = true;
    let ariaHidden = false;
    let opacityZero = false;
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const cs = win.getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') rendered = false;
      if (cs.opacity === '0') opacityZero = true;
      if (n.getAttribute('aria-hidden') === 'true') ariaHidden = true;
    }
    const r = el.getBoundingClientRect();
    const nonZeroSize = r.width > 0 && r.height > 0;
    const inViewport = r.right > 0 && r.bottom > 0 && r.left < vw && r.top < vh;
    const visible = rendered && !opacityZero && !ariaHidden;
    const src = el.tagName === 'IFRAME' ? (el.getAttribute('src') || '') : '';
    const inBadge = !!(el.closest && el.closest('.grecaptcha-badge'));
    const hiddenAnchor = anchorRe.test(src) && (!nonZeroSize || r.width <= 2 || r.height <= 2 || !visible || !inViewport);
    return {
      rendered: rendered,
      visible: visible,
      inViewport: inViewport,
      nonZeroSize: nonZeroSize,
      ariaHiddenAncestor: ariaHidden,
      isInvisibleRecaptchaBadge: inBadge || hiddenAnchor,
    };
  };

  const refOf = (el) => {
    let ref = el.getAttribute('data-pmh-ref') || el.getAttribute('data-pmh-blk');
    if (!ref) {
      ref = 'pmh-blk-' + counter;
      counter = counter + 1;
      el.setAttribute('data-pmh-blk', ref);
    }
    return ref;
  };

  const refd = Array.from(doc.querySelectorAll('[data-pmh-ref]'));
  for (const el of refd) {
    out.push({ ref: el.getAttribute('data-pmh-ref'), source: 'interactable', tag: el.tagName.toLowerCase(), facts: factsOf(el) });
  }

  const frames = Array.from(doc.querySelectorAll('iframe')).slice(0, 100);
  for (const el of frames) {
    out.push({ ref: refOf(el), source: 'iframe', tag: 'iframe', src: el.getAttribute('src') || '', facts: factsOf(el) });
  }

  const containers = Array.from(doc.querySelectorAll(${containerSel})).slice(0, 100);
  for (const el of containers) {
    out.push({
      ref: refOf(el),
      source: 'container',
      tag: el.tagName.toLowerCase(),
      className: el.getAttribute('class') || '',
      dataSize: el.getAttribute('data-size') || '',
      facts: factsOf(el),
    });
  }

  const inputs = Array.from(doc.querySelectorAll('input, textarea')).slice(0, 300);
  for (const el of inputs) {
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (type === 'hidden') continue;
    const descriptor = [
      el.getAttribute('name'), el.getAttribute('autocomplete'), el.getAttribute('id'),
      el.getAttribute('aria-label'), el.getAttribute('placeholder'),
    ].filter(Boolean).join(' ');
    const autocomplete = el.getAttribute('autocomplete') || '';
    if (!descriptor && !autocomplete) continue;
    out.push({ ref: refOf(el), source: 'input', tag: el.tagName.toLowerCase(), descriptor: descriptor, inputType: type, facts: factsOf(el) });
  }

  if (doc.body) {
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    let seen = 0;
    let matched = 0;
    while (seen < 5000 && matched < 40) {
      const tn = walker.nextNode();
      if (!tn) break;
      seen = seen + 1;
      const raw = (tn.nodeValue || '').replace(/\\s+/g, ' ').trim();
      if (raw.length < 4 || raw.length > 400) continue;
      const match = matchOf(raw);
      if (!match) continue;
      const parent = tn.parentElement;
      if (!parent) continue;
      const tag = parent.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') continue;
      matched = matched + 1;
      out.push({ ref: refOf(parent), source: 'text', tag: tag.toLowerCase(), text: raw.slice(0, 200), match: match, facts: factsOf(parent) });
    }
  }

  return out;
})()`;
}

// ---------------------------------------------------------------------------
// Pure classification (Node side; no browser needed).
// ---------------------------------------------------------------------------

/** Full gate for a captcha challenge: genuinely on screen and not the badge. */
function isOnScreen(f: VisibilityFacts): boolean {
  return (
    f.rendered &&
    f.visible &&
    f.inViewport &&
    f.nonZeroSize &&
    !f.ariaHiddenAncestor &&
    !f.isInvisibleRecaptchaBadge
  );
}

/** Gate for inputs and visible text: rendered, visible, with a real box. */
function isVisibleBox(f: VisibilityFacts): boolean {
  return f.rendered && f.visible && f.nonZeroSize && !f.ariaHiddenAncestor;
}

/**
 * A phone-number input: type=tel, autocomplete tel*, or a phone/mobile
 * descriptor. "Email or phone" identifier fields and email-typed inputs are not
 * a phone step (the agent fills them with the email).
 */
function isPhoneInput(el: RawElement): boolean {
  if (el.inputType === 'password' || el.inputType === 'email') return false;
  const descriptor = el.descriptor ?? '';
  if (EMAIL_DESCRIPTOR.test(descriptor)) return false;
  return el.inputType === 'tel' || PHONE_DESCRIPTOR.test(descriptor);
}

/**
 * Turn raw in-page element data into visibility-gated blocker candidates.
 * Never reads the page title or URL. Elements that fail the gate are dropped.
 */
export function classifyBlockerCandidates(raw: readonly RawElement[]): BlockerCandidate[] {
  const out: BlockerCandidate[] = [];
  const seen = new Set<string>();
  const push = (c: BlockerCandidate): void => {
    const key = `${c.type}:${c.evidenceRef}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(c);
  };

  for (const el of raw) {
    const f = el.facts;
    switch (el.source) {
      case 'iframe': {
        if (!el.src || !CAPTCHA_CHALLENGE_SRC.test(el.src)) break;
        if (!isOnScreen(f)) break;
        push({
          evidenceRef: el.ref,
          type: 'captcha',
          evidence: `visible CAPTCHA challenge iframe (${shortSrc(el.src)})`,
          facts: f,
        });
        break;
      }
      case 'container': {
        if (el.tag === 'button' || el.tag === 'input' || el.tag === 'a') break; // invisible-style trigger
        if ((el.dataSize ?? '').toLowerCase() === 'invisible') break;
        if (!isOnScreen(f)) break;
        push({
          evidenceRef: el.ref,
          type: 'captcha',
          evidence: `visible CAPTCHA widget container (${(el.className ?? '').trim() || 'data-sitekey'})`,
          facts: f,
        });
        break;
      }
      case 'input': {
        if (!isVisibleBox(f)) break;
        const descriptor = el.descriptor ?? '';
        const isPasswordType = el.inputType === 'password';
        if (PAYMENT_AUTOCOMPLETE.test(descriptor) || PAYMENT_DESCRIPTOR.test(descriptor)) {
          push({
            evidenceRef: el.ref,
            type: 'payment',
            evidence: `visible payment field (${descriptor.trim().slice(0, 60)})`,
            facts: f,
          });
        } else if (
          !isPasswordType &&
          (OTP_AUTOCOMPLETE.test(descriptor) || OTP_DESCRIPTOR.test(descriptor))
        ) {
          push({
            evidenceRef: el.ref,
            type: 'code',
            evidence: `visible one-time-code input (${descriptor.trim().slice(0, 60)})`,
            facts: f,
          });
        } else if (isPhoneInput(el)) {
          push({
            evidenceRef: el.ref,
            type: 'phone',
            evidence: `visible phone number input (${(descriptor.trim() || 'type=tel').slice(0, 60)})`,
            facts: f,
          });
        }
        break;
      }
      case 'text': {
        if (!el.text) break;
        if (!isVisibleBox(f)) break;
        if (el.match === 'challenge') {
          push({
            evidenceRef: el.ref,
            type: 'challenge',
            evidence: `visible security check text: "${el.text.slice(0, 120)}"`,
            facts: f,
          });
        }
        if (DEVICE_VERIFICATION_TEXT.test(el.text)) {
          push({
            evidenceRef: el.ref,
            type: 'deviceVerification',
            evidence: `visible text: "${el.text.slice(0, 120)}"`,
            facts: f,
          });
        }
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/** Visibility map keyed by ref; first record per ref wins (interactables come first). */
export function buildVisibilityMap(raw: readonly RawElement[]): Map<string, VisibilityFacts> {
  const map = new Map<string, VisibilityFacts>();
  for (const el of raw) {
    if (!map.has(el.ref)) map.set(el.ref, el.facts);
  }
  return map;
}

function shortSrc(src: string): string {
  try {
    const u = new URL(src, 'https://x.invalid');
    return `${u.host === 'x.invalid' ? '' : u.host}${u.pathname}`.slice(0, 80);
  } catch {
    return src.slice(0, 80);
  }
}

/**
 * A compact signature of the page's interactable state: the URL plus each
 * field's label + whether it's filled. Two turns with the SAME signature means
 * nothing changed (no navigation, no field got filled).
 * (Cheap structural signature of the page.)
 */
export function pageSignature(snap: InteractableSnapshot): string {
  const fields = snap.items
    .filter((it) => it.kind === 'input' || it.kind === 'textarea' || it.kind === 'select')
    .map((it) => `${it.label}:${it.value && it.value.trim() ? '1' : '0'}`)
    .join('|');
  return `${snap.url}#${fields}`;
}

// ---------------------------------------------------------------------------
// Effectful part: capture with bounded retry.
// ---------------------------------------------------------------------------

const MAX_ATTEMPTS = 3;
const RETRY_WAIT_MS = 400;

async function withRetry<T>(what: string, fn: () => Promise<T>): Promise<T | undefined> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await fn();
    } catch (e) {
      console.warn(
        `[analysis] ${what} failed (attempt ${attempt}/${MAX_ATTEMPTS}): ${errorMessage(e)}`,
      );
      if (attempt < MAX_ATTEMPTS) await sleep(RETRY_WAIT_MS);
    }
  }
  return undefined;
}

/**
 * Capture the current environment: interactables, per-element visibility facts,
 * visibility-gated blocker candidates and (with vision) a screenshot.
 * Retries each capture a bounded number of times. Throws only if the DOM
 * capture still fails, so the caller never plans on a partial snapshot. The
 * screenshot degrades to null.
 */
export async function analyzeEnvironment(
  sandbox: BrowserSandbox,
  opts: { vision: boolean },
): Promise<EnvironmentSnapshot> {
  const dom = await withRetry('DOM capture', async () => {
    const interactables = await sandbox.describeInteractables();
    const page = sandbox.getPage();
    if (!page) throw new Error('sandbox page not opened');
    const raw = (await page.evaluate(buildCollectorScript())) as RawElement[];
    return { interactables, raw };
  });
  if (!dom) throw new Error('environment analysis: DOM capture failed after retries');

  let screenshotBase64: string | null = null;
  if (opts.vision) {
    const shot = await withRetry('screenshot capture', () => sandbox.screenshotBase64());
    screenshotBase64 = shot ?? null;
  }

  const { interactables, raw } = dom;
  const blockerCandidates = classifyBlockerCandidates(raw);
  const visibility = buildVisibilityMap(raw);
  // Candidates are always present in the map, even if the collector skipped them.
  for (const c of blockerCandidates)
    if (!visibility.has(c.evidenceRef)) visibility.set(c.evidenceRef, c.facts);

  const nav = readNav(sandbox);
  return {
    url: interactables.url,
    title: interactables.title,
    interactables,
    visibility,
    blockerCandidates,
    screenshotBase64,
    pageSignature: pageSignature(interactables),
    // Visible text matches + the main-frame status only (never title or URL).
    rateLimit: detectRateLimit({ texts: visibleTexts(raw), nav, now: Date.now() }),
    // Consent step from interactable labels + visible consent notices; null means none.
    consent: detectConsentStep({
      url: interactables.url,
      items: interactables.items,
      notices: consentNotices(raw),
    }),
    nav,
  };
}

/** Text of visible text-walker matches (title and URL are never included). */
function visibleTexts(raw: readonly RawElement[]): string[] {
  return raw
    .filter((el) => el.source === 'text' && !!el.text && isVisibleBox(el.facts))
    .map((el) => el.text!);
}

/** Visible "By clicking …, you agree …" notices (title and URL are never included). */
function consentNotices(raw: readonly RawElement[]): string[] {
  return raw
    .filter(
      (el) =>
        el.source === 'text' &&
        !!el.text &&
        isVisibleBox(el.facts) &&
        (el.match === 'consentNotice' || CONSENT_NOTICE_TEXT.test(el.text)),
    )
    .map((el) => el.text!);
}

/** Passive main-frame navigation record; `{ status: null }` when the sandbox has none. */
function readNav(sandbox: BrowserSandbox): NavInfo {
  const s = sandbox as Partial<Pick<BrowserSandbox, 'lastNavigation'>>;
  return typeof s.lastNavigation === 'function' ? s.lastNavigation.call(sandbox) : { status: null };
}

export type { BlockerType };
