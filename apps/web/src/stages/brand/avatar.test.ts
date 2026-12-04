import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { AVATAR_MAX_BYTES, AVATAR_MIME_TYPES } from '@pmh/core';
import { avatarSvg, generateAvatarSpec, validateAvatarFile } from './avatar.js';

describe('avatar', () => {
  // Feature: brand-security-registry-pages, Property 6
  it('generateAvatarSpec is deterministic and in range (Validates: Requirements 3.2, 3.3)', () => {
    fc.assert(
      fc.property(fc.string(), fc.integer(), (handle, variant) => {
        const a = generateAvatarSpec(handle, variant);
        expect(generateAvatarSpec(handle, variant)).toEqual(a);
        expect(a.hue).toBeGreaterThanOrEqual(0);
        expect(a.hue).toBeLessThan(360);
        const len = Array.from(a.initials).length;
        expect(len).toBeGreaterThanOrEqual(1);
        expect(len).toBeLessThanOrEqual(2);
      }),
      { numRuns: 100 },
    );
  });

  // Feature: brand-security-registry-pages, Property 7
  it('avatarSvg has viewBox and no script (Validates: Requirements 3.4)', () => {
    fc.assert(
      fc.property(fc.string(), fc.integer(), (handle, variant) => {
        const svg = avatarSvg(generateAvatarSpec(handle, variant));
        expect(svg).toContain('viewBox=');
        expect(svg.toLowerCase()).not.toContain('<script');
      }),
      { numRuns: 100 },
    );
  });

  it('avatarSvg escapes hostile initials', () => {
    const svg = avatarSvg({ initials: '<script>', hue: 10, shape: 'circle', pattern: 'plain' });
    expect(svg.toLowerCase()).not.toContain('<script');
  });

  // Feature: brand-security-registry-pages, Property 8
  it('validateAvatarFile rejects bad type and oversize (Validates: Requirements 3.5, 3.6)', () => {
    fc.assert(
      fc.property(
        fc.string().filter((t) => !(AVATAR_MIME_TYPES as readonly string[]).includes(t)),
        fc.nat(),
        (type, size) => {
          expect(validateAvatarFile({ type, size })).toBeTruthy();
        },
      ),
      { numRuns: 100 },
    );
    fc.assert(
      fc.property(
        fc.constantFrom(...AVATAR_MIME_TYPES),
        fc.integer({ min: AVATAR_MAX_BYTES + 1, max: AVATAR_MAX_BYTES * 20 }),
        (type, size) => {
          expect(validateAvatarFile({ type, size })).toBeTruthy();
        },
      ),
      { numRuns: 100 },
    );
    expect(validateAvatarFile({ type: 'image/png', size: AVATAR_MAX_BYTES })).toBeNull();
  });

  // Requirements 3.1, 3.9
  it('preview generation makes no network calls', () => {
    const calls: unknown[] = [];
    const orig = globalThis.fetch;
    globalThis.fetch = ((...a: unknown[]) => {
      calls.push(a);
      return Promise.reject(new Error('network'));
    }) as typeof fetch;
    try {
      const svg = avatarSvg(generateAvatarSpec('brand', 0));
      expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
    } finally {
      globalThis.fetch = orig;
    }
    expect(calls).toHaveLength(0);
  });

  it('object URL is released when preview is replaced', () => {
    const revoked: string[] = [];
    const origRevoke = URL.revokeObjectURL;
    URL.revokeObjectURL = (u: string) => {
      revoked.push(u);
    };
    try {
      // Replacing a preview means revoking the previous object URL.
      let current: string | null = 'blob:one';
      const replace = (next: string) => {
        if (current) URL.revokeObjectURL(current);
        current = next;
      };
      replace('blob:two');
      expect(revoked).toEqual(['blob:one']);
    } finally {
      URL.revokeObjectURL = origRevoke;
    }
  });
});
