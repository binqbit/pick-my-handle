/**
 * Property test for SandboxManager.reconnectOrRestore (task 5.5).
 * Random sequences of calls, simulated Chrome exits ('close' emitted on the
 * context), simulated disconnects (browser().isConnected() → false without a
 * 'close' event) and concurrent bursts are checked against a model that tracks
 * per-Workspace liveness and launch counts.
 * playwright is faked; disableXvfb keeps Xvfb out of the picture.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  launches: [] as string[],
}));

vi.mock('playwright', async () => {
  const { EventEmitter } = await import('node:events');
  const chromium = {
    launchPersistentContext: vi.fn(async (dir: string) => {
      state.launches.push(dir);
      // Yield so concurrent callers overlap with the launch.
      await new Promise((r) => setTimeout(r, 1));
      const page = { on: () => undefined, url: () => 'about:blank', route: async () => undefined };
      const ctx: any = new EventEmitter();
      ctx.connected = true;
      Object.assign(ctx, {
        pages: () => [page],
        newPage: async () => page,
        addInitScript: async () => undefined,
        addCookies: async () => undefined,
        cookies: async () => [],
        browser: () => ({ isConnected: () => ctx.connected }),
        route: async () => undefined,
        close: async () => {
          ctx.emit('close');
        },
      });
      return ctx;
    }),
    // Spawn path: the fake Chrome's default context comes from the same factory.
    connectOverCDP: async (ws: string) =>
      (await import('./__tests__/fakeChrome.js')).connectFake(ws, (dir, view) =>
        (chromium.launchPersistentContext as (...a: unknown[]) => unknown)(dir, view),
      ),
  };
  return { chromium, default: { chromium } };
});

vi.mock('./chromeProcess.js', async (orig) =>
  (await import('./__tests__/fakeChrome.js')).fakeChromeProcessModule(
    await orig<Record<string, unknown>>(),
  ),
);

import { SandboxManager, type SandboxManagerOptions } from './manager.js';
import type { BrowserSandbox } from './browserSandbox.js';
import { ProfileLockRegistry } from './profileLock.js';
import { setDiagSink } from './diagLog.js';

const ROOT = mkdtempSync(join(tmpdir(), 'pmh-reconnect-prop-'));
const WORKSPACES = 3;
let restoreSink: () => void;
let runId = 0;

beforeEach(() => {
  state.launches.length = 0;
  restoreSink = setDiagSink(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  restoreSink();
  vi.restoreAllMocks();
});

type Op =
  | { t: 'call'; ws: number }
  | { t: 'exit'; ws: number }
  | { t: 'disconnect'; ws: number }
  | { t: 'burst'; calls: number[] };

const wsIdx = fc.integer({ min: 0, max: WORKSPACES - 1 });
const opArb: fc.Arbitrary<Op> = fc.oneof(
  { arbitrary: wsIdx.map((ws) => ({ t: 'call' as const, ws })), weight: 3 },
  { arbitrary: wsIdx.map((ws) => ({ t: 'exit' as const, ws })), weight: 1 },
  { arbitrary: wsIdx.map((ws) => ({ t: 'disconnect' as const, ws })), weight: 1 },
  {
    arbitrary: fc
      .array(wsIdx, { minLength: 2, maxLength: 6 })
      .map((calls) => ({ t: 'burst' as const, calls })),
    weight: 2,
  },
);

type Ctx = { connected: boolean; emit: (e: string) => void };
const ctxOf = (sb: BrowserSandbox) => sb.getContext() as unknown as Ctx;

describe('reconnectOrRestore (property)', () => {
  // Feature: browser-session-reliability, Property 4: reconnectOrRestore вибирає Reconnect тоді й лише тоді, коли сесія жива
  // **Validates: Requirements 2.2, 2.7**
  it('reconnects iff the session is alive; otherwise restores with exactly one launch, also under concurrency', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 12 }), async (ops) => {
        const run = ++runId;
        const locks = new ProfileLockRegistry();
        // Egress options (if/when present) are disabled; unknown keys are harmless.
        const opts = {
          headed: true,
          dataDir: ROOT,
          disableXvfb: true,
          profileLocks: locks,
          egressFetch: null,
        } as SandboxManagerOptions;
        const m = new SandboxManager(opts);
        const ids = Array.from({ length: WORKSPACES }, (_, i) => `ws-${run}-${i}`);
        const dirs = ids.map((id) => m.profileDir(id as never));
        const launchesOf = (i: number) => state.launches.filter((d) => d === dirs[i]).length;

        // Model: the current sandbox (if any) and whether it is alive.
        const model = ids.map(() => ({
          sandbox: null as BrowserSandbox | null,
          alive: false,
          launches: 0,
        }));

        /** Check one (or a burst of) reconnectOrRestore result(s) for workspace i. */
        const expectOpen = (i: number, results: { sandbox: BrowserSandbox; kind: string }[]) => {
          const s = model[i]!;
          if (s.alive) {
            for (const r of results) {
              expect(r.kind).toBe('reconnect');
              expect(r.sandbox).toBe(s.sandbox);
            }
          } else {
            s.launches += 1;
            for (const r of results) expect(r.kind).toBe('restore');
            expect(new Set(results.map((r) => r.sandbox)).size).toBe(1);
            expect(results[0]!.sandbox).not.toBe(s.sandbox);
            s.sandbox = results[0]!.sandbox;
            s.alive = true;
          }
          expect(launchesOf(i)).toBe(s.launches);
          expect(locks.isLocked(ids[i]!)).toBe(true);
        };

        try {
          for (const op of ops) {
            if (op.t === 'call') {
              expectOpen(op.ws, [await m.reconnectOrRestore(ids[op.ws] as never)]);
            } else if (op.t === 'burst') {
              const results = await Promise.all(
                op.calls.map((i) => m.reconnectOrRestore(ids[i] as never)),
              );
              for (const i of new Set(op.calls)) {
                expectOpen(
                  i,
                  results.filter((_, k) => op.calls[k] === i),
                );
              }
            } else {
              const s = model[op.ws]!;
              if (!s.alive || !s.sandbox) continue;
              const ctx = ctxOf(s.sandbox);
              if (op.t === 'exit') {
                // Chrome process exited: Playwright emits 'close' on the context.
                ctx.emit('close');
                await vi.waitFor(() => expect(locks.isLocked(ids[op.ws]!)).toBe(false));
                expect(m.has(ids[op.ws] as never)).toBe(false);
              } else {
                // Browser disconnected but the 'close' event was missed.
                ctx.connected = false;
              }
              s.alive = false;
            }
          }
          // No launches beyond what the model predicts, across all workspaces.
          expect(state.launches.filter((d) => dirs.includes(d)).length).toBe(
            model.reduce((n, s) => n + s.launches, 0),
          );
        } finally {
          await m.dispose();
        }
      }),
      { numRuns: 100 },
    );
  }, 120_000);
});
