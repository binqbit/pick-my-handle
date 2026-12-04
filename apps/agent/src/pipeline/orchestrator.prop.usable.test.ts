import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { BrowserSandbox } from '../sandbox/browserSandbox.js';
import { checkAccountUsable, decideAccountUsable } from './orchestrator.js';
import {
  CAPTCHA_CHALLENGE_SRC,
  FAKE_SCREENSHOT,
  fakeSandbox,
  inputItem,
  rawBadgeIframe,
  rawIframe,
  visibleFacts,
} from './decision/pipeline.testkit.js';
import type { RawElement } from './decision/analysis.js';

/**
 * **Feature: agent-decision-rework, Property 18: Completion check is always preceded by fresh analysis and verification state**
 *
 * **Validates: Requirements 7.1, 7.2, 7.3**
 */

const NUM_RUNS = 100;

type Ev = string;

interface Scenario {
  url: string;
  blocker: boolean;
  error: boolean;
  signedIn: boolean;
  probeUrl: string | null;
}

/** Fake sandbox with an event log, built on the shared testkit fake. */
function makeEnv(sc: Scenario, opts: { failAnalysis?: boolean } = {}) {
  const events: Ev[] = [];
  const navigations: string[] = [];
  const raw: RawElement[] = [rawBadgeIframe()];
  if (sc.blocker) raw.push(rawIframe('pmh-blk-1', CAPTCHA_CHALLENGE_SRC, visibleFacts()));
  const base = fakeSandbox({ url: sc.url, interactables: [inputItem('r1', 'Name')], raw });
  let current = sc.url;
  const impl = base.sandbox as unknown as Record<string, unknown>;
  const baseDescribe = (impl.describeInteractables as () => Promise<unknown>).bind(impl);
  const page = (impl.getPage as () => { evaluate: (s: string) => Promise<unknown> })();
  const sandbox = {
    ...impl,
    async describeInteractables() {
      events.push('describe');
      if (opts.failAnalysis) throw new Error('boom');
      return baseDescribe();
    },
    getPage() {
      return {
        evaluate: async (s: string) => {
          events.push('collect');
          return page.evaluate(s);
        },
      };
    },
    async screenshotBase64() {
      return FAKE_SCREENSHOT;
    },
    async hasErrorState() {
      events.push('hasErrorState');
      return { error: sc.error };
    },
    currentUrl() {
      return current;
    },
    async run(cmd: { kind: string; url?: string }) {
      events.push(`run:${cmd.kind}`);
      if (cmd.kind === 'navigate') {
        navigations.push(cmd.url ?? '');
        current = cmd.url ?? current;
      }
    },
    async waitReady() {
      return true;
    },
  } as unknown as BrowserSandbox;
  const looksSignedIn = async () => {
    events.push('looksSignedIn');
    return sc.signedIn;
  };
  return { sandbox, events, navigations, looksSignedIn };
}

const urlArb = fc.constantFrom(
  'https://example.test/home',
  'https://example.test/signup',
  'https://example.test/login',
  'https://mail.example.test/inbox',
  'https://example.test/verify?x=1',
  'about:blank',
);
const probeArb = fc.option(
  fc.constantFrom('https://example.test/settings', 'https://example.test/me'),
  {
    nil: null,
  },
);
const scenarioArb: fc.Arbitrary<Scenario> = fc.record({
  url: urlArb,
  blocker: fc.boolean(),
  error: fc.boolean(),
  signedIn: fc.boolean(),
  probeUrl: probeArb,
});

describe('Property 18: completion check precedes with fresh analysis and verification state', () => {
  afterEach(() => vi.restoreAllMocks());

  it('ok:true implies fresh analysis (collector) and hasErrorState were consulted first', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (sc) => {
        const env = makeEnv(sc);
        const res = await checkAccountUsable(env.sandbox, {
          probeUrl: sc.probeUrl,
          looksSignedIn: env.looksSignedIn,
        });
        if (res.ok) {
          const d = env.events.indexOf('describe');
          const c = env.events.indexOf('collect');
          const e = env.events.indexOf('hasErrorState');
          expect(d).toBeGreaterThanOrEqual(0);
          expect(c).toBeGreaterThan(d);
          expect(e).toBeGreaterThan(c);
          const firstNav = env.events.indexOf('run:navigate');
          if (firstNav >= 0) expect(firstNav).toBeGreaterThan(e);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('never ok with a blocker, an error state or a not-signed-in page; looksSignedIn skipped on error/blocker', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (sc) => {
        const env = makeEnv(sc);
        const res = await checkAccountUsable(env.sandbox, {
          probeUrl: sc.probeUrl,
          looksSignedIn: env.looksSignedIn,
        });
        if (sc.blocker || sc.error || !sc.signedIn) expect(res.ok).toBe(false);
        if (sc.blocker || sc.error) expect(env.events).not.toContain('looksSignedIn');
        else expect(env.events).toContain('looksSignedIn');
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('only navigates when the current page already looks signed in with an ok first decision', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (sc) => {
        const env = makeEnv(sc);
        await checkAccountUsable(env.sandbox, {
          probeUrl: sc.probeUrl,
          looksSignedIn: env.looksSignedIn,
        });
        if (env.navigations.length > 0) {
          expect(sc.probeUrl).not.toBeNull();
          expect(sc.error).toBe(false);
          expect(sc.blocker).toBe(false);
          expect(sc.signedIn).toBe(true);
          expect(env.navigations[0]).toBe(sc.probeUrl);
        }
        if (!sc.probeUrl) expect(env.navigations).toEqual([]);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('a failed analysis yields ok:false and nothing else happens', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => {
      fn();
      return 0;
    }) as unknown as typeof setTimeout);
    await fc.assert(
      fc.asyncProperty(scenarioArb, fc.boolean(), async (sc, vision) => {
        const env = makeEnv(sc, { failAnalysis: true });
        const res = await checkAccountUsable(env.sandbox, {
          probeUrl: sc.probeUrl,
          looksSignedIn: env.looksSignedIn,
          vision,
        });
        expect(res.ok).toBe(false);
        expect(env.navigations).toEqual([]);
        expect(env.events).not.toContain('looksSignedIn');
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('decideAccountUsable is pure, deterministic and total', () => {
    const candidate = {
      evidenceRef: 'r',
      type: 'captcha' as const,
      evidence: 'e',
      facts: visibleFacts(),
    };
    fc.assert(
      fc.property(
        fc.string(),
        fc.integer({ min: 0, max: 3 }),
        fc.boolean(),
        fc.boolean(),
        (url, n, err, signed) => {
          const env = { url, blockerCandidates: Array.from({ length: n }, () => candidate) };
          const snapshot = JSON.stringify(env);
          const a = decideAccountUsable(env, err, signed);
          const b = decideAccountUsable(env, err, signed);
          expect(a).toEqual(b);
          expect(JSON.stringify(env)).toBe(snapshot);
          expect(typeof a.ok).toBe('boolean');
          expect(a.ok).toBe(!err && n === 0 && signed);
          if (!a.ok) expect(typeof a.reason).toBe('string');
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
