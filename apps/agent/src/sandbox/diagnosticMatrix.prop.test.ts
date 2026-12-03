// Feature: browser-session-reliability, Property 20: comparing two scenario configs is allowed iff exactly one of the six factors differs, otherwise rejected with all differing factors listed; a driver name is accepted iff it is in the supported set
/**
 * **Validates: Requirements 11.11, 11.12, 12.2**
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  COMPARISON_FACTORS,
  SUPPORTED_DRIVER_NAMES,
  compareScenarios,
  differingFactors,
  isSupportedDriver as matrixIsSupportedDriver,
  type ComparisonFactor,
  type ScenarioConfig,
} from './diagnosticMatrix.js';
import {
  BrowserDriverSelection,
  SUPPORTED_BROWSER_DRIVERS,
  UnsupportedDriverError,
  isSupportedDriver,
} from '../drivers/browserDriver.js';

const factorValue = fc.constantFrom('none', 'playwright', 'patchright', 'chrome-server', 'x', 'y');

const configArb: fc.Arbitrary<ScenarioConfig> = fc.record(
  Object.fromEntries(COMPARISON_FACTORS.map((f) => [f, factorValue])) as Record<
    ComparisonFactor,
    fc.Arbitrary<string>
  >,
);

/** Base config plus a set of factors forced to differ in the second config. */
const pairArb = fc
  .tuple(configArb, fc.subarray([...COMPARISON_FACTORS]))
  .map(([a, changed]) => {
    const b: ScenarioConfig = { ...a };
    for (const f of changed) b[f] = `${a[f]}__changed`;
    return { a, b, changed };
  });

const driverNameArb = fc.oneof(
  fc.constantFrom(...SUPPORTED_BROWSER_DRIVERS),
  fc.constantFrom('Playwright', 'puppeteer', 'patchright ', '', 'rebrowser'),
  fc.string(),
);

describe('Property 20: scenario comparison and driver names', () => {
  it('compare allowed iff exactly one factor differs; else error lists all differing factors', () => {
    fc.assert(
      fc.property(pairArb, ({ a, b, changed }) => {
        const expected = COMPARISON_FACTORS.filter((f) => changed.includes(f));
        expect(differingFactors(a, b)).toEqual(expected);

        const res = compareScenarios(a, b);
        if (expected.length === 1) {
          expect(res).toEqual({ ok: true, factor: expected[0] });
        } else {
          expect(res.ok).toBe(false);
          if (!res.ok) {
            expect(res.differingFactors).toEqual(expected);
            for (const f of expected) expect(res.error).toContain(f);
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  it('comparison over arbitrary independent configs agrees with factor-wise inequality', () => {
    fc.assert(
      fc.property(configArb, configArb, (a, b) => {
        const expected = COMPARISON_FACTORS.filter((f) => a[f] !== b[f]);
        const res = compareScenarios(a, b);
        expect(res.ok).toBe(expected.length === 1);
        if (!res.ok) expect(res.differingFactors).toEqual(expected);
      }),
      { numRuns: 100 },
    );
  });

  it('driver name accepted iff in supported set; rejection leaves previous driver unchanged', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...SUPPORTED_BROWSER_DRIVERS),
        driverNameArb,
        (initial, name) => {
          const supported = (SUPPORTED_BROWSER_DRIVERS as readonly string[]).includes(name);
          expect(isSupportedDriver(name)).toBe(supported);
          expect(matrixIsSupportedDriver(name)).toBe(SUPPORTED_DRIVER_NAMES.includes(name));
          expect(matrixIsSupportedDriver(name)).toBe(supported);

          const sel = new BrowserDriverSelection(initial);
          if (supported) {
            expect(sel.select(name)).toBe(name);
            expect(sel.name).toBe(name);
          } else {
            expect(() => sel.select(name)).toThrow(UnsupportedDriverError);
            expect(sel.name).toBe(initial);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
