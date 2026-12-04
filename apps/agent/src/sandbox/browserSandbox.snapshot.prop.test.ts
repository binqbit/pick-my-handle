import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { BrowserContext, Page } from 'playwright';
import { BrowserSandbox } from './browserSandbox.js';

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;

/** Minimal Page stand-in: snapshot() only reads url(); open() registers listeners. */
function fakePage(url: string): Page {
  const frame = {};
  return {
    url: () => url,
    on: () => undefined,
    mainFrame: () => frame,
    goto: async () => null,
  } as unknown as Page;
}

/** Minimal BrowserContext stand-in returning a fixed storageState. */
function fakeContext(page: Page, state: StorageState): BrowserContext {
  return {
    pages: () => [page],
    newPage: async () => page,
    storageState: async () => state,
    cookies: async () => state.cookies,
    addCookies: async () => undefined,
    addInitScript: async () => undefined,
    close: async () => undefined,
  } as unknown as BrowserContext;
}

const cookieArb = fc.record({
  name: fc.string(),
  value: fc.string(),
  domain: fc.domain(),
  path: fc.constant('/'),
  expires: fc.integer({ min: -1, max: 2_000_000_000 }),
  httpOnly: fc.boolean(),
  secure: fc.boolean(),
  sameSite: fc.constantFrom('Strict' as const, 'Lax' as const, 'None' as const),
});

const storageStateArb: fc.Arbitrary<StorageState> = fc.record({
  cookies: fc.array(cookieArb, { maxLength: 5 }),
  origins: fc.array(
    fc.record({
      origin: fc.webUrl().map((u) => new URL(u).origin),
      localStorage: fc.array(fc.record({ name: fc.string(), value: fc.string() }), {
        maxLength: 5,
      }),
    }),
    { maxLength: 3 },
  ),
});

const lastUrlArb = fc.oneof(fc.constant('about:blank'), fc.webUrl(), fc.string());

// UTC ISO 8601 as produced by Date#toISOString (Z suffix, millisecond precision).
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const TOLERANCE_MS = 5_000;

describe('BrowserSandbox.snapshot capturedAt', () => {
  // Feature: browser-session-reliability, Property 8: Знятий знімок завжди має валідну позначку часу
  // **Validates: Requirements 3.5**
  it('is a valid UTC ISO 8601 timestamp close to the call time for any lastUrl/storageState', async () => {
    await fc.assert(
      fc.asyncProperty(lastUrlArb, storageStateArb, async (lastUrl, state) => {
        const page = fakePage(lastUrl);
        const sandbox = new BrowserSandbox(async () => fakeContext(page, state), 'github');
        await sandbox.open();

        const before = Date.now();
        const snap = await sandbox.snapshot();
        const after = Date.now();

        expect(typeof snap.capturedAt).toBe('string');
        expect(snap.capturedAt).toMatch(ISO_UTC);
        const t = Date.parse(snap.capturedAt!);
        expect(Number.isNaN(t)).toBe(false);
        expect(new Date(t).toISOString()).toBe(snap.capturedAt);
        expect(t).toBeGreaterThanOrEqual(before - TOLERANCE_MS);
        expect(t).toBeLessThanOrEqual(after + TOLERANCE_MS);

        expect(snap.lastUrl).toBe(lastUrl);
        expect(snap.storageState).toEqual(state);
        await sandbox.close();
      }),
      { numRuns: 100 },
    );
  });
});
