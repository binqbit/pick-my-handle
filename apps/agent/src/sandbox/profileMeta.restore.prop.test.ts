import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { decideRestore } from './profileMeta.js';
import { parseStorageState } from './browserSandbox.js';

// Feature: browser-session-reliability, Property 7: Рішення restore/skip для `storageState` коректне і завжди логується
// **Validates: Requirements 3.3, 3.4, 3.11**

const REASONS = [
  'forced',
  'snapshot-newer',
  'profile-has-no-timestamp',
  'snapshot-legacy-no-timestamp',
  'profile-newer',
  'snapshot-unreadable',
];

const isoDate = fc
  .date({
    min: new Date('2000-01-01T00:00:00Z'),
    max: new Date('2100-01-01T00:00:00Z'),
    noInvalidDate: true,
  })
  .map((d) => d.toISOString());

const cookie = fc.record({
  name: fc.string({ minLength: 1, maxLength: 8 }),
  value: fc.string({ maxLength: 8 }),
  domain: fc.constantFrom('.example.com', 'example.org'),
  path: fc.constant('/'),
});

const validState = fc.record({
  cookies: fc.array(cookie, { maxLength: 4 }),
  origins: fc.array(
    fc.record({
      origin: fc.constantFrom('https://example.com', 'https://example.org'),
      localStorage: fc.array(
        fc.record({ name: fc.string({ maxLength: 6 }), value: fc.string({ maxLength: 6 }) }),
        {
          maxLength: 3,
        },
      ),
    }),
    { maxLength: 3 },
  ),
});

/** Snapshots that cannot be read: broken JSON, non-objects, wrong field types, malformed origins. */
const corruptState: fc.Arbitrary<unknown> = fc.oneof(
  validState.map((s) => JSON.stringify(s).slice(0, -1)), // truncated JSON
  fc.constantFrom('', 'not json', '{', '[1,2', 'null', '42', '"str"', '[]'),
  fc.constantFrom(null, undefined, 0, 1, true, false),
  fc.array(fc.anything(), { maxLength: 3 }),
  fc.record({ cookies: fc.oneof(fc.string(), fc.integer(), fc.constant({})) }),
  fc.record({ origins: fc.oneof(fc.string(), fc.integer(), fc.constant({})) }),
  fc.record({
    origins: fc.array(fc.oneof(fc.constant(null), fc.record({ origin: fc.integer() })), {
      minLength: 1,
      maxLength: 3,
    }),
  }),
);

/** Simulated profile: restore replaces it with the snapshot, skip leaves it untouched. */
function applyDecision<P, S>(profile: P, snapshot: S, restore: boolean): P | S {
  return restore ? snapshot : profile;
}

describe('Property 7: restore/skip decision for storageState', () => {
  it('corrupt snapshot is never applied and the profile stays unchanged', () => {
    fc.assert(
      fc.property(
        corruptState,
        fc.option(isoDate, { nil: null }),
        fc.option(isoDate, { nil: undefined }),
        fc.boolean(),
        fc.string(),
        (raw, profileAt, capturedAt, forceRestore, profile) => {
          const parsed = parseStorageState(raw);
          expect(parsed.ok).toBe(false);
          if (!parsed.ok) expect(parsed.error.length).toBeGreaterThan(0);
          const d = decideRestore({
            profileUpdatedAt: profileAt,
            snapshotCapturedAt: capturedAt,
            forceRestore,
            snapshotValid: parsed.ok,
          });
          expect(d.restore).toBe(false);
          expect(d.reason).toBe('snapshot-unreadable');
          expect(applyDecision(profile, raw, d.restore)).toBe(profile);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('valid snapshot: skip iff !forceRestore and profile is strictly newer; otherwise restore; always a reason', () => {
    fc.assert(
      fc.property(
        validState,
        fc.option(isoDate, { nil: null }),
        isoDate,
        fc.boolean(),
        fc.string(),
        fc.boolean(),
        (state, profileAt, capturedAt, forceRestore, profile, asJson) => {
          const parsed = parseStorageState(asJson ? JSON.stringify(state) : state);
          expect(parsed.ok).toBe(true);
          const d = decideRestore({
            profileUpdatedAt: profileAt,
            snapshotCapturedAt: capturedAt,
            forceRestore,
            snapshotValid: parsed.ok,
          });
          const profileNewer = profileAt !== null && Date.parse(profileAt) > Date.parse(capturedAt);
          const expectSkip = !forceRestore && profileNewer;
          expect(d.restore).toBe(!expectSkip);
          expect(REASONS).toContain(d.reason);
          if (expectSkip) {
            expect(d.reason).toBe('profile-newer');
            expect(applyDecision(profile, state, d.restore)).toBe(profile);
          } else if (forceRestore) {
            expect(d.reason).toBe('forced');
          } else if (profileAt === null) {
            expect(d.reason).toBe('profile-has-no-timestamp');
          } else {
            expect(d.reason).toBe('snapshot-newer');
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('legacy snapshot (capturedAt missing or invalid) is readable: forced restores; else skip iff profile has a timestamp', () => {
    fc.assert(
      fc.property(
        validState,
        fc.oneof(
          fc.constantFrom(undefined, null),
          fc.string().filter((s) => Number.isNaN(Date.parse(s))),
        ),
        fc.option(isoDate, { nil: null }),
        fc.boolean(),
        (state, capturedAt, profileAt, forceRestore) => {
          const parsed = parseStorageState(state);
          expect(parsed.ok).toBe(true);
          const d = decideRestore({
            profileUpdatedAt: profileAt,
            snapshotCapturedAt: capturedAt,
            forceRestore,
            snapshotValid: parsed.ok,
          });
          expect(d.reason).not.toBe('snapshot-unreadable');
          if (forceRestore) expect(d).toEqual({ restore: true, reason: 'forced' });
          else if (profileAt !== null)
            expect(d).toEqual({ restore: false, reason: 'profile-newer' });
          else expect(d).toEqual({ restore: true, reason: 'snapshot-legacy-no-timestamp' });
        },
      ),
      { numRuns: 100 },
    );
  });

  it('parseStorageState never throws on arbitrary input', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.anything(), fc.string(), fc.json(), corruptState, validState),
        (raw) => {
          let result: ReturnType<typeof parseStorageState> | undefined;
          expect(() => {
            result = parseStorageState(raw);
          }).not.toThrow();
          expect(typeof result?.ok).toBe('boolean');
        },
      ),
      { numRuns: 100 },
    );
  });
});
