/**
 * Bug condition exploration for xvfb-headed-window-fix.
 *
 * These tests encode the EXPECTED behavior. They are meant to FAIL on the
 * unfixed SandboxManager and pass once the fix is in.
 *
 * playwright, node:child_process and the X-socket checks in node:fs are faked,
 * so no X server or Chrome is needed.
 */
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type XvfbMode = 'live' | 'dead' | 'enoent';

const state = vi.hoisted(() => ({
  launches: [] as Array<Record<string, any>>,
  spawns: [] as Array<{ cmd: string; args: string[] }>,
  sockets: new Set<string>(),
  existing: new Set<string>(),
  xvfbMode: 'live' as 'live' | 'dead' | 'enoent',
  initScripts: [] as unknown[],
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
    state.spawns.push({ cmd, args });
    const display = String(args[0] ?? '');
    setImmediate(() => {
      if (state.xvfbMode === 'live') {
        state.sockets.add(`/tmp/.X11-unix/X${display.slice(1)}`);
      } else if (state.xvfbMode === 'dead') {
        p.emit('exit', 1, null);
      } else if (p.listenerCount('error') > 0) {
        p.emit('error', Object.assign(new Error('spawn Xvfb ENOENT'), { code: 'ENOENT' }));
      }
    });
    return p;
  };
  return { spawn, default: { spawn } };
});

vi.mock('playwright', () => {
  const makeContext = () => ({
    pages: () => [{ on: () => undefined, url: () => 'about:blank', goto: async () => null }],
    newPage: async () => ({ on: () => undefined, url: () => 'about:blank' }),
    addInitScript: async (script: unknown) => {
      state.initScripts.push(script);
    },
    addCookies: async () => undefined,
    cookies: async () => [],
    close: async () => undefined,
  });
  const chromium = {
    launchPersistentContext: vi.fn(async (_dir: string, opts: Record<string, any>) => {
      state.launches.push(opts);
      return makeContext();
    }),
    // Spawn path: the fake Chrome's default context comes from the same factory.
    connectOverCDP: async (ws: string) =>
      (await import('./__tests__/fakeChrome.js')).connectFake(ws, (dir, view) => (chromium.launchPersistentContext as (...a: unknown[]) => unknown)(dir, view)),
  };
  return { chromium, default: { chromium } };
});

vi.mock('./chromeProcess.js', async (orig) =>
  (await import('./__tests__/fakeChrome.js')).fakeChromeProcessModule(await orig<Record<string, unknown>>()),
);

import { SandboxManager } from './manager.js';

const PROFILE_ROOT = mkdtempSync(join(tmpdir(), 'pmh-bug-'));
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
let warnSpy: ReturnType<typeof vi.spyOn>;
let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  savedEnv = {};
  for (const k of MANAGED_ENV) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  state.launches.length = 0;
  state.spawns.length = 0;
  state.sockets.clear();
  state.existing.clear();
  state.xvfbMode = 'live';
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  for (const k of MANAGED_ENV) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  vi.restoreAllMocks();
});

/** Launch via a fresh manager. Returns the launch options, or the thrown error. */
async function runLaunch(
  xvfb: XvfbMode | 'absent',
  opts: { headed?: boolean; display?: number } = {},
): Promise<{ launch?: Record<string, any>; error?: unknown; manager: SandboxManager }> {
  state.launches.length = 0;
  state.sockets.clear();
  state.existing.clear();
  if (xvfb === 'absent') {
    state.xvfbMode = 'enoent';
  } else {
    state.xvfbMode = xvfb;
    state.existing.add(XVFB_BIN);
  }
  if (opts.display !== undefined) {
    vi.spyOn(Math, 'random').mockReturnValue((opts.display - 99) / 400);
  }
  const manager = new SandboxManager({ headed: opts.headed ?? true, dataDir: PROFILE_ROOT });
  try {
    await manager.getOrCreate('probe' as never);
    return { launch: state.launches.at(-1), manager };
  } catch (error) {
    return { error, manager };
  } finally {
    await manager.dispose().catch(() => undefined);
  }
}

const SESSION_VARS = ['WAYLAND_DISPLAY', 'XAUTHORITY', 'NIXOS_OZONE_WL', 'XDG_SESSION_TYPE'] as const;

