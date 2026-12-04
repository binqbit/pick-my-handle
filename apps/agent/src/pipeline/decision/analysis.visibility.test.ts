import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  analyzeEnvironment,
  buildVisibilityMap,
  classifyBlockerCandidates,
  pageSignature,
  type RawElement,
} from './analysis.js';
import type { VisibilityFacts } from './types.js';

const GOOD: VisibilityFacts = {
  rendered: true,
  visible: true,
  inViewport: true,
  nonZeroSize: true,
  ariaHiddenAncestor: false,
  isInvisibleRecaptchaBadge: false,
};

const facts = (over: Partial<VisibilityFacts> = {}): VisibilityFacts => ({ ...GOOD, ...over });

const challenge = (over: Partial<VisibilityFacts> = {}, ref = 'f1'): RawElement => ({
  ref,
  source: 'iframe',
  tag: 'iframe',
  src: 'https://www.google.com/recaptcha/api2/bframe?hl=en',
  facts: facts(over),
});

describe('classifyBlockerCandidates: captcha gating', () => {
  it('visible challenge iframe becomes a candidate', () => {
    const out = classifyBlockerCandidates([challenge()]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: 'captcha', evidenceRef: 'f1' });
  });

  const failing: Array<[string, Partial<VisibilityFacts>]> = [
    ['rendered=false', { rendered: false }],
    ['visible=false', { visible: false }],
    ['inViewport=false', { inViewport: false }],
    ['nonZeroSize=false', { nonZeroSize: false }],
    ['ariaHiddenAncestor=true', { ariaHiddenAncestor: true }],
    ['isInvisibleRecaptchaBadge=true', { isInvisibleRecaptchaBadge: true }],
  ];
  it.each(failing)('is not a candidate when %s', (_n, over) => {
    expect(classifyBlockerCandidates([challenge(over)])).toEqual([]);
  });

  it('combined failing facts are not a candidate', () => {
    expect(
      classifyBlockerCandidates([
        challenge({ visible: false, inViewport: false, ariaHiddenAncestor: true }),
      ]),
    ).toEqual([]);
  });

  it('anchor iframe in the off-screen .grecaptcha-badge is never a candidate', () => {
    const anchor: RawElement = {
      ref: 'a1',
      source: 'iframe',
      tag: 'iframe',
      src: 'https://www.google.com/recaptcha/api2/anchor?k=x',
      facts: facts({ inViewport: false, isInvisibleRecaptchaBadge: true }),
    };
    expect(classifyBlockerCandidates([anchor])).toEqual([]);
    // even with otherwise-good facts the anchor src is not a challenge src
    expect(classifyBlockerCandidates([{ ...anchor, facts: facts() }])).toEqual([]);
  });

  it('visible widget container is a candidate; data-size=invisible is not', () => {
    const base: RawElement = {
      ref: 'c1',
      source: 'container',
      tag: 'div',
      className: 'g-recaptcha',
      dataSize: '',
      facts: facts(),
    };
    expect(classifyBlockerCandidates([base])).toHaveLength(1);
    expect(classifyBlockerCandidates([{ ...base, dataSize: 'invisible' }])).toEqual([]);
    expect(classifyBlockerCandidates([{ ...base, facts: facts({ inViewport: false }) }])).toEqual(
      [],
    );
  });
});

describe('classifyBlockerCandidates: inputs and text', () => {
  const otp = (over: Partial<VisibilityFacts> = {}, inputType = 'text'): RawElement => ({
    ref: 'i1',
    source: 'input',
    tag: 'input',
    descriptor: 'otp autocomplete one-time-code',
    inputType,
    facts: facts(over),
  });
  const pay = (over: Partial<VisibilityFacts> = {}): RawElement => ({
    ref: 'p1',
    source: 'input',
    tag: 'input',
    descriptor: 'cc-number',
    inputType: 'text',
    facts: facts(over),
  });
  const text = (over: Partial<VisibilityFacts> = {}): RawElement => ({
    ref: 't1',
    source: 'text',
    tag: 'p',
    text: 'Scan the QR code with your authenticator',
    facts: facts(over),
  });

  it('visible OTP, payment and device-verification text become candidates', () => {
    const types = classifyBlockerCandidates([otp(), pay(), text()]).map((c) => c.type);
    expect(types).toEqual(['code', 'payment', 'deviceVerification']);
  });

  const hidden: Array<[string, Partial<VisibilityFacts>]> = [
    ['rendered=false', { rendered: false }],
    ['visible=false', { visible: false }],
    ['nonZeroSize=false', { nonZeroSize: false }],
    ['ariaHiddenAncestor=true', { ariaHiddenAncestor: true }],
  ];
  it.each(hidden)('OTP, payment and text need visibility (%s)', (_n, over) => {
    expect(classifyBlockerCandidates([otp(over), pay(over), text(over)])).toEqual([]);
  });

  it('password-type inputs are not code candidates', () => {
    expect(classifyBlockerCandidates([otp({}, 'password')])).toEqual([]);
  });
});

