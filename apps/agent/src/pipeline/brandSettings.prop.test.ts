/**
 * Property 28: brand settings URL selection.
 *
 * **Validates: Requirements 13.4**
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { BRAND_SETTINGS_URLS, selectBrandSettingsUrl } from './brandSettings.js';

const known = Object.keys(BRAND_SETTINGS_URLS);

describe('Property 28: selectBrandSettingsUrl', () => {
  it('uses the table URL for known services, ignoring lastKnownUrl', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...known),
        fc.option(fc.webUrl(), { nil: undefined }),
        (id, last) => {
          expect(selectBrandSettingsUrl(id, last)).toBe(BRAND_SETTINGS_URLS[id]);
          expect(selectBrandSettingsUrl(`service:${id}`, last)).toBe(BRAND_SETTINGS_URLS[id]);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('falls back to lastKnownUrl for unknown services, else undefined', () => {
    fc.assert(
      fc.property(
        fc
          .string({ minLength: 1, maxLength: 12 })
          .filter((s) => !known.includes(s) && !s.startsWith('service:')),
        fc.option(fc.webUrl(), { nil: undefined }),
        (id, last) => {
          expect(selectBrandSettingsUrl(id, last)).toBe(last);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('every table URL is https', () => {
    for (const url of Object.values(BRAND_SETTINGS_URLS)) expect(url).toMatch(/^https:\/\//);
  });
});
