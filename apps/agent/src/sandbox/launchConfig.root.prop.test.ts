import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { assertNotRoot } from './launchConfig.js';

// Feature: browser-session-reliability, Property 22: Guard проти запуску з root ніколи не пропускає UID 0
/**
 * **Validates: Requirements 10.4**
 */
describe('assertNotRoot (Property 22)', () => {
  const userArb = fc.string({ maxLength: 32 });

  it('allows launch iff UID !== 0; at UID 0 throws an error naming the root prohibition', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constant(0),
          fc.integer(),
          fc.integer({ min: -(2 ** 31), max: 2 ** 32 }),
          fc.maxSafeInteger(),
          fc.integer({ min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER }),
        ),
        userArb,
        (uid, user) => {
          if (uid === 0) {
            let err: unknown;
            try {
              assertNotRoot(uid, user);
            } catch (e) {
              err = e;
            }
            expect(err).toBeInstanceOf(Error);
            const msg = (err as Error).message;
            expect(msg).toMatch(/root/i);
            expect(msg).toMatch(/forbidden/i);
            expect(msg).toContain('uid 0');
          } else {
            expect(() => assertNotRoot(uid, user)).not.toThrow();
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
