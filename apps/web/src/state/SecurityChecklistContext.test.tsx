import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { SECURITY_ITEM_IDS } from '../stages/security/guidance.js';
import {
  deserializeSecurityChecklist,
  serializeSecurityChecklist,
} from './SecurityChecklistContext.js';
import type { SecurityChecklistState } from './SecurityChecklistContext.js';

const marksArb = fc.dictionary(fc.constantFrom(...SECURITY_ITEM_IDS), fc.boolean());
const stateArb: fc.Arbitrary<SecurityChecklistState> = fc.dictionary(
  fc.string({ minLength: 1 }).filter((k) => k !== '__proto__'),
  marksArb,
);

describe('SecurityChecklistState persistence', () => {
  /** **Validates: Requirements 10.4** */
  it('Property 21: serialize/deserialize round-trips', () => {
    fc.assert(
      fc.property(stateArb, (state) => {
        expect(deserializeSecurityChecklist(serializeSecurityChecklist(state))).toEqual(state);
      }),
      { numRuns: 100 },
    );
  });

  it('returns an empty checklist for missing or malformed storage', () => {
    expect(deserializeSecurityChecklist(null)).toEqual({});
    expect(deserializeSecurityChecklist('[1]')).toEqual({});
    expect(deserializeSecurityChecklist('oops')).toEqual({});
  });
});
