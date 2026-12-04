import { describe, expect, it } from 'vitest';
import type { Interactable } from '../../sandbox/browserSandbox.js';
import {
  consumeGrant,
  detectConsentStep,
  grants,
  isConsentAction,
  isConsentLabel,
  pageKeyOf,
} from './consent.js';
import type { ConsentGrant } from './types.js';

const URL_ = 'https://example.test/signup?step=2#x';
const btn = (ref: string, label: string): Interactable => ({ ref, kind: 'button', label });
const checkbox = (ref: string, label: string): Interactable => ({
  ref,
  kind: 'input',
  label,
  inputType: 'checkbox',
});
const email: Interactable = { ref: 'pmh1', kind: 'input', label: 'Email', inputType: 'email' };

describe('isConsentLabel', () => {
  it.each([
    'Create account',
    'Create an account',
    'Sign up',
    'SIGN UP',
    ' Signup ',
    'Agree and join',
    'I agree',
    'Register',
    'Join now',
    'Accept the terms',
  ])('%s is consent', (label) => expect(isConsentLabel(label)).toBe(true));

  it.each([
    'Sign up with email',
    'Continue with Google',
    'Use email instead',
    'Accept all',
    'Next',
    'Continue',
    'Sign in',
    '',
  ])('%s is not consent', (label) => expect(isConsentLabel(label)).toBe(false));
});

describe('detectConsentStep', () => {
  it('returns null on a page without consent elements', () => {
    expect(
      detectConsentStep({
        url: URL_,
        items: [email, btn('pmh2', 'Next'), btn('pmh3', 'Accept all')],
        notices: [],
      }),
    ).toBeNull();
  });

  it('finds a final Create account button, keyed by origin + pathname', () => {
    const step = detectConsentStep({
      url: URL_,
      items: [email, btn('pmh2', 'Create account')],
      notices: [],
    });
    expect(step).toEqual({
      pageKey: 'https://example.test/signup',
      items: [{ ref: 'pmh2', label: 'Create account', kind: 'button' }],
    });
  });

  it('finds a ToS checkbox but not an unrelated checkbox', () => {
    const step = detectConsentStep({
      url: URL_,
      items: [
        checkbox('pmh3', 'I agree to the Terms of Service'),
        checkbox('pmh4', 'Send me news'),
        btn('pmh2', 'Next'),
      ],
      notices: [],
    });
    expect(step?.items).toEqual([
      { ref: 'pmh3', label: 'I agree to the Terms of Service', kind: 'checkbox' },
    ]);
  });

  it('treats the advance button under a visible consent notice as implied consent', () => {
    const notice = 'By clicking Next, you agree to our Terms';
    const step = detectConsentStep({
      url: URL_,
      items: [email, btn('pmh2', 'Next'), btn('pmh5', 'Back')],
      notices: [notice],
    });
    expect(step?.items).toEqual([{ ref: 'pmh2', label: 'Next', kind: 'button' }]);
    expect(step?.notice).toBe(notice);
  });

  it('leaves Next neutral when there is no notice', () => {
    expect(detectConsentStep({ url: URL_, items: [btn('pmh2', 'Next')], notices: [] })).toBeNull();
  });
});

describe('isConsentAction / grants', () => {
  const consent = detectConsentStep({
    url: URL_,
    items: [
      checkbox('pmh3', 'I agree to the Terms'),
      btn('pmh2', 'Create account'),
      btn('pmh6', 'Next'),
    ],
    notices: [],
  })!;
  const grant = (over: Partial<ConsentGrant> = {}): ConsentGrant => ({
    pageKey: consent.pageKey,
    labels: ['I agree to the Terms', 'Create account'],
    used: false,
    ...over,
  });

  it('only click/fill/select on a consent ref is a consent action', () => {
    expect(isConsentAction({ kind: 'click', ref: 'pmh2' }, consent)).toBe(true);
    expect(isConsentAction({ kind: 'click', ref: 'pmh6' }, consent)).toBe(false);
    expect(isConsentAction({ kind: 'scroll', ref: 'pmh2' }, consent)).toBe(false);
    expect(isConsentAction({ kind: 'click', ref: 'pmh2' }, null)).toBe(false);
  });

  it('a matching unused grant covers the action; no grant, other page or used grant does not', () => {
    const click = { kind: 'click' as const, ref: 'pmh2' };
    expect(grants(grant(), click, consent)).toBe(true);
    expect(grants(undefined, click, consent)).toBe(false);
    expect(grants(grant({ pageKey: 'https://other.test/signup' }), click, consent)).toBe(false);
    expect(grants(grant({ used: true }), click, consent)).toBe(false);
    expect(grants(grant({ labels: ['I agree to the Terms'] }), click, consent)).toBe(false);
  });

  it('each granted label is performed once, then the grant is used', () => {
    const g = grant();
    const applied = new Set<string>();
    const click = { kind: 'click' as const, ref: 'pmh2' };
    expect(grants(g, click, consent, applied)).toBe(true);
    consumeGrant(g, 'Create account', applied);
    expect(grants(g, click, consent, applied)).toBe(false);
    expect(g.used).toBe(false);
    consumeGrant(g, 'I agree to the Terms', applied);
    expect(g.used).toBe(true);
    expect(grants(g, { kind: 'click', ref: 'pmh3' }, consent, applied)).toBe(false);
  });
});

describe('pageKeyOf', () => {
  it('drops query and hash; keeps an unparsable string as is', () => {
    expect(pageKeyOf('https://a.test/x/y?q=1#h')).toBe('https://a.test/x/y');
    expect(pageKeyOf('not a url')).toBe('not a url');
  });
});
