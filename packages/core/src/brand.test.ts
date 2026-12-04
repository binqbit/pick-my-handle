import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  BRAND_DESCRIPTION_MAX,
  BRAND_LINKS_MAX,
  BRAND_LINK_MAX_LENGTH,
  brandApplied,
  isAllowedLink,
  normalizeLinks,
  validateBrandInput,
  type BrandSetupInput,
} from './brand.js';
import { nodeStatusToRegistration } from './status.js';
import type { SessionStatusKind } from './registration.js';
import type { StatusValue } from './types.js';

const RUNS = { numRuns: 100 };

const okLink = fc.webUrl().filter((u) => isAllowedLink(u));
const nonBlank = fc
  .string({ minLength: 1, maxLength: BRAND_DESCRIPTION_MAX })
  .filter((s) => s.trim().length > 0 && s.trim().length <= BRAND_DESCRIPTION_MAX);

describe('validateBrandInput', () => {
  // Feature: brand-security-registry-pages, Property 1
  it('Property 1: description outside bounds yields a description problem', () => {
    // **Validates: Requirements 2.1**
    const bad = fc.oneof(
      fc.constantFrom('', ' ', '   \n\t '),
      fc
        .integer({ min: BRAND_DESCRIPTION_MAX + 1, max: BRAND_DESCRIPTION_MAX + 300 })
        .map((n) => 'a'.repeat(n)),
    );
    fc.assert(
      fc.property(bad, (description) => {
        const problems = validateBrandInput({ description, links: [] });
        expect(problems.some((p) => p.startsWith('description'))).toBe(true);
      }),
      RUNS,
    );
  });

  // Feature: brand-security-registry-pages, Property 2
  it('Property 2: more than 5 links yields a links problem', () => {
    // **Validates: Requirements 2.2**
    fc.assert(
      fc.property(
        fc.array(fc.string(), { minLength: BRAND_LINKS_MAX + 1, maxLength: 12 }),
        (links) => {
          const problems = validateBrandInput({ description: 'ok', links });
          expect(problems.some((p) => p.startsWith('links'))).toBe(true);
        },
      ),
      RUNS,
    );
  });

  // Feature: brand-security-registry-pages, Property 4
  it('Property 4: valid input has no problems', () => {
    // **Validates: Requirements 2.6**
    fc.assert(
      fc.property(
        nonBlank,
        fc.uniqueArray(okLink, { maxLength: BRAND_LINKS_MAX }),
        fc.option(fc.string({ maxLength: 40 }), { nil: undefined }),
        (description, links, displayName) => {
          expect(validateBrandInput({ description, links, displayName })).toEqual([]);
        },
      ),
      RUNS,
    );
  });

  it('rejects missing input and an oversized avatar', () => {
    expect(validateBrandInput(undefined)).not.toEqual([]);
    const big = 'A'.repeat(Math.ceil(((512 * 1024 + 10) * 4) / 3));
    const problems = validateBrandInput({
      description: 'x',
      links: [],
      avatar: { mime: 'image/png', dataBase64: big, source: 'custom' },
    });
    expect(problems.some((p) => p.startsWith('avatar'))).toBe(true);
  });
});

describe('isAllowedLink', () => {
  // Feature: brand-security-registry-pages, Property 3
  it('Property 3: rejects bad schemes, credentials and too-long links', () => {
    // **Validates: Requirements 2.3, 2.4, 2.5**
    fc.assert(
      fc.property(
        fc.constantFrom('ftp', 'javascript', 'file', 'data', 'mailto', 'ws'),
        fc.domain(),
        (scheme, host) => {
          expect(isAllowedLink(`${scheme}://${host}/x`)).toBe(false);
        },
      ),
      RUNS,
    );
    fc.assert(
      fc.property(
        fc.constantFrom('http', 'https'),
        fc.stringMatching(/^[a-z]{1,8}$/),
        fc.stringMatching(/^[a-z0-9]{1,8}$/),
        fc.domain(),
        (scheme, user, pass, host) => {
          expect(isAllowedLink(`${scheme}://${user}:${pass}@${host}/`)).toBe(false);
          expect(isAllowedLink(`${scheme}://${user}@${host}/`)).toBe(false);
        },
      ),
      RUNS,
    );
    fc.assert(
      fc.property(
        fc.constantFrom('http', 'https'),
        fc.integer({ min: 1, max: 500 }),
        (scheme, extra) => {
          const base = `${scheme}://example.com/`;
          const url = base + 'a'.repeat(BRAND_LINK_MAX_LENGTH - base.length + extra);
          expect(url.length).toBeGreaterThan(BRAND_LINK_MAX_LENGTH);
          expect(isAllowedLink(url)).toBe(false);
        },
      ),
      RUNS,
    );
  });

  it('accepts a plain https link', () => {
    expect(isAllowedLink('https://example.com/a')).toBe(true);
  });
});

