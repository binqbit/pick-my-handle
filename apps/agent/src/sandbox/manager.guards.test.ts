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
    // Spawn path: the fake Chrome's default context comes from the same factory.
    connectOverCDP: vi.fn(async (ws: string) =>
      (await import('./__tests__/fakeChrome.js')).connectFake(ws, (dir, view) =>
        (chromium.launchPersistentContext as (...a: unknown[]) => unknown)(dir, view),
      ),
    ),
  };
  return { chromium, default: { chromium } };
});

vi.mock('./chromeProcess.js', async (orig) =>
  (await import('./__tests__/fakeChrome.js')).fakeChromeProcessModule(
    await orig<Record<string, unknown>>(),
  ),
);

import { SandboxManager } from './manager.js';
import { PROFILE_LOCK_FILE, ProfileLockRegistry } from './profileLock.js';
import { setDiagSink } from './diagLog.js';
import { ALLOWED_LAUNCH_ARGS } from './launchConfig.js';
import { FAKE_SYSTEM_CHROME, fakeChrome, resetFakeChrome } from './__tests__/fakeChrome.js';

/** Flags Playwright's launchPersistentContext adds; none may reach a spawned Chrome. */
const PLAYWRIGHT_DEFAULT_FLAGS = [
  '--enable-automation',
  '--disable-extensions',
  '--disable-sync',
  '--use-mock-keychain',
  '--disable-component-update',
  '--disable-background-networking',
  '--disable-default-apps',
  '--remote-debugging-pipe',
  '--no-sandbox',
];

const ROOT = mkdtempSync(join(tmpdir(), 'pmh-guards-'));
let lines: string[] = [];
let restoreSink: () => void;
let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  state.launches.length = 0;
  state.contexts.length = 0;
  state.failNext = null;
  resetFakeChrome();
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
  new SandboxManager({
    headed: true,
    dataDir: ROOT,
    disableXvfb: true,
    profileLocks: new ProfileLockRegistry(),
    ...extra,
  });

