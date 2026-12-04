import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  SECURITY_ITEM_IDS,
  deriveSecurityStatus,
  guidanceFor,
  securityProgress,
} from './guidance.js';
import type { SecurityGuidance, SecurityItemId } from './guidance.js';

const guidanceArb: fc.Arbitrary<SecurityGuidance> = fc
  .record({
    ids: fc.subarray([...SECURITY_ITEM_IDS]),
    required: fc.array(fc.boolean(), { minLength: 5, maxLength: 5 }),
  })
  .map(({ ids, required }) => ({
    items: ids.map((id, i) => ({ id, title: id, hint: '', required: required[i] ?? false })),
  }));
const checkedArb = fc.dictionary(fc.constantFrom(...SECURITY_ITEM_IDS), fc.boolean());
const RANK = { notStarted: 0, inProgress: 1, done: 2 } as const;

describe('guidanceFor', () => {
  it('covers email, registrar, domain, known and generic accounts', () => {
    expect(guidanceFor('foundation:email', 'email').items.length).toBeGreaterThan(0);
    expect(guidanceFor('foundation:registrar', 'registrar').items.length).toBeGreaterThan(0);
    expect(guidanceFor('domain:com', 'service').settingsUrl).toBeUndefined();
    expect(guidanceFor('github', 'service').settingsUrl).toMatch(/^https:\/\//);
    expect(guidanceFor('unknown-service', 'service').items.some((i) => i.required)).toBe(true);
  });
});

describe('deriveSecurityStatus', () => {
  /** **Validates: Requirements 10.8, 10.9, 10.10, 10.11** */
  it('Property 23: done iff all required are checked, inProgress if any, else notStarted', () => {
    fc.assert(
      fc.property(guidanceArb, checkedArb, (g, checked) => {
        const s = deriveSecurityStatus(g, checked, 1);
        const required = g.items.filter((i) => i.required);
        const allReq = required.length > 0 && required.every((i) => checked[i.id] === true);
        const any = g.items.some((i) => checked[i.id] === true);
        expect(s.value).toBe(allReq ? 'done' : any ? 'inProgress' : 'notStarted');
        expect(s.source).toEqual({ kind: 'manual' });
      }),
      { numRuns: 100 },
    );
  });

  /** **Validates: Requirements 10.12** */
  it('Property 24: adding one mark never lowers the status', () => {
    fc.assert(
      fc.property(
        guidanceArb,
        checkedArb,
        fc.constantFrom(...SECURITY_ITEM_IDS),
        (g, checked, id: SecurityItemId) => {
          const base = Object.fromEntries(Object.entries(checked).filter(([, v]) => v === true));
          const more = { ...base, [id]: true };
          const a = deriveSecurityStatus(g, base, 1).value as keyof typeof RANK;
          const b = deriveSecurityStatus(g, more, 1).value as keyof typeof RANK;
          expect(RANK[b]).toBeGreaterThanOrEqual(RANK[a]);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('securityProgress', () => {
  /** **Validates: Requirements 10.5** */
  it('Property 22: M is the item count, N the number of items marked true', () => {
    fc.assert(
      fc.property(guidanceArb, checkedArb, (g, checked) => {
        const { done, total } = securityProgress(g, checked);
        expect(total).toBe(g.items.length);
        expect(done).toBe(g.items.filter((i) => checked[i.id] === true).length);
      }),
      { numRuns: 100 },
    );
  });
});
