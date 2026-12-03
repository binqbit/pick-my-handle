import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

import { AUTH_SELECTORS, probeAuthenticated, type AuthProbeOutcome } from './authProbe.js';

// Feature: browser-session-reliability, Property 9: Перевірка автентифікації завжди дає один з трьох результатів і не має побічних ефектів
// **Validates: Requirements 3.7, 3.8, 3.9, 3.10**

/** Behaviour of a single selector check in the fake DOM. */
interface MarkerSpec {
  present: boolean;
  /** true → the check resolves only after timeoutMs * 3 (well past the deadline). */
  slow: boolean;
  /** true → the check rejects (counts as "absent"). */
  throws: boolean;
  /** Delay for fast checks; scaled so that all fast checks together stay ≤ timeout/4. */
  fastFraction: number;
}

const markerArb: fc.Arbitrary<MarkerSpec> = fc.record({
  present: fc.boolean(),
  slow: fc.boolean(),
  throws: fc.boolean(),
  fastFraction: fc.double({ min: 0, max: 1, noNaN: true }),
});

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Reference model: checks run in order and stop at the first hit. */
function expectedOutcome(specs: MarkerSpec[]): AuthProbeOutcome {
  for (const s of specs) {
    if (s.slow) return 'timeout';
    if (s.present && !s.throws) return 'preserved';
  }
  return 'lost';
}

describe('Property 9: probeAuthenticated', () => {
  it(
    'returns exactly one of preserved|lost|timeout matching the model and never writes',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 20, max: 60 }),
          fc.array(markerArb, { minLength: AUTH_SELECTORS.length, maxLength: AUTH_SELECTORS.length }),
          async (timeoutMs, specs) => {
            // Each fast check ≤ timeout/12, so three of them sum to ≤ timeout/4.
            const fastMax = Math.floor(timeoutMs / 12);
            const bySelector = new Map(AUTH_SELECTORS.map((sel, i) => [sel, specs[i]!]));

            const hasSelector = vi.fn(async (selector: string): Promise<boolean> => {
              const spec = bySelector.get(selector);
              if (!spec) throw new Error(`unexpected selector ${selector}`);
              await sleep(spec.slow ? timeoutMs * 3 : Math.floor(spec.fastFraction * fastMax));
              if (spec.throws) throw new Error('check failed');
              return spec.present;
            });
            // Write-side spies that must never be touched.
            const addCookies = vi.fn();
            const upsert = vi.fn();
            const accessed = new Set<PropertyKey>();
            const raw = { hasSelector, addCookies, registry: { upsert } };
            const target = new Proxy(raw, {
              get(t, prop, recv) {
                accessed.add(prop);
                return Reflect.get(t, prop, recv);
              },
              set() {
                throw new Error('probe must not mutate the target');
              },
            });

            const result = await probeAuthenticated(target, { timeoutMs });

            expect(['preserved', 'lost', 'timeout']).toContain(result.outcome);
            expect(result.outcome).toBe(expectedOutcome(specs));
            if (specs.some((s) => s.slow) && result.outcome === 'preserved') {
              // A slow check reached before any hit must never count as preserved.
              const firstSlow = specs.findIndex((s) => s.slow);
              const firstHit = specs.findIndex((s) => s.present && !s.throws && !s.slow);
              expect(firstHit).toBeLessThan(firstSlow);
            }
            expect(Number.isNaN(Date.parse(result.checkedAt))).toBe(false);

            expect(addCookies).not.toHaveBeenCalled();
            expect(upsert).not.toHaveBeenCalled();
            for (const prop of accessed) expect(prop).toBe('hasSelector');
            for (const [sel] of hasSelector.mock.calls) expect(AUTH_SELECTORS).toContain(sel);
          },
        ),
        { numRuns: 100 },
      );
    },
    60_000,
  );
});
