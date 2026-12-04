import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { BrandAvatar } from '@pmh/core';
import type { AvatarSpec } from '../stages/brand/avatar.js';
import {
  buildStartBrandSetup,
  changeDraftAvatar,
  deserializeBrandDraft,
  serializeBrandDraft,
} from './BrandDraftContext.js';
import type { BrandDraft } from './BrandDraftContext.js';

const specArb: fc.Arbitrary<AvatarSpec> = fc.record({
  initials: fc.string({ minLength: 1, maxLength: 2 }),
  hue: fc.integer({ min: 0, max: 359 }),
  shape: fc.constantFrom('circle', 'rounded', 'square'),
  pattern: fc.constantFrom('sigil', 'rings', 'plain'),
});

const avatarArb: fc.Arbitrary<BrandDraft['avatar']> = fc.oneof(
  specArb.map((spec) => ({ mode: 'generated' as const, spec })),
  fc.constant({ mode: 'custom' as const }),
  fc.constant({ mode: 'none' as const }),
);

const draftArb: fc.Arbitrary<BrandDraft> = fc.record({
  displayName: fc.string(),
  description: fc.string(),
  links: fc.array(fc.string(), { maxLength: 5 }),
  avatar: avatarArb,
  avatarAccepted: fc.boolean(),
});

const IMAGE: BrandAvatar = { mime: 'image/png', dataBase64: 'AAAA', source: 'generated' };

describe('BrandDraft persistence', () => {
  /** **Validates: Requirements 9.2, 9.3** */
  it('Property 20: serialize/deserialize round-trips and stores only the AvatarSpec', () => {
    fc.assert(
      fc.property(draftArb, (draft) => {
        const raw = serializeBrandDraft(draft);
        expect(deserializeBrandDraft(raw)).toEqual(draft);
        expect(raw).not.toContain('dataBase64');
      }),
      { numRuns: 100 },
    );
  });

  it('falls back to an empty draft on malformed storage', () => {
    expect(deserializeBrandDraft('{not json').description).toBe('');
    expect(deserializeBrandDraft(null).avatar).toEqual({ mode: 'none' });
  });
});

describe('avatar approval', () => {
  /** **Validates: Requirements 3.7** */
  it('Property 9: changing the avatar always clears avatarAccepted', () => {
    fc.assert(
      fc.property(draftArb, avatarArb, (draft, avatar) => {
        const next = changeDraftAvatar({ ...draft, avatarAccepted: true }, avatar);
        expect(next.avatarAccepted).toBe(false);
        expect(next.avatar).toEqual(avatar);
      }),
      { numRuns: 100 },
    );
  });
});

describe('buildStartBrandSetup', () => {
  /** **Validates: Requirements 4.2** */
  it('Property 10: includes avatar only when it is approved', () => {
    fc.assert(
      fc.property(draftArb, fc.boolean(), (draft, withImage) => {
        const image = withImage ? IMAGE : null;
        const msg = buildStartBrandSetup('owl', draft, ['github'], image);
        expect(msg.type).toBe('startBrandSetup');
        expect(msg.viewKeys).toEqual(['github']);
        if (!draft.avatarAccepted) expect('avatar' in msg.brand).toBe(false);
        else if (draft.avatar.mode !== 'none' && image) expect(msg.brand.avatar).toBe(image);
        else expect('avatar' in msg.brand).toBe(false);
      }),
      { numRuns: 100 },
    );
  });
});
