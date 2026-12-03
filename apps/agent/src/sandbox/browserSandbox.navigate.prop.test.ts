import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { BrowserContext, Page } from 'playwright';
import { BrowserSandbox } from './browserSandbox.js';

/** Page stand-in whose goto() throws the queued failures, then succeeds. */
function fakePage(failures: unknown[]): { page: Page; gotoCalls: string[] } {
  const frame = {};
  let current = 'about:blank';
  const gotoCalls: string[] = [];
  const page = {
    url: () => current,
    on: () => undefined,
    mainFrame: () => frame,
    goto: async (url: string) => {
      gotoCalls.push(url);
      if (failures.length > 0) throw failures.shift();
      current = url;
      return null;
    },
  } as unknown as Page;
  return { page, gotoCalls };
}

function fakeContext(page: Page, onClose: () => void): BrowserContext {
  return {
    pages: () => [page],
    newPage: async () => page,
    cookies: async () => [],
    addCookies: async () => undefined,
    addInitScript: async () => undefined,
    close: async () => {
      onClose();
    },
  } as unknown as BrowserContext;
}

/** Error messages in the shapes Playwright produces, plus empty/blank ones. */
const messageArb = fc.oneof(
  fc.constantFrom(
    'net::ERR_INTERNET_DISCONNECTED at https://example.com/',
    'net::ERR_NAME_NOT_RESOLVED at https://no-such-host.invalid/',
    'net::ERR_CONNECTION_RESET',
    'net::ERR_CONNECTION_REFUSED',
    'page.goto: Timeout 30000ms exceeded.',
    '',
    '   ',
  ),
  fc.string(),
);

/** Thrown values: mostly Error instances (Playwright), also non-Error throws. */
const navErrorArb: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 4, arbitrary: messageArb.map((m) => new Error(m)) },
  { weight: 1, arbitrary: messageArb },
  { weight: 1, arbitrary: fc.constantFrom(undefined, null) },
);

const validUrlArb = fc.webUrl({ validSchemes: ['http', 'https'] });

describe('BrowserSandbox.run navigate failure', () => {
  // Feature: browser-session-reliability, Property 16: Невдала навігація не закриває сесію
  // **Validates: Requirements 6.5**
  it('returns ok:false with a non-empty error, keeps the context open, and a retry works', async () => {
    await fc.assert(
      fc.asyncProperty(navErrorArb, validUrlArb, async (thrown, url) => {
        let closeCalls = 0;
        const { page, gotoCalls } = fakePage([thrown]);
        const sandbox = new BrowserSandbox(
          async () => fakeContext(page, () => (closeCalls += 1)),
          'github',
        );
        await sandbox.open();

        const failed = await sandbox.run({ kind: 'navigate', url });
        expect(failed.ok).toBe(false);
        expect(typeof failed.error).toBe('string');
        expect(failed.error!.trim().length).toBeGreaterThan(0);

        expect(closeCalls).toBe(0);
        expect(sandbox.getContext()).not.toBeNull();
        expect(sandbox.getPage()).toBe(page);

        const retry = await sandbox.run({ kind: 'navigate', url });
        expect(retry.ok).toBe(true);
        expect(retry.url).toBe(url);
        expect(gotoCalls).toEqual([url, url]);
        expect(closeCalls).toBe(0);
      }),
      { numRuns: 100 },
    );
  });
});
