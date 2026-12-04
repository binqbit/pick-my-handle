import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  classifyBlockerCandidates,
  DEVICE_VERIFICATION_TEXT,
  type RawElement,
} from './analysis.js';
import type { BlockerCandidate, VisibilityFacts } from './types.js';

/**
 * **Feature: agent-compliance-alignment, Property 2: Preservation**
 * Classifier behaviour outside the bug condition is unchanged, and the
 * Reddit-style false CAPTCHA never becomes a candidate.
 *
 * **Validates: Requirements 3.7, 3.11**
 */

// ---------------------------------------------------------------------------
// Oracle: verbatim copy of classifyBlockerCandidates from the UNFIXED code.
// ---------------------------------------------------------------------------

const V0_CAPTCHA_CHALLENGE_SRC =
  /recaptcha\/api2\/bframe|recaptcha\/enterprise\/bframe|hcaptcha\.com\/captcha|newassets\.hcaptcha\.com|challenges\.cloudflare\.com|turnstile/i;
const V0_OTP_DESCRIPTOR = /otp|verif|one.?time/i;
const V0_OTP_AUTOCOMPLETE = /one-time-code/i;
const V0_PAYMENT_AUTOCOMPLETE = /cc-number|cc-csc|cc-exp/i;
const V0_PAYMENT_DESCRIPTOR = /\bcard|credit.?card|cvc|cvv|security.?code/i;
const V0_DEVICE_VERIFICATION_TEXT = new RegExp(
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

function v0IsOnScreen(f: VisibilityFacts): boolean {
  return (
    f.rendered &&
    f.visible &&
    f.inViewport &&
    f.nonZeroSize &&
    !f.ariaHiddenAncestor &&
    !f.isInvisibleRecaptchaBadge
  );
}

function v0IsVisibleBox(f: VisibilityFacts): boolean {
  return f.rendered && f.visible && f.nonZeroSize && !f.ariaHiddenAncestor;
}

function v0ShortSrc(src: string): string {
  try {
    const u = new URL(src, 'https://x.invalid');
    return `${u.host === 'x.invalid' ? '' : u.host}${u.pathname}`.slice(0, 80);
  } catch {
    return src.slice(0, 80);
  }
}

function classifyBlockerCandidates_v0(raw: readonly RawElement[]): BlockerCandidate[] {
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
        if (!el.src || !V0_CAPTCHA_CHALLENGE_SRC.test(el.src)) break;
        if (!v0IsOnScreen(f)) break;
        push({
          evidenceRef: el.ref,
          type: 'captcha',
          evidence: `visible CAPTCHA challenge iframe (${v0ShortSrc(el.src)})`,
          facts: f,
        });
        break;
      }
      case 'container': {
        if (el.tag === 'button' || el.tag === 'input' || el.tag === 'a') break;
        if ((el.dataSize ?? '').toLowerCase() === 'invisible') break;
        if (!v0IsOnScreen(f)) break;
        push({
          evidenceRef: el.ref,
          type: 'captcha',
          evidence: `visible CAPTCHA widget container (${(el.className ?? '').trim() || 'data-sitekey'})`,
          facts: f,
        });
        break;
      }
      case 'input': {
        if (!v0IsVisibleBox(f)) break;
        const descriptor = el.descriptor ?? '';
        const isPasswordType = el.inputType === 'password';
        if (V0_PAYMENT_AUTOCOMPLETE.test(descriptor) || V0_PAYMENT_DESCRIPTOR.test(descriptor)) {
          push({
            evidenceRef: el.ref,
            type: 'payment',
            evidence: `visible payment field (${descriptor.trim().slice(0, 60)})`,
            facts: f,
          });
        } else if (
          !isPasswordType &&
          (V0_OTP_AUTOCOMPLETE.test(descriptor) || V0_OTP_DESCRIPTOR.test(descriptor))
        ) {
          push({
            evidenceRef: el.ref,
            type: 'code',
            evidence: `visible one-time-code input (${descriptor.trim().slice(0, 60)})`,
            facts: f,
          });
        }
        break;
      }
      case 'text': {
        if (!el.text || !V0_DEVICE_VERIFICATION_TEXT.test(el.text)) break;
        if (!v0IsVisibleBox(f)) break;
        push({
          evidenceRef: el.ref,
          type: 'deviceVerification',
          evidence: `visible text: "${el.text.slice(0, 120)}"`,
          facts: f,
        });
        break;
      }
      default:
        break;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Inputs outside the bug condition: no challenge / rate-limit / consent-notice
// text and no phone input (regexes from design.md, used only as a filter).
// ---------------------------------------------------------------------------

const PLATFORM_CHALLENGE_TEXT =
  /unusual activity|suspicious activity|(are you|verify (that )?you('re| are)) (a )?(human|robot)|not a robot|checking (if the site connection is secure|your browser)|press and hold|(your )?account (has been |is )?(locked|suspended|disabled|restricted)|we('ve)? (detected|noticed) (unusual|suspicious)/i;
const RATE_LIMIT_TEXT =
  /too many (attempts|requests|tries|sign.?ups)|rate.?limit|try again (later|in \d+ ?(seconds?|minutes?|hours?))|you('ve| have) been (temporarily )?(blocked|limited)|slow down/i;
const CONSENT_NOTICE_TEXT =
  /by (clicking|continuing|signing up|creating|registering|tapping|joining).{0,80}(agree|accept|terms|polic)/i;
const PHONE_DESCRIPTOR = /phone|mobile|\btel/i;

function outsideBugCondition(el: RawElement): boolean {
  const text = el.text ?? '';
  if (
    PLATFORM_CHALLENGE_TEXT.test(text) ||
    RATE_LIMIT_TEXT.test(text) ||
    CONSENT_NOTICE_TEXT.test(text)
  )
    return false;
  if (
    el.source === 'input' &&
    (el.inputType === 'tel' || PHONE_DESCRIPTOR.test(el.descriptor ?? ''))
  )
    return false;
  return true;
}

const VISIBLE: VisibilityFacts = {
  rendered: true,
  visible: true,
  inViewport: true,
  nonZeroSize: true,
  ariaHiddenAncestor: false,
  isInvisibleRecaptchaBadge: false,
};

const factsArb: fc.Arbitrary<VisibilityFacts> = fc.oneof(
  { weight: 2, arbitrary: fc.constant(VISIBLE) },
  {
    weight: 3,
    arbitrary: fc.record({
      rendered: fc.boolean(),
      visible: fc.boolean(),
      inViewport: fc.boolean(),
      nonZeroSize: fc.boolean(),
      ariaHiddenAncestor: fc.boolean(),
      isInvisibleRecaptchaBadge: fc.boolean(),
    }),
  },
);

const srcArb = fc.oneof(
  fc.constantFrom(
    'https://www.google.com/recaptcha/api2/bframe?hl=en',
    'https://www.google.com/recaptcha/api2/anchor?ar=1',
    'https://www.google.com/recaptcha/enterprise/bframe',
    'https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html',
    'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/turnstile',
    'https://www.youtube.com/embed/xyz',
    'https://accounts.example.test/frame',
    '',
  ),
  fc.webUrl(),
);

const descriptorArb = fc.oneof(
  fc.constantFrom(
    'username',
    'email',
    'password new-password',
    'otp',
    'one-time-code',
    'verification_code',
    'cc-number',
    'cc-csc',
    'credit card',
    'cvv',
    'card number',
    'security code',
    'display name',
    'bio',
  ),
  fc.string({ maxLength: 20 }),
);

const textArb = fc.oneof(
  fc.constantFrom(
    'Scan the QR code to continue',
    'Check your phone',
    'Enter your two-factor code',
    'Open the Authenticator app',
    'Verify your identity',
    "Confirm it's you",
    'Pick a username',
    'This site is protected by reCAPTCHA',
    'captcha required',
  ),
  fc.string({ maxLength: 40 }),
);

const tagArb = fc.constantFrom('div', 'span', 'button', 'input', 'a', 'p', 'h2');

/** Device-matching text carries `match: 'device'` (the field the fix adds); v0 ignores it. */
function withDeviceMatch(el: RawElement): RawElement {
  if (el.source === 'text' && el.text && DEVICE_VERIFICATION_TEXT.test(el.text)) {
    return { ...el, match: 'device' } as RawElement;
  }
  return el;
}

const rawElementArb: fc.Arbitrary<RawElement> = fc
  .oneof(
    fc.record({ source: fc.constant('interactable' as const), tag: tagArb, facts: factsArb }),
    fc.record({
      source: fc.constant('iframe' as const),
      tag: fc.constant('iframe'),
      src: srcArb,
      facts: factsArb,
    }),
    fc.record({
      source: fc.constant('container' as const),
      tag: tagArb,
      className: fc.constantFrom('g-recaptcha', 'h-captcha', 'cf-turnstile', ''),
      dataSize: fc.constantFrom('', 'invisible', 'normal', 'compact', 'INVISIBLE'),
      facts: factsArb,
    }),
    fc.record({
      source: fc.constant('input' as const),
      tag: fc.constantFrom('input', 'textarea'),
      descriptor: descriptorArb,
      inputType: fc.constantFrom('text', 'email', 'password', 'number'),
      facts: factsArb,
    }),
    fc.record({
      source: fc.constant('text' as const),
      tag: tagArb,
      text: textArb,
      facts: factsArb,
    }),
  )
  .map((e) => ({ ref: '', ...e }) as RawElement);

const rawListArb = fc
  .array(rawElementArb, { maxLength: 15 })
  .map((els) => els.filter(outsideBugCondition))
  // Some refs repeat on purpose to exercise the de-duplication.
  .chain((els) =>
    fc
      .array(fc.integer({ min: 0, max: Math.max(0, els.length - 1) }), {
        minLength: els.length,
        maxLength: els.length,
      })
      .map((ids) => els.map((e, i) => withDeviceMatch({ ...e, ref: `pmh-blk-${ids[i]}` }))),
  );

describe('Property 2 (preservation): classifier equivalence outside the bug condition', () => {
  it('classifyBlockerCandidates(raw) equals the unfixed classifier', () => {
    fc.assert(
      fc.property(rawListArb, (raw) => {
        expect(classifyBlockerCandidates(raw)).toEqual(classifyBlockerCandidates_v0(raw));
      }),
      { numRuns: 300 },
    );
  });
});

// ---------------------------------------------------------------------------
// Reddit-style false CAPTCHA: the word is only in the title/URL or in elements
// that are not on screen. Zero candidates.
// ---------------------------------------------------------------------------

type Placement =
  | 'title'
  | 'url'
  | 'displayNone'
  | 'opacity0'
  | 'ariaHidden'
  | 'grecaptchaBadge'
  | 'dataSizeInvisible';

const PLACEMENTS: Placement[] = [
  'title',
  'url',
  'displayNone',
  'opacity0',
  'ariaHidden',
  'grecaptchaBadge',
  'dataSizeInvisible',
];

const CHALLENGE_SRC = fc.constantFrom(
  'https://www.google.com/recaptcha/api2/bframe?hl=en',
  'https://www.google.com/recaptcha/api2/anchor?ar=1',
  'https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html',
);

function factsFor(p: Placement): VisibilityFacts {
  switch (p) {
    case 'displayNone':
      return { ...VISIBLE, rendered: false, visible: false, nonZeroSize: false };
    case 'opacity0':
      return { ...VISIBLE, visible: false };
    case 'ariaHidden':
      return { ...VISIBLE, visible: false, ariaHiddenAncestor: true };
    case 'grecaptchaBadge':
      return { ...VISIBLE, isInvisibleRecaptchaBadge: true };
    default:
      return VISIBLE;
  }
}

/** Raw elements for one placement of the word "captcha". */
function placementRaw(
  p: Placement,
  kind: 'iframe' | 'container' | 'text',
  src: string,
  i: number,
): RawElement[] {
  const ref = `pmh-blk-${i}`;
  if (p === 'title' || p === 'url') return []; // title/URL are never collected as elements
  if (p === 'dataSizeInvisible') {
    return [
      {
        ref,
        source: 'container',
        tag: 'div',
        className: 'g-recaptcha',
        dataSize: 'invisible',
        facts: VISIBLE,
      },
    ];
  }
  const facts = factsFor(p);
  if (kind === 'iframe') return [{ ref, source: 'iframe', tag: 'iframe', src, facts }];
  if (kind === 'container')
    return [{ ref, source: 'container', tag: 'div', className: 'g-recaptcha', facts }];
  return [{ ref, source: 'text', tag: 'div', text: 'captcha required', facts }];
}

/** The rest of a Reddit-like signup page: visible, harmless elements. */
const REDDIT_PAGE: RawElement[] = [
  { ref: 'pmh1', source: 'interactable', tag: 'button', facts: VISIBLE },
  { ref: 'pmh4', source: 'interactable', tag: 'input', facts: VISIBLE },
  {
    ref: 'pmh4',
    source: 'input',
    tag: 'input',
    descriptor: 'email',
    inputType: 'email',
    facts: VISIBLE,
  },
  {
    ref: 'pmh-blk-t',
    source: 'text',
    tag: 'p',
    text: 'This site is protected by reCAPTCHA',
    facts: VISIBLE,
  },
];

describe('Property 2 (preservation): Reddit false CAPTCHA yields no candidates', () => {
  it('captcha word × placement (title, URL, display:none, opacity:0, aria-hidden, .grecaptcha-badge, data-size=invisible) → 0 candidates', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.tuple(
            fc.constantFrom(...PLACEMENTS),
            fc.constantFrom('iframe' as const, 'container' as const, 'text' as const),
            CHALLENGE_SRC,
          ),
          { minLength: 1, maxLength: 7 },
        ),
        (placements) => {
          const raw = [
            ...REDDIT_PAGE,
            ...placements.flatMap(([p, k, src], i) => placementRaw(p, k, src, i)),
          ];
          expect(classifyBlockerCandidates(raw)).toEqual([]);
          expect(classifyBlockerCandidates_v0(raw)).toEqual([]);
        },
      ),
      { numRuns: 200 },
    );
  });
});
