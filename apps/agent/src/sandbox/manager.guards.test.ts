/**
 * Launch guards in SandboxManager.launchProfile (task 5.2): root refusal,
 * Profile_Lock ordering and release, Control_Config options, route warning.
 * playwright is faked; disableXvfb keeps Xvfb out of the picture.
 */
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  launches: [] as Array<{ dir: string; opts: Record<string, any> }>,
  failNext: null as Error | null,
  contexts: [] as any[],
}));

vi.mock('playwright', async () => {
  const { EventEmitter } = await import('node:events');
  const chromium = {
    launchPersistentContext: vi.fn(async (dir: string, opts: Record<string, any>) => {
      state.launches.push({ dir, opts });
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
        browser: () => null,
        route: async () => undefined,
        close: async () => {
          ctx.emit('close');
        },
      });
      state.contexts.push(ctx);
      return ctx;
    }),
  };
  return { chromium, default: { chromium } };
});

import { SandboxManager } from './manager.js';
import { PROFILE_LOCK_FILE, ProfileLockRegistry } from './profileLock.js';
import { setDiagSink } from './diagLog.js';

const ROOT = mkdtempSync(join(tmpdir(), 'pmh-guards-'));
let lines: string[] = [];
let restoreSink: () => void;
let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  state.launches.length = 0;
  state.contexts.length = 0;
  state.failNext = null;
  lines = [];
  restoreSink = setDiagSink((l) => lines.push(l));
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  restoreSink();
  vi.restoreAllMocks();
});

const newManager = (extra: Record<string, unknown> = {}) =>
  new SandboxManager({ headed: true, dataDir: ROOT, disableXvfb: true, profileLocks: new ProfileLockRegistry(), ...extra });

describe('launchProfile guards', () => {
  it('refuses to launch as root without launching Chrome or taking a lock', async () => {
    vi.spyOn(process as { getuid: () => number }, 'getuid').mockReturnValue(0);
    const m = newManager();
    await expect(m.getOrCreate('ws-root' as never)).rejects.toThrow(/ws-root.*root/);
    expect(state.launches).toHaveLength(0);
    expect(existsSync(join(m.profileDir('ws-root'), PROFILE_LOCK_FILE))).toBe(false);
    expect(lines.some((l) => l.includes('launch-failed') && l.includes('"uid":0'))).toBe(true);
  });

  it('launches with chromiumSandbox, viewport null, launch timeout and the lock held; releases on close', async () => {
    const m = newManager();
    const sb = await m.getOrCreate('ws-a' as never);
    const { opts, dir } = state.launches[0]!;
    expect(opts.chromiumSandbox).toBe(true);
    expect(opts.viewport).toBeNull();
    expect(opts.timeout).toBeLessThanOrEqual(30_000);
    expect(opts.args).not.toContain('--no-sandbox');
    expect(existsSync(join(dir, PROFILE_LOCK_FILE))).toBe(true);
    expect(lines.some((l) => l.includes('"event":"session-start"') && l.includes('"chromiumSandbox"'))).toBe(true);
    expect(lines.some((l) => l.includes('"event":"interception-routes"') && l.includes('"registeredRoutes":0'))).toBe(true);

    // A crash/exit is reported as a context 'close' event.
    (sb.getContext() as unknown as { emit: (e: string) => void }).emit('close');
    expect(m.has('ws-a' as never)).toBe(false);
    await vi.waitFor(() => expect(existsSync(join(dir, PROFILE_LOCK_FILE))).toBe(false));
    await m.dispose();
  });

  it('sets no channel when browserPath or a test flag is given', async () => {
    const a = newManager({ browserPath: '/opt/chrome/chrome' });
    await a.getOrCreate('ws-path' as never);
    expect(state.launches.at(-1)!.opts.channel).toBeUndefined();
    await a.dispose();
    const b = newManager({ allowBundledChromium: true });
    await b.getOrCreate('ws-bundled' as never);
    expect(state.launches.at(-1)!.opts.channel).toBeUndefined();
    await b.dispose();
  });

  it('a second launch for a locked workspace is rejected without launching Chrome', async () => {
    const locks = new ProfileLockRegistry();
    const m1 = newManager({ profileLocks: locks });
    const m2 = newManager({ profileLocks: locks });
    await m1.getOrCreate('ws-b' as never);
    await expect(m2.getOrCreate('ws-b' as never)).rejects.toThrow(/ws-b.*in use|profile in use.*ws-b/);
    expect(state.launches).toHaveLength(1);
    expect(locks.isLocked('ws-b')).toBe(true);
    await m1.dispose();
    expect(locks.isLocked('ws-b')).toBe(false);
  });

  it('a failed launch releases the lock, names the workspace and is not retried', async () => {
    const locks = new ProfileLockRegistry();
    const m = newManager({ profileLocks: locks });
    state.failNext = new Error('Failed to start the sandbox');
    await expect(m.getOrCreate('ws-c' as never)).rejects.toThrow(/ws-c.*sandbox failed to start/i);
    expect(state.launches).toHaveLength(1);
    expect(state.launches[0]!.opts.chromiumSandbox).toBe(true);
    expect(locks.isLocked('ws-c')).toBe(false);
    expect(existsSync(join(m.profileDir('ws-c'), PROFILE_LOCK_FILE))).toBe(false);
    await m.dispose();
  });

  it('warns when an interception route is registered after launch', async () => {
    const m = newManager();
    const sb = await m.getOrCreate('ws-d' as never);
    await sb.getContext()!.route('**/*', () => undefined);
    expect(warnSpy.mock.calls.some((c) => /interception route registered.*ws-d/.test(String(c[0])))).toBe(true);
    expect(lines.some((l) => l.includes('interception-route-registered') && l.includes('"level":"warn"'))).toBe(true);
    await m.dispose();
  });
});
