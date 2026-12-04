import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { SandboxInput } from '@pmh/core';
import { Screencast } from './screencast.js';
import type { BrowserSandbox } from './browserSandbox.js';

type Call = { method: string; params: unknown };

/**
 * Recording fake CDP session. `Input.*` sends can be held "in flight" (pending)
 * until `releaseAll()` to simulate events still travelling when the connection drops.
 */
class FakeCdp {
  readonly calls: Call[] = [];
  private pending: Array<() => void> = [];
  constructor(private readonly holdInput: boolean) {}
  on(): void {}
  off(): void {}
  send(method: string, params?: unknown): Promise<unknown> {
    this.calls.push({ method, params });
    if (this.holdInput && method.startsWith('Input.')) {
      return new Promise((resolve) => this.pending.push(() => resolve(undefined)));
    }
    return Promise.resolve(undefined);
  }
  detach(): Promise<void> {
    return Promise.resolve();
  }
  releaseAll(): void {
    const p = this.pending;
    this.pending = [];
    for (const r of p) r();
  }
  inputCalls(): Call[] {
    return this.calls.filter((c) => c.method.startsWith('Input.'));
  }
}

/** Fake sandbox whose context hands out the given CDP sessions in order. */
function fakeSandbox(sessions: FakeCdp[]): BrowserSandbox {
  const page = { on: () => undefined, off: () => undefined };
  const context = {
    newCDPSession: async () => {
      const s = sessions.shift();
      if (!s) throw new Error('no fake CDP session left');
      return s;
    },
  };
  return { getPage: () => page, getContext: () => context } as unknown as BrowserSandbox;
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const coord = fc.integer({ min: 0, max: 2000 });
const button = fc.constantFrom('left' as const, 'right' as const, 'middle' as const);
const inputArb: fc.Arbitrary<SandboxInput> = fc.oneof(
  fc.record({ kind: fc.constant('mousemove' as const), x: coord, y: coord }),
  fc.record({ kind: fc.constant('mousedown' as const), x: coord, y: coord, button }),
  fc.record({ kind: fc.constant('mouseup' as const), x: coord, y: coord, button }),
  fc.record({ kind: fc.constant('click' as const), x: coord, y: coord, button }),
  fc.record({
    kind: fc.constant('scroll' as const),
    x: coord,
    y: coord,
    deltaY: fc.integer({ min: -500, max: 500 }),
  }),
  fc.record({
    kind: fc.constant('key' as const),
    key: fc.constantFrom('Enter', 'Backspace', 'Tab', 'ArrowLeft', 'a', 'z', 'F5'),
    modifiers: fc.integer({ min: 0, max: 15 }),
  }),
  fc.record({
    kind: fc.constant('text' as const),
    text: fc.string({ minLength: 1, maxLength: 20 }),
  }),
);

describe('Screencast — no input replay after reconnect', () => {
  // Feature: browser-session-reliability, Property 15: Події вводу не буферизуються для replay після розриву
  // **Validates: Requirements 5.9**
  it('events sent through a stopped Screencast never reach the CDP session of a new Screencast', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(inputArb, { minLength: 0, maxLength: 15 }),
        fc.nat(),
        fc.array(inputArb, { minLength: 0, maxLength: 8 }),
        async (oldEvents, stopSeed, newEvents) => {
          const stopAt = oldEvents.length === 0 ? 0 : stopSeed % (oldEvents.length + 1);

          const oldCdp = new FakeCdp(true); // holds Input.* in flight across the drop
          const newCdp = new FakeCdp(false);
          const refCdp = new FakeCdp(false);
          const sandbox = fakeSandbox([oldCdp, newCdp]);
          const refSandbox = fakeSandbox([refCdp]);

          const oldSc = new Screencast(sandbox, () => undefined);
          const newSc = new Screencast(sandbox, () => undefined);
          const refSc = new Screencast(refSandbox, () => undefined);
          try {
            await oldSc.start();

            // Fire events without awaiting so some are still in flight at stop().
            const inflight: Promise<unknown>[] = [];
            for (let i = 0; i < stopAt; i++) inflight.push(oldSc.input(oldEvents[i]!));
            await oldSc.stop();
            // Late events arriving on the old (now stopped) Screencast.
            for (let i = stopAt; i < oldEvents.length; i++)
              inflight.push(oldSc.input(oldEvents[i]!));

            // Reconnect: a brand new Screencast with its own CDP session.
            await newSc.start();
            // Let the in-flight old sends complete after the new session exists.
            // Multi-step events (click, key) issue a 2nd send only after the 1st
            // resolves, so keep releasing until every in-flight input settles.
            let settled = false;
            void Promise.all(inflight).then(() => {
              settled = true;
            });
            for (let guard = 0; !settled && guard < 1000; guard++) {
              oldCdp.releaseAll();
              await flush();
            }
            expect(settled).toBe(true);

            for (const ev of newEvents) await newSc.input(ev);

            // Reference: what the new events alone produce on a fresh session.
            await refSc.start();
            for (const ev of newEvents) await refSc.input(ev);

            expect(newCdp.inputCalls()).toEqual(refCdp.inputCalls());
          } finally {
            oldCdp.releaseAll();
            await oldSc.stop();
            await newSc.stop();
            await refSc.stop();
          }
        },
      ),
      { numRuns: 100 },
    );
  }, 60_000);
});
