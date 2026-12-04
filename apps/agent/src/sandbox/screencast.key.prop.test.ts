import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { Screencast } from './screencast.js';
import type { BrowserSandbox } from './browserSandbox.js';

type Call = { method: string; params?: Record<string, unknown> };

/** Fake sandbox whose context.newCDPSession returns a recording fake CDP session. */
function makeFake(): { sandbox: BrowserSandbox; calls: Call[] } {
  const calls: Call[] = [];
  const cdp = {
    on: () => undefined,
    send: async (method: string, params?: Record<string, unknown>) => {
      calls.push({ method, params });
      return {};
    },
    detach: async () => undefined,
  };
  const page = { on: () => undefined, off: () => undefined };
  const context = { newCDPSession: async () => cdp };
  const sandbox = {
    getPage: () => page,
    getContext: () => context,
  } as unknown as BrowserSandbox;
  return { sandbox, calls };
}

// Keys present in screencast.ts KEY_MAP (not exported, mirrored here).
const KNOWN_KEYS = [
  'Backspace',
  'Tab',
  'Enter',
  'Escape',
  'Delete',
  'ArrowLeft',
  'ArrowUp',
  'ArrowRight',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Control',
  'Shift',
  'Alt',
  'Meta',
  ' ',
  'a',
  'c',
  'v',
  'x',
  'z',
];

const keyArb = fc.oneof(
  fc.constantFrom(...KNOWN_KEYS),
  fc.constantFrom('F1', 'F12', 'Insert', 'b', 'Z', '1', 'ё', 'CapsLock', 'Unidentified'),
  fc.string({ minLength: 1, maxLength: 12 }),
);
// CDP modifiers bitmask: Alt=1, Ctrl=2, Meta=4, Shift=8.
const modifiersArb = fc.option(fc.integer({ min: 0, max: 15 }), { nil: undefined });

describe('Screencast keyboard forwarding', () => {
  // Feature: browser-session-reliability, Property 11: Клавіатурний ввід — рівно keydown+keyup у порядку, з тими самими даними
  // **Validates: Requirements 5.1, 5.8**
  it('sends exactly rawKeyDown then keyUp with identical key/code/virtual key code', async () => {
    await fc.assert(
      fc.asyncProperty(keyArb, modifiersArb, async (key, modifiers) => {
        const { sandbox, calls } = makeFake();
        const sc = new Screencast(sandbox, () => undefined);
        await sc.start();
        calls.length = 0; // ignore start-time calls (Page.startScreencast)
        try {
          const res = await sc.input({ kind: 'key', key, modifiers });
          expect(res).toEqual({ ok: true });

          expect(calls).toHaveLength(2);
          expect(calls.every((c) => c.method === 'Input.dispatchKeyEvent')).toBe(true);
          const [down = {}, up = {}] = calls.map((c) => c.params ?? {});
          expect(down.type).toBe('rawKeyDown');
          expect(up.type).toBe('keyUp');
          for (const field of [
            'key',
            'code',
            'windowsVirtualKeyCode',
            'nativeVirtualKeyCode',
            'modifiers',
          ]) {
            expect(down[field]).toEqual(up[field]);
          }
          expect(down.key).toBe(key);
          expect(down.modifiers).toBe(modifiers ?? 0);
          if (KNOWN_KEYS.includes(key)) {
            expect(typeof down.code).toBe('string');
            expect(typeof down.windowsVirtualKeyCode).toBe('number');
          }
        } finally {
          await sc.stop(); // clears keepAlive timer
        }
      }),
      { numRuns: 100 },
    );
  });
});