describe('buildVisibilityMap', () => {
  it('first record per ref wins', () => {
    const a = facts();
    const b = facts({ visible: false });
    const map = buildVisibilityMap([
      { ref: 'x', source: 'interactable', facts: a },
      { ref: 'x', source: 'iframe', facts: b },
      { ref: 'y', source: 'input', facts: b },
    ]);
    expect(map.size).toBe(2);
    expect(map.get('x')).toBe(a);
    expect(map.get('y')).toBe(b);
  });
});

describe('pageSignature', () => {
  it('combines url and filled state of fields only', () => {
    const snap = {
      url: 'https://a.test/',
      title: 't',
      items: [
        { kind: 'input', label: 'Email', value: 'a@b.c' },
        { kind: 'textarea', label: 'Bio', value: '  ' },
        { kind: 'select', label: 'Country', value: '' },
        { kind: 'button', label: 'Go', value: 'x' },
      ],
    };
    expect(pageSignature(snap as never)).toBe('https://a.test/#Email:1|Bio:0|Country:0');
  });
});

describe('analyzeEnvironment', () => {
  const snapshot = (over: Record<string, unknown> = {}) => ({
    url: 'https://a.test/',
    title: 'captcha',
    items: [{ kind: 'input', label: 'Email', value: '' }],
    ...over,
  });

  function fakeSandbox(opts: {
    raw?: RawElement[];
    domFailures?: number;
    shotFails?: boolean;
    snap?: Record<string, unknown>;
  }) {
    let domCalls = 0;
    const describeInteractables = vi.fn(async () => {
      domCalls++;
      if (domCalls <= (opts.domFailures ?? 0)) throw new Error('dom boom');
      return snapshot(opts.snap);
    });
    const evaluate = vi.fn(async () => opts.raw ?? []);
    const screenshotBase64 = vi.fn(async () => {
      if (opts.shotFails) throw new Error('shot boom');
      return 'BASE64';
    });
    const sandbox = { describeInteractables, getPage: () => ({ evaluate }), screenshotBase64 };
    return { sandbox: sandbox as never, describeInteractables, evaluate, screenshotBase64 };
  }

  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.useFakeTimers();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    warn.mockRestore();
  });

  it('vision on returns the screenshot', async () => {
    const f = fakeSandbox({ raw: [challenge()] });
    const snap = await analyzeEnvironment(f.sandbox, { vision: true });
    expect(snap.screenshotBase64).toBe('BASE64');
    expect(snap.blockerCandidates).toHaveLength(1);
    expect(snap.visibility.get('f1')).toEqual(GOOD);
  });

  it('vision off yields null and does not call the screenshot function', async () => {
    const f = fakeSandbox({});
    const snap = await analyzeEnvironment(f.sandbox, { vision: false });
    expect(snap.screenshotBase64).toBeNull();
    expect(f.screenshotBase64).not.toHaveBeenCalled();
  });

  it('DOM capture failing twice then succeeding returns a snapshot', async () => {
    const f = fakeSandbox({ domFailures: 2 });
    const p = analyzeEnvironment(f.sandbox, { vision: false });
    await vi.runAllTimersAsync();
    const snap = await p;
    expect(f.describeInteractables).toHaveBeenCalledTimes(3);
    expect(snap.url).toBe('https://a.test/');
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('DOM capture failing every time throws', async () => {
    const f = fakeSandbox({ domFailures: 99 });
    const p = analyzeEnvironment(f.sandbox, { vision: false });
    const assertion = expect(p).rejects.toThrow(/DOM capture failed/);
    await vi.runAllTimersAsync();
    await assertion;
    expect(f.describeInteractables).toHaveBeenCalledTimes(3);
  });

  it('screenshot failing every time degrades to null', async () => {
    const f = fakeSandbox({ shotFails: true });
    const p = analyzeEnvironment(f.sandbox, { vision: true });
    await vi.runAllTimersAsync();
    const snap = await p;
    expect(snap.screenshotBase64).toBeNull();
    expect(f.screenshotBase64).toHaveBeenCalledTimes(3);
  });

  it('keywords only in title/url never create a candidate', async () => {
    const f = fakeSandbox({
      raw: [],
      snap: { url: 'https://recaptcha.test/captcha', title: 'recaptcha captcha' },
    });
    const snap = await analyzeEnvironment(f.sandbox, { vision: false });
    expect(snap.blockerCandidates).toEqual([]);
  });
});
