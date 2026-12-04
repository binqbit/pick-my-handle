/**
 * Preservation tests for xvfb-headed-window-fix.
 *
 * These encode behavior that must NOT change with the fix (bug condition false).
 * They are observed on the UNFIXED SandboxManager and must pass both before and
 * after the fix. playwright, node:child_process and node:fs existence checks are
 * faked, so no X server or Chrome is needed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

interface FakeContext {
  opts: Record<string, any>;
  initScripts: Array<(...a: any[]) => unknown>;
  closed: boolean;
  cdp: { calls: Array<[string, unknown]>; detached: boolean };
}

const state = vi.hoisted(() => ({
  launches: [] as Array<Record<string, any>>,
  contexts: [] as any[],
  spawns: [] as Array<{ cmd: string; args: string[]; proc: any }>,
  sockets: new Set<string>(),
  existing: new Set<string>(),
  xvfbMode: 'live' as 'live' | 'enoent',
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const existsSync = (p: unknown) =>
    typeof p === 'string' && (state.existing.has(p) || state.sockets.has(p));
  return { ...actual, existsSync, default: { ...actual, existsSync } };
});

vi.mock('node:child_process', async () => {
  const { EventEmitter } = await import('node:events');
  const { PassThrough } = await import('node:stream');
  const spawn = (cmd: string, args: string[]) => {
    const p: any = new EventEmitter();
    p.pid = 4242;
    p.stderr = new PassThrough();
    p.kill = vi.fn(() => true);
    state.spawns.push({ cmd, args, proc: p });
    const display = String(args[0] ?? '');
    setImmediate(() => {
      if (state.xvfbMode === 'live') {
        state.sockets.add(`/tmp/.X11-unix/X${display.slice(1)}`);
      } else if (p.listenerCount('error') > 0) {
        p.emit('error', Object.assign(new Error('spawn Xvfb ENOENT'), { code: 'ENOENT' }));
      }
    });
    return p;
  };
  return { spawn, default: { spawn } };
});

vi.mock('playwright', () => {
  const chromium = {
    launchPersistentContext: vi.fn(async (dir: string, opts: Record<string, any>) => {
      state.launches.push({ ...opts, userDataDir: dir });
      const cdp = {
        calls: [] as Array<[string, unknown]>,
        detached: false,
        handlers: {} as Record<string, unknown>,
      };
      const page: any = { on: () => undefined, url: () => 'about:blank' };
      const ctx: any = {
        opts,
        userDataDir: dir,
        initScripts: [] as any[],
        closed: false,
        cdp,
        addInitScript: async (fn: any) => {
          ctx.initScripts.push(fn);
        },
        addCookies: async () => undefined,
        cookies: async () => [],
        pages: () => [page],
        newPage: async () => page,
        newCDPSession: async () => ({
          on: () => undefined,
          send: async (method: string, params?: unknown) => {
            cdp.calls.push([method, params]);
          },
          detach: async () => {
            cdp.detached = true;
          },
        }),
        close: async () => {
          ctx.closed = true;
        },
      };
      state.contexts.push(ctx);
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

import { SandboxManager } from './manager.js';
import { Screencast } from './screencast.js';
import { FAKE_SYSTEM_CHROME, fakeChrome, resetFakeChrome } from './__tests__/fakeChrome.js';

const PROFILE_ROOT = mkdtempSync(join(tmpdir(), 'pmh-pres-'));
const XVFB_BIN = '/run/current-system/sw/bin/Xvfb';

const MANAGED_ENV = [
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'XAUTHORITY',
  'NIXOS_OZONE_WL',
  'XDG_SESSION_TYPE',
  'AGENT_USE_REAL_DISPLAY',
  'AGENT_HEADED',
];

let savedEnv: Record<string, string | undefined>;
let warnSpy: { mockRestore: () => void };
let logSpy: { mockRestore: () => void };
const managers: SandboxManager[] = [];

beforeEach(() => {
  savedEnv = {};
  for (const k of MANAGED_ENV) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  state.launches.length = 0;
  state.contexts.length = 0;
  state.spawns.length = 0;
  state.sockets.clear();
  state.existing.clear();
  state.xvfbMode = 'live';
  state.existing.add(XVFB_BIN);
  resetFakeChrome();
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(async () => {
  for (const m of managers.splice(0)) await m.dispose().catch(() => undefined);
  for (const k of MANAGED_ENV) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  warnSpy.mockRestore();
  logSpy.mockRestore();
});

function newManager(opts: { headed?: boolean; browserPath?: string | null } = {}): SandboxManager {
  const m = new SandboxManager({
    headed: opts.headed ?? true,
    dataDir: PROFILE_ROOT,
    ...(opts.browserPath !== undefined ? { browserPath: opts.browserPath } : {}),
  });
  managers.push(m);
  return m;
}

const sid = (s: string) => s as never;

describe('preservation: launch options and isolation', () => {
  it('AGENT_BROWSER_PATH (browserPath) becomes executablePath', async () => {
    const m = newManager({ browserPath: '/opt/chrome/chrome' });
    await m.getOrCreate(sid('probe'));
    expect(state.launches.at(-1)!.executablePath).toBe('/opt/chrome/chrome');
  });

  it('no browserPath means the system Google Chrome is spawned', async () => {
    const m = newManager();
    await m.getOrCreate(sid('probe'));
    expect(state.launches.at(-1)!.executablePath).toBe(FAKE_SYSTEM_CHROME);
    expect(fakeChrome.spawns.at(-1)!.executable).toBe(FAKE_SYSTEM_CHROME);
  });

  it('two different service ids get two distinct BrowserContexts; same id reuses one', async () => {
    const m = newManager();
    const a = await m.getOrCreate(sid('github'));
    const b = await m.getOrCreate(sid('x'));
    const a2 = await m.getOrCreate(sid('github'));
    expect(a).not.toBe(b);
    expect(a2).toBe(a);
    expect(a.getContext()).not.toBe(b.getContext());
    expect(state.contexts).toHaveLength(2);
    expect(state.contexts[0].userDataDir).not.toBe(state.contexts[1].userDataDir);
  });

  it('dispose() closes all sandboxes and the browser and kills the started Xvfb', async () => {
    const m = newManager();
    await m.getOrCreate(sid('github'));
    await m.getOrCreate(sid('x'));
    expect(state.spawns).toHaveLength(1);
    await m.dispose();
    // Each sandbox's Chrome was closed over CDP and its process has exited.
    expect(fakeChrome.spawns).toHaveLength(2);
    expect(fakeChrome.spawns.every((s) => s.browserCloseCalls === 1 && s.hasExited())).toBe(true);
    expect(state.spawns[0]!.proc.kill).toHaveBeenCalledTimes(1);
    expect(state.spawns[0]!.proc.kill).toHaveBeenCalledWith('SIGTERM');
    expect(m.has(sid('github'))).toBe(false);
  });

  it('on a working Xvfb the context has no userAgent override and no init scripts without a storageState', async () => {
    const m = newManager();
    const sb = await m.getOrCreate(sid('github'));
    const ctx = state.contexts[0] as FakeContext;
    expect(sb.getContext()).toBeTruthy();
    expect('userAgent' in ctx.opts).toBe(false);
    expect('locale' in ctx.opts).toBe(false);
    expect('extraHTTPHeaders' in ctx.opts).toBe(false);
    expect(ctx.opts.viewport).toBeNull();
    expect(ctx.opts.args).toContain('--window-size=1280,800');
    expect(ctx.opts.ignoreDefaultArgs).toBeUndefined();
    expect(ctx.initScripts).toHaveLength(0);
  });

  it('the only init script is the localStorage restore, and only when the storageState has localStorage', async () => {
    const m = newManager();
    const origin = 'https://example.test';
    await m.getOrCreate(sid('github'), {
      sessionId: 's1',
      service: 'github',
      storageState: {
        cookies: [],
        origins: [{ origin, localStorage: [{ name: 'k', value: 'v' }] }],
      },
      lastUrl: '',
    } as never);
    const ctx = state.contexts[0] as FakeContext;
    expect(ctx.initScripts).toHaveLength(1);
    const src = String(ctx.initScripts[0]);
    expect(src).toContain('localStorage.setItem');
    expect(src).toContain(JSON.stringify(origin));
    expect(src).not.toMatch(
      /Navigator\.prototype|navigator\.|userAgent|platform|getParameter|UNMASKED_|defineProperty/,
    );

    // A storageState without localStorage entries adds no init script.
    await m.getOrCreate(sid('x'), {
      sessionId: 's2',
      service: 'x',
      storageState: { cookies: [], origins: [{ origin, localStorage: [] }] },
      lastUrl: '',
    } as never);
    expect((state.contexts[1] as FakeContext).initScripts).toHaveLength(0);
  });
});

describe('preservation: display selection', () => {
  it.each([
    ['unset', undefined],
    ['false', 'false'],
  ])('AGENT_USE_REAL_DISPLAY %s: private Xvfb display is used when ready', async (_n, val) => {
    if (val !== undefined) process.env.AGENT_USE_REAL_DISPLAY = val;
    const m = newManager({ headed: true });
    await m.getOrCreate(sid('probe'));
    const launch = state.launches.at(-1)!;
    const display = state.spawns[0]!.args[0];
    expect(display).toMatch(/^:\d+$/);
    expect(launch.headless).toBe(false);
    expect(launch.env.DISPLAY).toBe(display);
  });

  it('AGENT_HEADED=false never yields a user-visible display (Xvfb ready)', async () => {
    process.env.AGENT_HEADED = 'false';
    const m = newManager({ headed: false });
    await m.getOrCreate(sid('probe'));
    const launch = state.launches.at(-1)!;
    expect(launch.env.DISPLAY).toBe(state.spawns[0]!.args[0]);
    expect(launch.env.DISPLAY).not.toBe(':0');
  });

  it('AGENT_HEADED=false ignores an inherited DISPLAY when Xvfb is ready', async () => {
    process.env.AGENT_HEADED = 'false';
    process.env.DISPLAY = ':0';
    const m = newManager({ headed: false });
    await m.getOrCreate(sid('probe'));
    const launch = state.launches.at(-1)!;
    expect(launch.env.DISPLAY).toBe(state.spawns[0]!.args[0]);
    expect(launch.env.DISPLAY).not.toBe(':0');
  });
});

describe('preservation: screencast and input CDP call sequence', () => {
  it('start, input events and stop produce the recorded CDP calls', async () => {
    const m = newManager();
    const sb = await m.getOrCreate(sid('github'));
    const ctx = state.contexts[0] as FakeContext;
    const sc = new Screencast(sb, () => undefined);
    await sc.start();
    await sc.input({ kind: 'mousemove', x: 1, y: 2 } as never);
    await sc.input({ kind: 'click', x: 3, y: 4 } as never);
    await sc.input({ kind: 'scroll', x: 5, y: 6, deltaY: 100 } as never);
    await sc.input({ kind: 'key', key: 'Enter' } as never);
    await sc.input({ kind: 'text', text: 'hi' } as never);
    await sc.stop();

    expect(ctx.cdp.calls).toEqual([
      [
        'Page.startScreencast',
        { format: 'jpeg', quality: 60, maxWidth: 1280, maxHeight: 800, everyNthFrame: 1 },
      ],
      ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 2, buttons: 0 }],
      [
        'Input.dispatchMouseEvent',
        { type: 'mousePressed', x: 3, y: 4, button: 'left', buttons: 1, clickCount: 1 },
      ],
      [
        'Input.dispatchMouseEvent',
        { type: 'mouseReleased', x: 3, y: 4, button: 'left', buttons: 0, clickCount: 1 },
      ],
      ['Input.dispatchMouseEvent', { type: 'mouseWheel', x: 5, y: 6, deltaX: 0, deltaY: 100 }],
      [
        'Input.dispatchKeyEvent',
        {
          type: 'rawKeyDown',
          modifiers: 0,
          key: 'Enter',
          code: 'Enter',
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
          text: '\r',
        },
      ],
      [
        'Input.dispatchKeyEvent',
        {
          type: 'keyUp',
          modifiers: 0,
          key: 'Enter',
          code: 'Enter',
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
        },
      ],
      ['Input.insertText', { text: 'hi' }],
      ['Page.stopScreencast', undefined],
    ]);
    expect(ctx.cdp.detached).toBe(true);
  });
});

describe('preservation properties (fast-check)', () => {
  const SERVICES = ['github', 'x', 'instagram', 'google', 'reddit', 'discord'];

  it('executablePath equals any generated browser path; services get distinct contexts; dispose cleans up', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^\/[a-z0-9_-]{1,12}(\/[a-z0-9_.-]{1,12}){0,3}$/),
        fc.uniqueArray(fc.constantFrom(...SERVICES), { minLength: 1, maxLength: 4 }),
        async (browserPath, services) => {
          state.launches.length = 0;
          state.contexts.length = 0;
          state.spawns.length = 0;
          resetFakeChrome();
          const m = newManager({ browserPath });
          const boxes = [];
          for (const s of services) boxes.push(await m.getOrCreate(sid(s)));

          expect(state.launches.at(-1)!.executablePath).toBe(browserPath);
          expect(new Set(boxes.map((b) => b.getContext())).size).toBe(services.length);
          expect(state.contexts).toHaveLength(services.length);

          await m.dispose();
          expect(fakeChrome.spawns).toHaveLength(services.length);
          expect(fakeChrome.spawns.every((s) => s.browserCloseCalls === 1 && s.hasExited())).toBe(
            true,
          );
          expect(state.spawns).toHaveLength(1);
          expect(state.spawns[0]!.proc.kill).toHaveBeenCalledWith('SIGTERM');
        },
      ),
      { numRuns: 5 },
    );
  });

  it('non-session variables (PATH, HOME, arbitrary keys) reach the browser env unchanged', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^\/[a-z0-9:/_-]{1,40}$/),
        fc.stringMatching(/^\/[a-z0-9/_-]{1,20}$/),
        fc.dictionary(
          fc.stringMatching(/^PMH_PRES_[A-Z0-9]{1,8}$/),
          fc.stringMatching(/^[A-Za-z0-9_.:/-]{0,20}$/),
          {
            maxKeys: 5,
          },
        ),
        async (path, home, extra) => {
          const base: Record<string, string> = { PATH: path, HOME: home, ...extra };
          const prev: Record<string, string | undefined> = {};
          for (const [k, v] of Object.entries(base)) {
            prev[k] = process.env[k];
            process.env[k] = v;
          }
          try {
            state.launches.length = 0;
            state.spawns.length = 0;
            const m = newManager();
            await m.getOrCreate(sid('probe'));
            const env = state.launches.at(-1)!.env as Record<string, string | undefined>;
            for (const [k, v] of Object.entries(base)) expect(env[k]).toBe(v);
            await m.dispose();
          } finally {
            for (const [k, v] of Object.entries(prev)) {
              if (v === undefined) delete process.env[k];
              else process.env[k] = v;
            }
          }
        },
      ),
      { numRuns: 5 },
    );
  });
});
