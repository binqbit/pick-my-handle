// Feature: browser-session-reliability, Property 13: Драг — точна послідовність подій без втрати чи дублювання
/**
 * For any drag with N move points (0 ≤ N ≤ 50), Screencast sends exactly one
 * `mousePressed` at the start point, then N `mouseMoved` events in the same
 * order and with the same coordinates, then exactly one `mouseReleased` at the
 * end point.
 *
 * **Validates: Requirements 5.4, 5.8**
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { BrowserSandbox } from './browserSandbox.js';
import { Screencast } from './screencast.js';

interface SentCall {
  method: string;
  params: Record<string, unknown> | undefined;
}

/** Minimal recording CDP session: records every send(), resolves immediately. */
function makeRecordingCdp() {
  const calls: SentCall[] = [];
  const cdp = {
    send: (method: string, params?: Record<string, unknown>) => {
      calls.push({ method, params });
      return Promise.resolve({});
    },
    on: () => cdp,
    off: () => cdp,
    detach: () => Promise.resolve(),
  };
  return { cdp, calls };
}

function makeFakeSandbox(cdp: unknown): BrowserSandbox {
  const page = { on: () => page, off: () => page };
  const context = { newCDPSession: async () => cdp };
  return {
    getPage: () => page,
    getContext: () => context,
  } as unknown as BrowserSandbox;
}

const point = fc.record({
  x: fc.integer({ min: 0, max: 1280 }),
  y: fc.integer({ min: 0, max: 800 }),
});

describe('Property 13: drag event sequence', () => {
  it('sends one mousePressed, N mouseMoved in order, one mouseReleased', async () => {
    await fc.assert(
      fc.asyncProperty(
        point,
        fc.array(point, { minLength: 0, maxLength: 50 }),
        point,
        async (start, moves, end) => {
          const { cdp, calls } = makeRecordingCdp();
          const sc = new Screencast(makeFakeSandbox(cdp), () => undefined);
          await sc.start();
          try {
            // Ignore calls made during start() (Page.startScreencast etc.).
            calls.length = 0;

            await sc.input({ kind: 'mousedown', x: start.x, y: start.y });
            for (const m of moves) {
              await sc.input({ kind: 'mousemove', x: m.x, y: m.y, buttons: 1 });
            }
            await sc.input({ kind: 'mouseup', x: end.x, y: end.y });

            const mouse = calls
              .filter((c) => c.method === 'Input.dispatchMouseEvent')
              .map((c) => ({ type: c.params?.type, x: c.params?.x, y: c.params?.y }));

            expect(mouse).toEqual([
              { type: 'mousePressed', x: start.x, y: start.y },
              ...moves.map((m) => ({ type: 'mouseMoved', x: m.x, y: m.y })),
              { type: 'mouseReleased', x: end.x, y: end.y },
            ]);
            // No other CDP calls were made as a result of the drag input.
            expect(calls.length).toBe(moves.length + 2);
          } finally {
            await sc.stop();
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