describe('bug condition exploration (EXPECTED TO FAIL on unfixed code)', () => {
  it('case 1: env leak - session variables never reach chromium.launch env', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 99, max: 498 }),
        fc.stringMatching(/^[a-z0-9]{3,12}$/),
        async (displayNum, token) => {
          process.env.DISPLAY = ':0';
          process.env.WAYLAND_DISPLAY = `wayland-${token}`;
          process.env.XAUTHORITY = `/run/user/1000/xauth_${token}`;
          process.env.NIXOS_OZONE_WL = '1';
          process.env.XDG_SESSION_TYPE = 'wayland';
          const { launch, error } = await launch_('live', displayNum);
          expect(error).toBeUndefined();
          const env = launch!.env as Record<string, string | undefined> | undefined;
          expect(env, 'env must be passed explicitly').toBeDefined();
          expect(env!.WAYLAND_DISPLAY).toBeUndefined();
          expect(env!.XAUTHORITY).toBeUndefined();
          expect(env!.NIXOS_OZONE_WL).toBeUndefined();
          expect(env!.XDG_SESSION_TYPE).not.toBe('wayland');
          expect(env!.DISPLAY).not.toBe(':0');
        },
      ),
      { numRuns: 3 },
    );
  });

  it('case 2: dead Xvfb - a display whose Xvfb exited is never reported as usable', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 99, max: 498 }), async (displayNum) => {
        const { launch } = await launch_('dead', displayNum);
        // Result must be a retry, then headless, or an error (launch undefined).
        if (launch) {
          const env = launch.env as Record<string, string | undefined> | undefined;
          expect(env?.DISPLAY).not.toBe(`:${displayNum}`);
          expect(launch.headless).toBe(true);
        }
      }),
      { numRuns: 3 },
    );
  });

  it('case 3: no Xvfb with DISPLAY=:0 - :0 is never used, result is headless', async () => {
    process.env.DISPLAY = ':0';
    const { launch } = await runLaunch('absent');
    if (launch) {
      const env = launch.env as Record<string, string | undefined> | undefined;
      expect(env?.DISPLAY).not.toBe(':0');
      expect(launch.headless).toBe(true);
    }
  });

  it('case 4: AGENT_USE_REAL_DISPLAY=true with DISPLAY=:0 - :0 not used and a warning is logged', async () => {
    process.env.DISPLAY = ':0';
    process.env.AGENT_USE_REAL_DISPLAY = 'true';
    const { launch } = await runLaunch('live');
    const env = launch?.env as Record<string, string | undefined> | undefined;
    expect(env?.DISPLAY).not.toBe(':0');
    const warned = warnSpy.mock.calls.some((c) => /AGENT_USE_REAL_DISPLAY/.test(String(c[0])));
    expect(warned, 'a warning mentioning AGENT_USE_REAL_DISPLAY').toBe(true);
  });

  it('case 5: headed with no display and no Xvfb - chromium.launch gets headless: true', async () => {
    process.env.AGENT_HEADED = 'true';
    const { launch } = await runLaunch('absent', { headed: true });
    expect(launch, 'launch should still happen headless').toBeDefined();
    expect(launch!.headless).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Case 6: headless fallback launches an honest browser. Mocked playwright, so
// no real Chrome is started. The old version required "no HeadlessChrome and no
// SwiftShader", which needs fingerprint masking; that expectation is removed.
// ---------------------------------------------------------------------------
describe('case 6: headless fallback has no evasion measures', () => {
  it('no userAgent override, no automation-hiding flags, no init scripts', async () => {
    state.initScripts.length = 0;
    const { launch } = await runLaunch('absent', { headed: true });
    expect(launch, 'launch should still happen headless').toBeDefined();
    expect(launch!.headless).toBe(true);
    expect('userAgent' in launch!).toBe(false);
    expect(launch!.ignoreDefaultArgs).toBeUndefined();
    expect((launch!.args as string[]) ?? []).not.toContain('--disable-blink-features=AutomationControlled');
    expect(state.initScripts).toHaveLength(0);
  });
});

// Keep unused imports referenced for strict configs.
void PassThrough;
void EventEmitter;
void SESSION_VARS;

function launch_(xvfb: XvfbMode | 'absent', displayNum: number) {
  return runLaunch(xvfb, { display: displayNum });
}
