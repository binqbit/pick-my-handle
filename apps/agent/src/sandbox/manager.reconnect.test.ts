/**
 * SandboxManager.reconnectOrRestore (task 5.3): Reconnect to a live sandbox,
 * Restore with exactly one launch otherwise, UI session events, failures.
 * playwright is faked; disableXvfb keeps Xvfb out of the picture.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  launches: [] as string[],
  failNext: null as Error | null,
  connected: true,
}));

vi.mock('playwright', async () => {
  const { EventEmitter } = await import('node:events');
  const chromium = {
    launchPersistentContext: vi.fn(async (dir: string) => {
      state.launches.push(dir);
      // Yield so concurrent callers overlap with the launch.
      await new Promise((r) => setTimeout(r, 5));
      if (state.failNext) {
        const e = state.failNext;
        state.failNext = null;
        throw e;
      }
      const page = { on: () => undefined, url: () => 'about:blank', route: async () => undefined };
      const ctx: any = new EventEmitter();
      Object.assign(ctx, {
        pages: () => [page],
        newPage: async () => page,
        addInitScript: async () => undefined,
        addCookies: async () => undefined,
        cookies: async () => [],
        browser: () => ({ isConnected: () => state.connected }),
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

import { RESTORE_WARNING, SandboxManager, type SandboxSessionEvent } from './manager.js';
import { ProfileLockRegistry } from './profileLock.js';
import { setDiagSink } from './diagLog.js';

const ROOT = mkdtempSync(join(tmpdir(), 'pmh-reconnect-'));
let restoreSink: () => void;
let locks: ProfileLockRegistry;

beforeEach(() => {
  state.launches.length = 0;
  state.failNext = null;
  state.connected = true;
  restoreSink = setDiagSink(() => undefined);
  locks = new ProfileLockRegistry();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  restoreSink();
  vi.restoreAllMocks();
});

const newManager = () =>
  new SandboxManager({ headed: true, dataDir: ROOT, disableXvfb: true, profileLocks: locks });

const collect = (m: SandboxManager) => {
  const events: SandboxSessionEvent[] = [];
  m.onSessionEvent((e) => events.push(e));
  return events;
};

describe('reconnectOrRestore', () => {
  it('first launch is a restore without a UI notification; next call reconnects to the same sandbox', async () => {
    const m = newManager();
    const events = collect(m);
    const first = await m.reconnectOrRestore('ws-first' as never);
    expect(first.kind).toBe('restore');
    expect(state.launches).toHaveLength(1);
    expect(events).toEqual([]);

    const again = await m.reconnectOrRestore('ws-first' as never);
    expect(again.kind).toBe('reconnect');
    expect(again.sandbox).toBe(first.sandbox);
    expect(state.launches).toHaveLength(1);
    expect(events).toEqual([{ kind: 'reconnected', workspaceId: 'ws-first' }]);
    await m.dispose();
  });

  it('after Chrome exits, restores on the same profile once and notifies the UI', async () => {
    const m = newManager();
    const events = collect(m);
    const { sandbox } = await m.reconnectOrRestore('ws-exit' as never);
    (sandbox.getContext() as unknown as { emit: (e: string) => void }).emit('close');
    await vi.waitFor(() => expect(locks.isLocked('ws-exit')).toBe(false));

    const next = await m.reconnectOrRestore('ws-exit' as never);
    expect(next.kind).toBe('restore');
    expect(next.sandbox).not.toBe(sandbox);
    expect(state.launches).toEqual([m.profileDir('ws-exit'), m.profileDir('ws-exit')]);
    expect(events).toEqual([
      { kind: 'restored', workspaceId: 'ws-exit', message: RESTORE_WARNING },
    ]);
    expect(RESTORE_WARNING).toMatch(/tabs/i);
    await m.dispose();
  });

  it('treats an existing profile dir from an earlier run as a previous session', async () => {
    const m = newManager();
    mkdirSync(m.profileDir('ws-disk'), { recursive: true });
    const events = collect(m);
    const r = await m.reconnectOrRestore('ws-disk' as never);
    expect(r.kind).toBe('restore');
    expect(events.map((e) => e.kind)).toEqual(['restored']);
    await m.dispose();
  });

  it('a disconnected browser whose close event was missed is restored, not reconnected', async () => {
    const m = newManager();
    const { sandbox } = await m.reconnectOrRestore('ws-dead' as never);
    state.connected = false;
    const next = await m.reconnectOrRestore('ws-dead' as never);
    state.connected = true;
    expect(next.kind).toBe('restore');
    expect(next.sandbox).not.toBe(sandbox);
    expect(state.launches).toHaveLength(2);
    await m.dispose();
  });

  it('concurrent calls launch Chrome exactly once and share the sandbox', async () => {
    const m = newManager();
    const events = collect(m);
    mkdirSync(m.profileDir('ws-conc'), { recursive: true });
    const results = await Promise.all(
      [1, 2, 3, 4].map(() => m.reconnectOrRestore('ws-conc' as never)),
    );
    expect(state.launches).toHaveLength(1);
    expect(new Set(results.map((r) => r.sandbox)).size).toBe(1);
    expect(results.every((r) => r.kind === 'restore')).toBe(true);
    expect(events.filter((e) => e.kind === 'restored')).toHaveLength(1);
    await m.dispose();
  });

  it('getOrCreate returns the same sandbox as reconnectOrRestore', async () => {
    const m = newManager();
    const sb = await m.getOrCreate('ws-wrap' as never);
    expect((await m.reconnectOrRestore('ws-wrap' as never)).sandbox).toBe(sb);
    expect(await m.getOrCreate('ws-wrap' as never)).toBe(sb);
    expect(state.launches).toHaveLength(1);
    await m.dispose();
  });

  it('a failed restore propagates the error, releases the lock and leaves the profile untouched', async () => {
    const m = newManager();
    const events = collect(m);
    const { sandbox } = await m.reconnectOrRestore('ws-fail' as never);
    await m.closeSandbox('ws-fail' as never);
    const dir = m.profileDir('ws-fail');
    const before = readdirSync(dir).sort();
    void sandbox;

    state.failNext = new Error('boom');
    await expect(m.reconnectOrRestore('ws-fail' as never)).rejects.toThrow(/ws-fail.*boom/);
    await vi.waitFor(() => expect(locks.isLocked('ws-fail')).toBe(false));
    expect(m.has('ws-fail' as never)).toBe(false);
    await vi.waitFor(() => expect(readdirSync(dir).sort()).toEqual(before));
    expect(events.filter((e) => e.kind === 'restored')).toHaveLength(0);
    expect(existsSync(dir)).toBe(true);

    // The next attempt is a normal restore.
    const ok = await m.reconnectOrRestore('ws-fail' as never);
    expect(ok.kind).toBe('restore');
    await m.dispose();
  });

  it('unsubscribed listeners receive nothing; a throwing listener does not break the call', async () => {
    const m = newManager();
    const seen: SandboxSessionEvent[] = [];
    const off = m.onSessionEvent((e) => seen.push(e));
    m.onSessionEvent(() => {
      throw new Error('listener bug');
    });
    off();
    await m.reconnectOrRestore('ws-l' as never);
    await expect(m.reconnectOrRestore('ws-l' as never)).resolves.toMatchObject({
      kind: 'reconnect',
    });
    expect(seen).toEqual([]);
    await m.dispose();
  });
});
