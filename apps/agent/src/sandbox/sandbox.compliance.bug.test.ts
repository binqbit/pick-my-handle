/**
 * Bug condition exploration (agent-compliance-alignment, Property 1): Launch + Act.
 *
 * Encodes the EXPECTED behavior: a standard browser launch with no fingerprint
 * overrides, and standard locator actions with no human imitation. EXPECTED TO
 * FAIL on the unfixed code (stealth UA / platform / WebGL patches, per-key
 * typing and pointer imitation).
 *
 * The browser driver, node:child_process and the X-socket checks in node:fs are
 * faked: no Xvfb or Chrome is started.
 *
 * NOTE: the driver mock target is switched to the standard Playwright package in task 3.5.
 *
 * **Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5**
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  launches: [] as Array<Record<string, unknown>>,
  initScripts: [] as string[],
  sockets: new Set<string>(),
  existing: new Set<string>(),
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
  const spawn = (_cmd: string, args: string[]) => {
    const p = new EventEmitter() as InstanceType<typeof EventEmitter> & {
      pid: number;
      stderr: unknown;
      kill: () => boolean;
    };
    p.pid = 4242;
    p.stderr = new PassThrough();
    p.kill = () => true;
    const display = String(args[0] ?? '');
    setImmediate(() => state.sockets.add(`/tmp/.X11-unix/X${display.slice(1)}`));
    return p;
  };
  const execFileSync = () => 'Google Chrome 130.0.6723.58\n';
  return { spawn, execFileSync, default: { spawn, execFileSync } };
});

vi.mock('playwright', () => {
  const makeContext = () => ({
    pages: () => [{ on: () => undefined, url: () => 'about:blank', goto: async () => null }],
    newPage: async () => ({ on: () => undefined, url: () => 'about:blank' }),
    addInitScript: async (s: unknown) => {
      state.initScripts.push(typeof s === 'string' ? s : String(s));
    },
    addCookies: async () => undefined,
    cookies: async () => [],
    close: async () => undefined,
  });
  const chromium = {
    launchPersistentContext: async (_dir: string, opts: Record<string, unknown>) => {
      state.launches.push(opts);
      return makeContext();
    },
    executablePath: () => '',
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
import { BrowserSandbox, type FormActionCmd } from './browserSandbox.js';

const PROFILE_ROOT = mkdtempSync(join(tmpdir(), 'pmh-compliance-'));
const XVFB_BIN = '/run/current-system/sw/bin/Xvfb';
const EVASION_SCRIPT = /Navigator\.prototype|platform|getParameter|UNMASKED_/;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Launch
// ---------------------------------------------------------------------------

const launchArb = fc.record({
  mode: fc.constantFrom<'xvfb' | 'headless'>('xvfb', 'headless'),
  browserPath: fc.option(
    fc.constantFrom(
      '/usr/bin/google-chrome',
      '/opt/chrome/chrome',
      '/nix/store/x-chromium/bin/chromium',
    ),
    {
      nil: undefined,
    },
  ),
  storageState: fc.boolean(),
});

describe('Property 1 (Launch): the sandbox browser is launched without evasion measures', () => {
  it('no userAgent, no ignoreDefaultArgs, no AutomationControlled switch, no evasion init script', async () => {
    await fc.assert(
      fc.asyncProperty(launchArb, async ({ mode, browserPath, storageState }) => {
        state.launches.length = 0;
        state.initScripts.length = 0;
        state.sockets.clear();
        state.existing.clear();
        if (mode === 'xvfb') state.existing.add(XVFB_BIN);

        const manager = new SandboxManager({
          headed: true,
          dataDir: PROFILE_ROOT,
          ...(browserPath ? { browserPath } : {}),
          disableXvfb: mode === 'headless',
        });
        const restore = storageState
          ? ({
              sessionId: 'probe',
              service: 'probe',
              storageState: {
                cookies: [],
                origins: [
                  { origin: 'https://example.test', localStorage: [{ name: 'k', value: 'v' }] },
                ],
              },
              lastUrl: '',
            } as never)
          : undefined;
        try {
          await manager.getOrCreate('probe' as never, restore);
        } finally {
          await manager.dispose().catch(() => undefined);
        }

        expect(manager.displayMode ?? mode).toBe(mode);
        const opts = state.launches.at(-1)!;
        expect(opts, 'launchPersistentContext was called').toBeDefined();
        expect(Object.keys(opts)).not.toContain('userAgent');
        expect(opts.ignoreDefaultArgs).toBeUndefined();
        expect((opts.args as string[] | undefined) ?? []).not.toContain(
          '--disable-blink-features=AutomationControlled',
        );
        for (const s of state.initScripts) expect(s).not.toMatch(EVASION_SCRIPT);
      }),
      { numRuns: 30 },
    );
  });
});

// ---------------------------------------------------------------------------
// Act
// ---------------------------------------------------------------------------

interface ActSpies {
  fill: unknown[][];
  click: unknown[][];
  pressSequentially: unknown[][];
  type: unknown[][];
  mouseMove: unknown[][];
  mouseDown: number;
  mouseUp: number;
  delays: number[];
}

function fakePage(spies: ActSpies) {
  const loc = {
    first: () => loc,
    count: async () => 1,
    scrollIntoViewIfNeeded: async () => undefined,
    boundingBox: async () => ({ x: 100, y: 200, width: 120, height: 32 }),
    fill: async (...a: unknown[]) => {
      spies.fill.push(a);
    },
    click: async (...a: unknown[]) => {
      spies.click.push(a);
    },
    pressSequentially: async (...a: unknown[]) => {
      spies.pressSequentially.push(a);
    },
    type: async (...a: unknown[]) => {
      spies.type.push(a);
    },
    evaluate: async () => 'input',
    focus: async () => undefined,
  };
  const page = {
    on: () => undefined,
    url: () => 'https://example.test/signup',
    goto: async () => null,
    locator: () => loc,
    mouse: {
      move: async (...a: unknown[]) => {
        spies.mouseMove.push(a);
      },
      down: async () => {
        spies.mouseDown++;
      },
      up: async () => {
        spies.mouseUp++;
      },
      wheel: async () => undefined,
    },
    keyboard: { type: async () => undefined, press: async () => undefined },
    waitForLoadState: async () => undefined,
    waitForTimeout: async () => undefined,
  };
  return page;
}

async function openFakeSandbox(spies: ActSpies): Promise<BrowserSandbox> {
  const page = fakePage(spies);
  const context = {
    pages: () => [page],
    newPage: async () => page,
    addInitScript: async () => undefined,
    addCookies: async () => undefined,
    cookies: async () => [],
    close: async () => undefined,
  };
  const sb = new BrowserSandbox(async () => context as never, 'act-test' as never);
  await sb.open();
  return sb;
}

const actArb = fc.record({
  kind: fc.constantFrom<'fill' | 'click'>('fill', 'click'),
  value: fc.string({ maxLength: 16 }),
});

describe('Property 1 (Act): click and fill are single standard locator calls', () => {
  it('fill -> exactly one locator.fill(value); click -> exactly one locator.click(); no mouse moves, no keystroke typing, no random pauses', async () => {
    await fc.assert(
      fc.asyncProperty(actArb, async ({ kind, value }) => {
        const spies: ActSpies = {
          fill: [],
          click: [],
          pressSequentially: [],
          type: [],
          mouseMove: [],
          mouseDown: 0,
          mouseUp: 0,
          delays: [],
        };
        const sb = await openFakeSandbox(spies);
        // Count (and short-circuit) every timer the action schedules: a
        // standard action schedules none.
        const realSetTimeout = globalThis.setTimeout;
        globalThis.setTimeout = ((fn: () => void, ms?: number) => {
          spies.delays.push(ms ?? 0);
          return realSetTimeout(fn, 0);
        }) as typeof setTimeout;
        let res: { ok: boolean };
        try {
          const action: FormActionCmd =
            kind === 'fill' ? { kind, ref: 'pmh1', value } : { kind, ref: 'pmh1' };
          res = await sb.applyFormAction(action);
        } finally {
          globalThis.setTimeout = realSetTimeout;
        }

        expect(res.ok).toBe(true);
        if (kind === 'fill') {
          expect(spies.fill).toHaveLength(1);
          expect(spies.fill[0]![0]).toBe(value);
          expect(spies.pressSequentially).toHaveLength(0);
          expect(spies.type).toHaveLength(0);
          expect(spies.click).toHaveLength(0);
        } else {
          expect(spies.click).toHaveLength(1);
          expect(spies.fill).toHaveLength(0);
        }
        expect(spies.mouseMove).toHaveLength(0);
        expect(spies.mouseDown + spies.mouseUp).toBe(0);
        expect(spies.delays).toEqual([]);
      }),
      { numRuns: 50 },
    );
  });
});
