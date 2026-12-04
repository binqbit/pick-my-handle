/**
 * Property 16: brand prompt facts never contain avatar bytes.
 *
 * **Validates: Requirements 6.4**
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { BrandSetupInput } from '@pmh/core';
import { buildBrandFacts } from './pipeline.js';

const base64Arb = fc
  .uint8Array({ minLength: 24, maxLength: 200 })
  .map((b) => Buffer.from(b).toString('base64'));

const brandArb = (withAvatar: boolean): fc.Arbitrary<BrandSetupInput> =>
  fc.record({
    displayName: fc.string({ maxLength: 20 }),
    description: fc.string({ minLength: 1, maxLength: 80 }),
    links: fc.array(fc.webUrl(), { maxLength: 5 }),
    ...(withAvatar
      ? {
          avatar: fc.record({
            mime: fc.constantFrom('image/png' as const, 'image/jpeg' as const),
            dataBase64: base64Arb,
            source: fc.constantFrom('generated' as const, 'custom' as const),
          }),
        }
      : {}),
  }) as fc.Arbitrary<BrandSetupInput>;

describe('Property 16: buildBrandFacts', () => {
  it("marks the avatar 'attached' and never includes its bytes", () => {
    fc.assert(
      fc.property(brandArb(true), (brand) => {
        const facts = buildBrandFacts(brand);
        expect(facts.avatar).toBe('attached');
        const b64 = brand.avatar!.dataBase64;
        for (const v of Object.values(facts)) {
          if (!brand.description.includes(b64) && !brand.links.some((l) => l.includes(b64))) {
            expect(v.includes(b64)).toBe(false);
          }
        }
        expect(Object.keys(facts)).not.toContain('dataBase64');
        expect(facts).not.toHaveProperty('password');
      }),
      { numRuns: 100 },
    );
  });

  it("uses avatar 'none' when no avatar is given", () => {
    fc.assert(
      fc.property(brandArb(false), (brand) => {
        expect(buildBrandFacts(brand).avatar).toBe('none');
      }),
      { numRuns: 100 },
    );
  });
});
