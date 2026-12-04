import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { MAX_INSERT_TEXT_LENGTH, Screencast } from './screencast.js';
import type { BrowserSandbox } from './browserSandbox.js';

// Feature: browser-session-reliability, Property 14: Вставка тексту — ідентичність до 10 000 символів, повна відмова після

interface SentCall {
  method: string;
  params: unknown;
}

/** Recording fake CDP session: stores every `send` call, no real browser. */
function makeFakeSandbox(calls: SentCall[]): BrowserSandbox {
  const cdp = {
    on: () => undefined,
    send: async (method: string, params?: unknown) => {
      calls.push({ method, params });
      return {};
    },
    detach: async () => undefined,
  };
  const page = { on: () => undefined, off: () => undefined };
  const context = { newCDPSession: async () => cdp };
  return {
    getPage: () => page,
    getContext: () => context,
  } as unknown as BrowserSandbox;
}

/**
 * Length is measured as JS `string.length` (UTF-16 code units), matching the
 * implementation (`ev.text.length > MAX_INSERT_TEXT_LENGTH`). The string is
 * built from a repeated pattern of arbitrary Unicode code points (incl. astral
 * ones → surrogate pairs) truncated to exactly `len` UTF-16 units; a pair that
 * would be split at the end is replaced by an ASCII char so the text stays
 * well-formed.
 */
const textArb: fc.Arbitrary<string> = fc
  .tuple(
    fc.oneof(
      fc.integer({ min: 0, max: 10_050 }),
      fc.integer({ min: MAX_INSERT_TEXT_LENGTH - 10, max: MAX_INSERT_TEXT_LENGTH + 10 }),
      fc.constantFrom(0, 1, MAX_INSERT_TEXT_LENGTH, MAX_INSERT_TEXT_LENGTH + 1, 10_050),
    ),
    fc.array(fc.string({ unit: 'binary', minLength: 1, maxLength: 1 }), {
      minLength: 1,
      maxLength: 64,
    }),
  )
  .map(([len, pattern]) => {
    let out = '';
    let i = 0;
    while (out.length < len) {
      const ch = pattern[i++ % pattern.length]!;
      out += out.length + ch.length <= len ? ch : 'a';
    }
    return out;
  });

describe('Screencast.input text (Property 14)', () => {
  it('passes text ≤ MAX unchanged to Input.insertText; rejects longer text without calling CDP', async () => {
    await fc.assert(
      fc.asyncProperty(textArb, async (text) => {
        const calls: SentCall[] = [];
        const sc = new Screencast(makeFakeSandbox(calls), () => undefined);
        await sc.start();
        try {
          const before = calls.length;
          const res = await sc.input({ kind: 'text', text });
          const inserts = calls.slice(before).filter((c) => c.method === 'Input.insertText');

          if (text.length <= MAX_INSERT_TEXT_LENGTH) {
            expect(res).toEqual({ ok: true });
            expect(inserts).toHaveLength(1);
            expect((inserts[0]!.params as { text: string }).text).toBe(text);
          } else {
            expect(inserts).toHaveLength(0);
            expect(res).toMatchObject({ ok: false, error: 'text-too-long' });
          }
        } finally {
          await sc.stop();
        }
      }),
      { numRuns: 100 },
    );
  });

  it('boundary: exactly MAX is accepted, MAX+1 is rejected', async () => {
    for (const [len, ok] of [
      [MAX_INSERT_TEXT_LENGTH, true],
      [MAX_INSERT_TEXT_LENGTH + 1, false],
    ] as const) {
      const calls: SentCall[] = [];
      const sc = new Screencast(makeFakeSandbox(calls), () => undefined);
      await sc.start();
      const res = await sc.input({ kind: 'text', text: 'я'.repeat(len) });
      await sc.stop();
      expect(res.ok).toBe(ok);
      expect(calls.filter((c) => c.method === 'Input.insertText')).toHaveLength(ok ? 1 : 0);
    }
  });
});