describe('normalizeLinks', () => {
  const variants = fc.oneof(
    okLink,
    fc.constantFrom(
      'https://Example.COM/a',
      'https://example.com/a',
      '  https://example.com/a  ',
      '',
      '   ',
    ),
  );

  // Feature: brand-security-registry-pages, Property 5
  it('Property 5: idempotent, deduplicated, order-preserving', () => {
    // **Validates: Requirements 2.7**
    fc.assert(
      fc.property(fc.array(variants, { maxLength: 15 }), (raw) => {
        const once = normalizeLinks(raw);
        expect(normalizeLinks(once)).toEqual(once);

        const keys = once.map((l) => new URL(l).href);
        expect(new Set(keys).size).toBe(keys.length);
        expect(once.every((l) => l === l.trim() && l !== '')).toBe(true);

        // Order: first occurrence order of keys in the input.
        const firstSeen: string[] = [];
        for (const r of raw) {
          const t = r.trim();
          if (t === '') continue;
          const k = new URL(t).href;
          if (!firstSeen.includes(k)) firstSeen.push(k);
        }
        expect(keys).toEqual(firstSeen);
      }),
      RUNS,
    );
  });
});

describe('brandApplied', () => {
  const descArb = fc.stringMatching(/^[a-zA-Z0-9 ]{0,80}$/).map((s) => `Z9 ${s}`);
  const hostsArb = fc
    .array(fc.stringMatching(/^[a-z]{2,8}$/), { maxLength: 4 })
    .map((words) => words.map((w, i) => `h${i}-${w}.com`));

  // Feature: brand-security-registry-pages, Property 17
  it('Property 17: true iff text contains description prefix and all hosts', () => {
    // **Validates: Requirements 7.2**
    fc.assert(
      fc.property(descArb, hostsArb, fc.nat(3), (description, hosts, dropIdx) => {
        const input: BrandSetupInput = {
          description,
          links: hosts.map((h) => `https://${h}/profile`),
        };
        const needle = description.replace(/\s+/g, ' ').trim().slice(0, 40).toUpperCase();
        const text = `lorem ${needle} ipsum ${hosts.join(' | ')} dolor`;
        expect(brandApplied(text, input)).toBe(true);

        // Spaces collapsed/ cased differently still match.
        expect(brandApplied(text.replace(/ /g, '  ').toLowerCase(), input)).toBe(true);

        // Without the description.
        expect(brandApplied(`lorem ${hosts.join(' ')} dolor`, input)).toBe(false);

        // Without one host.
        if (hosts.length > 0) {
          const i = dropIdx % hosts.length;
          const rest = hosts.filter((_, j) => j !== i);
          expect(brandApplied(`lorem ${needle} ${rest.join(' ')}`, input)).toBe(false);
        }
      }),
      RUNS,
    );
  });
});

describe('nodeStatusToRegistration', () => {
  // Feature: brand-security-registry-pages, Property 25
  it('Property 25: maps node status according to the table', () => {
    // **Validates: Requirements 11.3**
    const table: Record<SessionStatusKind, StatusValue> = {
      queued: 'notStarted',
      opening: 'notStarted',
      working: 'inProgress',
      waitingForAgent: 'inProgress',
      unverified: 'inProgress',
      needsHuman: 'needsHuman',
      needsConfig: 'needsHuman',
      done: 'done',
      failed: 'failed',
    };
    fc.assert(
      fc.property(fc.constantFrom(...(Object.keys(table) as SessionStatusKind[])), (s) => {
        expect(nodeStatusToRegistration(s)).toBe(table[s]);
      }),
      RUNS,
    );
  });
});
