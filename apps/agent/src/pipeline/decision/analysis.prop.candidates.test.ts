import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { classifyBlockerCandidates, type RawElement } from './analysis.js';
import type { VisibilityFacts } from './types.js';

/**
 * **Feature: agent-decision-rework, Property 3: Hidden or title/URL-only blocker keywords never become candidates**
 *
 * **Validates: Requirements 1.3, 2.2**
 */

const VISIBLE: VisibilityFacts = {
  rendered: true,
  visible: true,
  inViewport: true,
  nonZeroSize: true,
  ariaHiddenAncestor: false,
  isInvisibleRecaptchaBadge: false,
};

type Disq = (f: VisibilityFacts) => VisibilityFacts;

const commonDisq: Disq[] = [
  (f) => ({ ...f, rendered: false, visible: false }), // display:none
  (f) => ({ ...f, ariaHiddenAncestor: true, visible: false }), // aria-hidden ancestor
  (f) => ({ ...f, nonZeroSize: false }), // zero size
  (f) => ({ ...f, visible: false }), // opacity 0
];
const captchaOnlyDisq: Disq[] = [
  (f) => ({ ...f, inViewport: false }), // off-viewport
  (f) => ({ ...f, isInvisibleRecaptchaBadge: true }), // invisible badge
];

const disqualified = (extra: Disq[]): fc.Arbitrary<VisibilityFacts> =>
  fc.constantFrom(...commonDisq, ...extra).map((d) => d(VISIBLE));

const challengeSrc = fc.constantFrom(
  'https://www.google.com/recaptcha/api2/bframe?hl=en',
  'https://www.google.com/recaptcha/enterprise/bframe',
  'https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html',
  'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/turnstile',
);
const containerClass = fc.constantFrom('g-recaptcha', 'h-captcha', 'cf-turnstile');
const otpDescriptor = fc.constantFrom('otp', 'one-time-code', 'verification_code', 'one time');
const paymentDescriptor = fc.constantFrom(
  'cc-number',
  'cc-csc',
  'credit card',
  'cvv',
  'card number',
);
const deviceText = fc.constantFrom(
  'Scan the QR code to continue',
  'Check your phone',
  'Enter your two-factor code',
  'Open the Authenticator app',
  'Verify your identity',
);

const hiddenIframe = fc
  .tuple(challengeSrc, disqualified(captchaOnlyDisq))
  .map(([src, facts]): RawElement => ({ ref: '', source: 'iframe', tag: 'iframe', src, facts }));
const hiddenContainer = fc
  .tuple(containerClass, disqualified(captchaOnlyDisq))
  .map(([className, facts]): RawElement => ({
    ref: '',
    source: 'container',
    tag: 'div',
    className,
    facts,
  }));
const hiddenOtp = fc
  .tuple(otpDescriptor, disqualified([]))
  .map(([descriptor, facts]): RawElement => ({
    ref: '',
    source: 'input',
    tag: 'input',
    descriptor,
    inputType: 'text',
    facts,
  }));
const hiddenPayment = fc
  .tuple(paymentDescriptor, disqualified([]))
  .map(([descriptor, facts]): RawElement => ({
    ref: '',
    source: 'input',
    tag: 'input',
    descriptor,
    inputType: 'text',
    facts,
  }));
const hiddenDeviceText = fc
  .tuple(deviceText, disqualified([]))
  .map(([text, facts]): RawElement => ({ ref: '', source: 'text', tag: 'p', text, facts }));

const hiddenElements = fc
  .array(fc.oneof(hiddenIframe, hiddenContainer, hiddenOtp, hiddenPayment, hiddenDeviceText), {
    maxLength: 12,
  })
  .map((els) => els.map((e, i) => ({ ...e, ref: `pmh-blk-${i}` })));

describe('Property 3: Hidden or title/URL-only blocker keywords never become candidates', () => {
  it('yields no candidates when every keyword element has disqualifying facts', () => {
    fc.assert(
      fc.property(hiddenElements, (els) => {
        expect(classifyBlockerCandidates(els)).toEqual([]);
      }),
      { numRuns: 200 },
    );
  });

  it('does not let hidden keyword elements add candidates alongside a visible one', () => {
    fc.assert(
      fc.property(hiddenElements, (els) => {
        const visible: RawElement = {
          ref: 'visible-1',
          source: 'iframe',
          tag: 'iframe',
          src: 'https://www.google.com/recaptcha/api2/bframe',
          facts: VISIBLE,
        };
        const result = classifyBlockerCandidates([...els, visible]);
        expect(result.map((c) => c.evidenceRef)).toEqual(['visible-1']);
      }),
      { numRuns: 100 },
    );
  });

  it('is independent of page title/url: non-element keywords produce no candidates', () => {
    // Title/URL are not inputs; plain elements without keyword data yield nothing.
    fc.assert(
      fc.property(fc.string(), fc.webUrl(), (title, url) => {
        const plain: RawElement[] = [
          { ref: 'a', source: 'interactable', tag: 'button', facts: VISIBLE },
          {
            ref: 'b',
            source: 'input',
            tag: 'input',
            descriptor: 'username',
            inputType: 'text',
            facts: VISIBLE,
          },
        ];
        void title;
        void url;
        expect(classifyBlockerCandidates(plain)).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });

  it('converse sanity: fully visible challenge elements are candidates', () => {
    fc.assert(
      fc.property(
        challengeSrc,
        otpDescriptor,
        paymentDescriptor,
        deviceText,
        (src, otp, pay, text) => {
          const els: RawElement[] = [
            { ref: 'f', source: 'iframe', tag: 'iframe', src, facts: VISIBLE },
            {
              ref: 'o',
              source: 'input',
              tag: 'input',
              descriptor: otp,
              inputType: 'text',
              facts: VISIBLE,
            },
            {
              ref: 'p',
              source: 'input',
              tag: 'input',
              descriptor: pay,
              inputType: 'text',
              facts: VISIBLE,
            },
            { ref: 't', source: 'text', tag: 'p', text, facts: VISIBLE },
          ];
          const types = new Map(classifyBlockerCandidates(els).map((c) => [c.evidenceRef, c.type]));
          expect(types.get('f')).toBe('captcha');
          expect(types.get('o')).toBeDefined();
          expect(types.get('p')).toBe('payment');
          expect(types.get('t')).toBe('deviceVerification');
        },
      ),
      { numRuns: 100 },
    );
  });
});
