import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { SandboxInput } from '@pmh/core';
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

const coord = fc.integer({ min: -100_000, max: 100_000 });
const button = fc.option(fc.constantFrom('left' as const, 'right' as const, 'middle' as const), {
  nil: undefined,
});
const clickCount = fc.option(fc.integer({ min: 1, max: 3 }), { nil: undefined });

const mouseEvent: fc.Arbitrary<SandboxInput> = fc.oneof(
  fc.record({ kind: fc.constant('click' as const), x: coord, y: coord, button, clickCount }),
  fc.record({ kind: fc.constant('mousedown' as const), x: coord, y: coord, button, clickCount }),
  fc.record({ kind: fc.constant('mouseup' as const), x: coord, y: coord, button, clickCount }),
  fc.record({
    kind: fc.constant('mousemove' as const),
    x: coord,
    y: coord,
    buttons: fc.option(fc.integer({ min: 0, max: 7 }), { nil: undefined }),
  }),
  fc.record({
    kind: fc.constant('scroll' as const),
    x: coord,
    y: coord,
    deltaY: coord,
    deltaX: fc.option(coord, { nil: undefined }),
  }),
);

describe('Screencast mouse/scroll forwarding', () => {
  // Feature: browser-session-reliability, Property 12: Клік/скрол/рух миші передаються без трансформації координат
  // **Validates: Requirements 5.2, 5.3, 5.8**
  it('forwards click/scroll/mouse events to CDP with identical coordinates, button and deltas', async () => {
    await fc.assert(
      fc.asyncProperty(mouseEvent, async (ev) => {
        const { sandbox, calls } = makeFake();
        const sc = new Screencast(sandbox, () => undefined);
        await sc.start();
        calls.length = 0; // ignore start-time calls (Page.startScreencast)
        try {
          const res = await sc.input(ev);
          expect(res).toEqual({ ok: true });

          const mouseCalls = calls.filter((c) => c.method === 'Input.dispatchMouseEvent');
          expect(mouseCalls.length).toBe(calls.length);
          const p = mouseCalls.map((c) => c.params ?? {});
          // Single-event cases assert toHaveLength(1) before reading `first`.
          const first = p[0] ?? {};

          switch (ev.kind) {
            case 'click': {
              expect(p.map((x) => x.type)).toEqual(['mousePressed', 'mouseReleased']);
              for (const call of p) {
                expect(call.x).toBe(ev.x);
                expect(call.y).toBe(ev.y);
                expect(call.button).toBe(ev.button ?? 'left');
                expect(call.clickCount).toBe(ev.clickCount ?? 1);
              }
              break;
            }
            case 'mousedown':
            case 'mouseup': {
              expect(p).toHaveLength(1);
              expect(first.type).toBe(ev.kind === 'mousedown' ? 'mousePressed' : 'mouseReleased');
              expect(first.x).toBe(ev.x);
              expect(first.y).toBe(ev.y);
              expect(first.button).toBe(ev.button ?? 'left');
              expect(first.clickCount).toBe(ev.clickCount ?? 1);
              break;
            }
            case 'mousemove': {
              expect(p).toHaveLength(1);
              expect(first.type).toBe('mouseMoved');
              expect(first.x).toBe(ev.x);
              expect(first.y).toBe(ev.y);
              expect(first.buttons).toBe(ev.buttons ?? 0);
              break;
            }
            case 'scroll': {
              expect(p).toHaveLength(1);
              expect(first.type).toBe('mouseWheel');
              expect(first.x).toBe(ev.x);
              expect(first.y).toBe(ev.y);
              expect(first.deltaY).toBe(ev.deltaY);
              expect(first.deltaX).toBe(ev.deltaX ?? 0);
              break;
            }
            default:
              throw new Error(`unexpected kind ${ev.kind}`);
          }
        } finally {
          await sc.stop(); // clears keepAlive/nav timers
        }
      }),
      { numRuns: 100 },
    );
  });
});