describe('launchProfile guards', () => {
  it('refuses to launch as root without launching Chrome or taking a lock', async () => {
    vi.spyOn(process as { getuid: () => number }, 'getuid').mockReturnValue(0);
    const m = newManager();
    await expect(m.getOrCreate('ws-root' as never)).rejects.toThrow(/ws-root.*root/);
    expect(state.launches).toHaveLength(0);
    expect(fakeChrome.spawns).toHaveLength(0);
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
    expect(
      lines.some((l) => l.includes('"event":"session-start"') && l.includes('"chromiumSandbox"')),
    ).toBe(true);
    expect(
      lines.some(
        (l) => l.includes('"event":"interception-routes"') && l.includes('"registeredRoutes":0'),
      ),
    ).toBe(true);

    // A crash/exit is reported as a context 'close' event.
    (sb.getContext() as unknown as { emit: (e: string) => void }).emit('close');
    expect(m.has('ws-a' as never)).toBe(false);
    await vi.waitFor(() => expect(existsSync(join(dir, PROFILE_LOCK_FILE))).toBe(false));
    await m.dispose();
  });

  it('spawns browserPath, else the system Google Chrome; bundled Chromium only via the test flag', async () => {
    const a = newManager({ browserPath: '/opt/chrome/chrome' });
    await a.getOrCreate('ws-path' as never);
    expect(fakeChrome.spawns.at(-1)!.executable).toBe('/opt/chrome/chrome');
    expect(state.launches.at(-1)!.opts.viaCdp).toBe(true);
    await a.dispose();

    const s = newManager();
    await s.getOrCreate('ws-system' as never);
    expect(fakeChrome.spawns.at(-1)!.executable).toBe(FAKE_SYSTEM_CHROME);
    await s.dispose();

    // allowBundledChromium without browserPath: Playwright's own launch, no channel.
    const spawnsBefore = fakeChrome.spawns.length;
    const b = newManager({ allowBundledChromium: true });
    await b.getOrCreate('ws-bundled' as never);
    expect(fakeChrome.spawns).toHaveLength(spawnsBefore);
    expect(state.launches.at(-1)!.opts.viaCdp).toBeUndefined();
    expect(state.launches.at(-1)!.opts.channel).toBeUndefined();
    expect(state.launches.at(-1)!.opts.chromiumSandbox).toBe(true);
    await b.dispose();
  });

  it('falls back to Playwright launch only when no Chrome executable exists', async () => {
    fakeChrome.systemChrome = null;
    const m = newManager();
    await m.getOrCreate('ws-nochrome' as never);
    expect(fakeChrome.spawns).toHaveLength(0);
    const opts = state.launches.at(-1)!.opts;
    expect(opts.viaCdp).toBeUndefined();
    expect(opts.chromiumSandbox).toBe(true);
    expect(opts.timeout).toBeLessThanOrEqual(30_000);
    expect(opts.args).not.toContain('--no-sandbox');
    await m.dispose();
  });

  it('spawned Chrome gets only the closed Launch_Args set plus control flags; no Playwright defaults', async () => {
    const m = newManager();
    await m.getOrCreate('ws-args' as never);
    const s = fakeChrome.spawns.at(-1)!;
    const dir = m.profileDir('ws-args');
    expect(s.args[0]).toBe(`--user-data-dir=${dir}`);
    const port = /^--remote-debugging-port=(\d+)$/.exec(s.args[1]!);
    expect(port, 'explicit DevTools port').not.toBeNull();
    expect(Number(port![1])).toBeGreaterThan(0);
    expect(s.args.at(-1)).toBe('about:blank');
    for (const a of s.args.slice(2, -1)) expect(ALLOWED_LAUNCH_ARGS).toContain(a);
    for (const f of PLAYWRIGHT_DEFAULT_FLAGS)
      expect(s.args.some((a) => a === f || a.startsWith(`${f}=`))).toBe(false);
    expect(s.args.some((a) => /swiftshader|use-angle|--lang|--user-agent|--proxy/.test(a))).toBe(
      false,
    );
    expect(s.wsEndpoint.startsWith('ws://127.0.0.1:')).toBe(true);
    // The session-start record carries the real args and pid of that process.
    const start = lines.map((l) => JSON.parse(l)).find((l) => l.event === 'session-start');
    expect(start.pid).toBe(String(s.pid));
    expect(start.launchArgs).toEqual([s.executable, ...s.args]);
    expect(start.chromiumSandbox).toBe('enabled');
    await m.dispose();
  });

  it('ctx.close() closes Chrome over CDP, kills it if it does not exit, and releases the lock', async () => {
    const locks = new ProfileLockRegistry();
    const m = newManager({ profileLocks: locks });
    const sb = await m.getOrCreate('ws-close' as never);
    const s = fakeChrome.spawns.at(-1)!;
    await sb.getContext()!.close();
    expect(s.browserCloseCalls).toBe(1);
    expect(s.hasExited()).toBe(true);
    expect(s.kills).toEqual([]);
    expect(locks.isLocked('ws-close')).toBe(false);
    expect(m.has('ws-close' as never)).toBe(false);

    fakeChrome.exitOnBrowserClose = false;
    const sb2 = await m.getOrCreate('ws-close' as never);
    const s2 = fakeChrome.spawns.at(-1)!;
    await sb2.getContext()!.close();
    expect(s2.browserCloseCalls).toBe(1);
    expect(s2.kills).toEqual(['SIGTERM']);
    expect(s2.hasExited()).toBe(true);
    expect(locks.isLocked('ws-close')).toBe(false);
    await m.dispose();
  });

  it('Chrome process exit releases the lock and drops the sandbox', async () => {
    const locks = new ProfileLockRegistry();
    const m = newManager({ profileLocks: locks });
    await m.getOrCreate('ws-exit' as never);
    fakeChrome.spawns.at(-1)!.exit(null, 'SIGKILL');
    await vi.waitFor(() => expect(locks.isLocked('ws-exit')).toBe(false));
    expect(m.has('ws-exit' as never)).toBe(false);
    await m.dispose();
  });

  it('a CDP attach failure kills the spawned Chrome, releases the lock and names the workspace', async () => {
    const locks = new ProfileLockRegistry();
    const m = newManager({ profileLocks: locks });
    fakeChrome.connectFailNext = new Error('connect ECONNREFUSED');
    await expect(m.getOrCreate('ws-attach' as never)).rejects.toThrow(/ws-attach.*ECONNREFUSED/);
    const s = fakeChrome.spawns.at(-1)!;
    expect(s.hasExited()).toBe(true);
    expect(locks.isLocked('ws-attach')).toBe(false);
    expect(existsSync(join(m.profileDir('ws-attach'), PROFILE_LOCK_FILE))).toBe(false);
    await m.dispose();
  });

  it('a Chrome that does not start releases the lock and names the workspace', async () => {
    const locks = new ProfileLockRegistry();
    const m = newManager({ profileLocks: locks });
    fakeChrome.spawnFailNext = new Error('Chrome did not start within 30000 ms');
    await expect(m.getOrCreate('ws-timeout' as never)).rejects.toThrow(
      /ws-timeout.*did not start within 30000 ms/,
    );
    expect(locks.isLocked('ws-timeout')).toBe(false);
    await m.dispose();
  });

  it('a second launch for a locked workspace is rejected without launching Chrome', async () => {
    const locks = new ProfileLockRegistry();
    const m1 = newManager({ profileLocks: locks });
    const m2 = newManager({ profileLocks: locks });
    await m1.getOrCreate('ws-b' as never);
    await expect(m2.getOrCreate('ws-b' as never)).rejects.toThrow(
      /ws-b.*in use|profile in use.*ws-b/,
    );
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
    expect(
      warnSpy.mock.calls.some((c) => /interception route registered.*ws-d/.test(String(c[0]))),
    ).toBe(true);
    expect(
      lines.some(
        (l) => l.includes('interception-route-registered') && l.includes('"level":"warn"'),
      ),
    ).toBe(true);
    await m.dispose();
  });
});
