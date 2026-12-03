import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { didEgressChange } from './egress.js';

// Feature: browser-session-reliability, Property 19: Зміна Egress_IP виявляється точно (перша частина)
/**
 * **Validates: Requirements 7.5**
 */
describe('didEgressChange (Property 19, part 1)', () => {
  const ipArb = fc.oneof(fc.ipV4(), fc.ipV6(), fc.string({ maxLength: 16 }));
  const valueArb: fc.Arbitrary<string | null | undefined> = fc.oneof(
    fc.constant(null),
    fc.constant(undefined),
    ipArb,
  );
  // Mix independent pairs with pairs that share the same value, so equal
  // strings (and null/null, undefined/undefined) are exercised often.
  const pairArb = fc.oneof(
    fc.tuple(valueArb, valueArb),
    valueArb.map((v) => [v, v] as const),
  );

  it('reports a change iff both values are defined and differ as strings', () => {
    fc.assert(
      fc.property(pairArb, ([prev, next]) => {
        const expected =
          typeof prev === 'string' && typeof next === 'string' && prev !== next;
        expect(didEgressChange(prev, next)).toBe(expected);
      }),
      { numRuns: 100 },
    );
  });
});
