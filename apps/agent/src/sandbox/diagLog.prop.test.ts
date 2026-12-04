import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { buildSessionStartRecord, diagField } from './diagLog.js';
import { readChromeVersion, readSpawnArgs, UNAVAILABLE } from './launchConfig.js';

/** **Validates: Requirements 4.7, 4.8, 12.10, 12.11** */

const MARKERS = ['unavailable', 'unknown'] as const;

/** Optional string inputs: real values, empty/blank strings, null, undefined. */
const optString = fc.oneof(
  fc.string({ minLength: 1 }),
  fc.constantFrom('', ' ', '\t', '\n  '),
  fc.constant(null),
  fc.constant(undefined),
);

const optNumber = fc.oneof(
  fc.integer(),
  fc.double(),
  fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
  fc.constant(null),
  fc.constant(undefined),
);

/** A real (non-blank) value or exactly the marker; never empty. */
function expectRealOrMarker(out: unknown, expectedReal: string | null, marker: string): void {
  expect(typeof out).toBe('string');
  expect((out as string).length).toBeGreaterThan(0);
  expect(out).toBe(expectedReal ?? marker);
}

function realString(v: string | null | undefined): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v : null;
}

function realNumber(v: number | null | undefined): string | null {
  return typeof v === 'number' && Number.isFinite(v) ? String(v) : null;
}

/** Behaviour of a browser's version() / process() accessor in the fake context. */
type Accessor<T> = { kind: 'value'; v: T } | { kind: 'throw' } | { kind: 'missing' };

function accessor<T>(arb: fc.Arbitrary<T>): fc.Arbitrary<Accessor<T>> {
  return fc.oneof(
    arb.map((v) => ({ kind: 'value' as const, v })),
    fc.constant({ kind: 'throw' as const }),
    fc.constant({ kind: 'missing' as const }),
  );
}

function toFn<T>(a: Accessor<T>): (() => T) | undefined {
  if (a.kind === 'missing') return undefined;
  if (a.kind === 'throw')
    return () => {
      throw new Error('boom');
    };
  return () => a.v;
}

describe('diagnostic fields are never empty', () => {
  it('diagField returns the real value or the explicit marker', () => {
    // Feature: browser-session-reliability, Property 19: diagnostic fields are never empty (real value or unavailable/unknown marker)
    fc.assert(
      fc.property(fc.oneof(optString, optNumber), fc.constantFrom(...MARKERS), (value, marker) => {
        const out = diagField(value, marker);
        const real =
          typeof value === 'number'
            ? realNumber(value)
            : realString(value as string | null | undefined);
        expectRealOrMarker(out, real, marker);
      }),
      { numRuns: 100 },
    );
  });

  it('session-start record fields are real values or markers', () => {
    // Feature: browser-session-reliability, Property 19: diagnostic fields are never empty (real value or unavailable/unknown marker)
    fc.assert(
      fc.property(
        fc.record({
          workspaceId: fc.stringMatching(/^[A-Za-z0-9_-]{1,32}$/),
          pid: optNumber,
          profilePath: optString,
          chromeVersion: optString,
          playwrightVersion: optString,
          driver: optString,
          egressIp: optString,
          launchArgs: fc.oneof(
            fc.constant(null),
            fc.constant(undefined),
            fc.array(fc.string({ minLength: 1 }), { minLength: 1, maxLength: 8 }),
          ),
        }),
        (input) => {
          const rec = buildSessionStartRecord(input);
          expectRealOrMarker(rec.pid, realNumber(input.pid), 'unavailable');
          expectRealOrMarker(rec.driver, realString(input.driver), 'unknown');
          for (const key of [
            'profilePath',
            'chromeVersion',
            'playwrightVersion',
            'egressIp',
          ] as const) {
            expectRealOrMarker(rec[key], realString(input[key]), 'unavailable');
          }
          if (Array.isArray(input.launchArgs)) {
            expect(Array.isArray(rec.launchArgs)).toBe(true);
            expect((rec.launchArgs as string[]).length).toBe(input.launchArgs.length);
          } else {
            expect(rec.launchArgs).toBe('unavailable');
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('launchConfig readers return a real value or `unavailable` with an error', () => {
    // Feature: browser-session-reliability, Property 19: diagnostic fields are never empty (real value or unavailable/unknown marker)
    fc.assert(
      fc.property(
        fc.boolean(),
        accessor(fc.oneof(fc.string(), fc.constant(undefined as unknown as string))),
        accessor(
          fc.oneof(
            fc.constant(null),
            fc.constant(undefined),
            fc.record({
              spawnargs: fc.option(fc.array(fc.string({ minLength: 1 }), { maxLength: 6 }), {
                nil: undefined,
              }),
            }),
          ),
        ),
        (hasBrowser, versionAcc, processAcc) => {
          const browser = { version: toFn(versionAcc), process: toFn(processAcc) };
          const ctx = { browser: () => (hasBrowser ? browser : null) };

          const ver = readChromeVersion(ctx);
          const expectedVer =
            hasBrowser &&
            versionAcc.kind === 'value' &&
            typeof versionAcc.v === 'string' &&
            versionAcc.v !== ''
              ? versionAcc.v
              : null;
          expect(ver.value).toBe(expectedVer ?? UNAVAILABLE);
          expect(ver.value.length).toBeGreaterThan(0);
          if (expectedVer === null) expect(ver.error).toMatch(/unavailable/);

          const args = readSpawnArgs(ctx);
          const proc = hasBrowser && processAcc.kind === 'value' ? processAcc.v : null;
          const expectedArgs =
            proc && Array.isArray(proc.spawnargs) && proc.spawnargs.length > 0
              ? proc.spawnargs
              : null;
          if (expectedArgs) {
            expect(args.value).toEqual(expectedArgs);
            expect(args.error).toBeUndefined();
          } else {
            expect(args.value).toBe(UNAVAILABLE);
            expect(args.error).toMatch(/unavailable/);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
