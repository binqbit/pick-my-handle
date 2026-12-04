/**
 * Egress_IP check, Egress_Policy (proxy) and locale/timezone wiring in
 * SandboxManager (task 6.4). playwright is faked; fetch is injected.
 */
import { mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  launches: [] as Array<{ dir: string; opts: Record<string, any> }>,
  failNext: null as Error | null,
  evaluate: null as null | (() => Promise<unknown>),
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
      const page: any = {
        on: () => undefined,
        url: () => 'about:blank',
        route: async () => undefined,
      };
      if (state.evaluate) page.evaluate = state.evaluate;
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

import {
  EGRESS_UNKNOWN_MESSAGE,
  SandboxManager,
  type SandboxManagerOptions,
  type SandboxSessionEvent,
} from './manager.js';
import { ProfileLockRegistry } from './profileLock.js';
import { setDiagSink } from './diagLog.js';
import { REGION_UNRESOLVED } from './environment.js';
import { fakeChrome, resetFakeChrome } from './__tests__/fakeChrome.js';

const ROOT = mkdtempSync(join(tmpdir(), 'pmh-egress-'));
let lines: Array<Record<string, any>> = [];
let restoreSink: () => void;

beforeEach(() => {
  state.launches.length = 0;
  state.failNext = null;
  state.evaluate = null;
  resetFakeChrome();
  lines = [];
  restoreSink = setDiagSink((l) => lines.push(JSON.parse(l)));
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  restoreSink();
  vi.restoreAllMocks();
});

/** Fake echo endpoint: returns the queued IPs in order (null = failure). */
function fakeFetch(ips: Array<string | null>) {
  const calls: string[] = [];
  const impl = (async (url: string) => {
    calls.push(String(url));
    const ip = ips.length > 1 ? ips.shift()! : ips[0]!;
    if (ip === null) throw new Error('network down');
    return new Response(JSON.stringify({ ip }), { status: 200 });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const newManager = (extra: Partial<SandboxManagerOptions> = {}) =>
  new SandboxManager({
    headed: true,
    dataDir: ROOT,
    disableXvfb: true,
    profileLocks: new ProfileLockRegistry(),
    ...extra,
  });

const collect = (m: SandboxManager) => {
  const events: SandboxSessionEvent[] = [];
  m.onSessionEvent((e) => events.push(e));
  return events;
};

const egressOptions = { timeoutMs: 200, retries: 2 };

describe('Egress_IP check', () => {
  it('is disabled by default under tests: no fetch, no egress entry', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const m = newManager();
    await m.getOrCreate('ws-default');
    await m.settleBackgroundChecks();
    expect(spy).not.toHaveBeenCalled();
    expect(lines.some((l) => String(l.event).startsWith('egress'))).toBe(false);
    await m.dispose();
  });

  it('logs the Egress_IP with the workspace id on launch and again on Reconnect', async () => {
    const f = fakeFetch(['203.0.113.7']);
    const m = newManager({ egressFetch: f.impl, egressOptions });
    const events = collect(m);
    await m.reconnectOrRestore('ws-ip');
    await m.settleBackgroundChecks();
    expect(lines.filter((l) => l.event === 'egress')).toMatchObject([
      { workspaceId: 'ws-ip', egressIp: '203.0.113.7', trigger: 'launch' },
    ]);
    expect(m.egressIp('ws-ip')).toBe('203.0.113.7');

    await m.reconnectOrRestore('ws-ip');
    await m.settleBackgroundChecks();
    expect(lines.filter((l) => l.event === 'egress').map((l) => l.trigger)).toEqual([
      'launch',
      'reconnect',
    ]);
    expect(f.calls).toHaveLength(2);
    expect(events.map((e) => e.kind)).toEqual(['reconnected']);
    await m.dispose();
  });

  it('does not block the launch while the echo endpoint is slow', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = (async () => {
      await gate;
      return new Response('198.51.100.1');
    }) as unknown as typeof fetch;
    const m = newManager({ egressFetch: slow, egressOptions: { timeoutMs: 5000, retries: 0 } });
    const sb = await m.getOrCreate('ws-slow');
    expect(sb).toBeDefined();
    expect(lines.some((l) => l.event === 'egress')).toBe(false);
    release();
    await m.settleBackgroundChecks();
    expect(lines.find((l) => l.event === 'egress')).toMatchObject({ egressIp: '198.51.100.1' });
    await m.dispose();
  });

  it('after 3 failed attempts logs a failure, notifies the UI and keeps the session running', async () => {
    const f = fakeFetch([null]);
    const m = newManager({ egressFetch: f.impl, egressOptions });
    const events = collect(m);
    const sb = await m.getOrCreate('ws-unknown');
    await m.settleBackgroundChecks();
    expect(f.calls).toHaveLength(3);
    expect(lines.find((l) => l.event === 'egress-unknown')).toMatchObject({
      workspaceId: 'ws-unknown',
      level: 'warn',
    });
    expect(events).toEqual([
      { kind: 'egress-unknown', workspaceId: 'ws-unknown', message: EGRESS_UNKNOWN_MESSAGE },
    ]);
    expect(m.get('ws-unknown')).toBe(sb);
    await m.dispose();
  });

  it('a changed Egress_IP is logged with old and new value and reported to the UI', async () => {
    const f = fakeFetch(['203.0.113.1', '203.0.113.2']);
    const m = newManager({ egressFetch: f.impl, egressOptions });
    const events = collect(m);
    await m.reconnectOrRestore('ws-change');
    await m.settleBackgroundChecks();
    const t0 = Date.now();
    await m.reconnectOrRestore('ws-change');
    await m.settleBackgroundChecks();
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(lines.find((l) => l.event === 'egress-changed')).toMatchObject({
      workspaceId: 'ws-change',
      previousEgressIp: '203.0.113.1',
      egressIp: '203.0.113.2',
    });
    expect(events).toContainEqual({
      kind: 'egress-changed',
      workspaceId: 'ws-change',
      previousIp: '203.0.113.1',
      ip: '203.0.113.2',
    });
    await m.dispose();
  });

  it('the session-start record carries the Egress_IP (Req 14.1)', async () => {
    const m = newManager({ egressFetch: fakeFetch(['203.0.113.44']).impl, egressOptions });
    await m.getOrCreate('ws-start-ip');
    await m.settleBackgroundChecks();
    expect(lines.filter((l) => l.event === 'session-start')).toMatchObject([
      { workspaceId: 'ws-start-ip', egressIp: '203.0.113.44' },
    ]);
    await m.dispose();
  });

  it('the session-start record marks the Egress_IP unavailable when it is unknown (Req 14.2)', async () => {
    const m = newManager({ egressFetch: fakeFetch([null]).impl, egressOptions });
    const sb = await m.getOrCreate('ws-start-noip');
    await m.settleBackgroundChecks();
    expect(lines.filter((l) => l.event === 'session-start')).toMatchObject([
      { workspaceId: 'ws-start-noip', egressIp: 'unavailable' },
    ]);
    expect(m.get('ws-start-noip')).toBe(sb);
    await m.dispose();
  });

  it('a Restore is checked with trigger "restore"', async () => {
    const f = fakeFetch(['192.0.2.5']);
    const m = newManager({ egressFetch: f.impl, egressOptions });
    mkdirSync(m.profileDir('ws-rest'), { recursive: true });
    await m.reconnectOrRestore('ws-rest');
    await m.settleBackgroundChecks();
    expect(lines.find((l) => l.event === 'egress')).toMatchObject({
      trigger: 'restore',
      egressIp: '192.0.2.5',
    });
    await m.dispose();
  });
});

describe('Egress_Policy (proxy)', () => {
  it('applies the same proxy on every launch and Restore; asks for it once', async () => {
    const proxyFor = vi.fn(() => ({ server: 'http://proxy.example:8080' }));
    const m = newManager({ proxyForWorkspace: proxyFor });
    const { sandbox } = await m.reconnectOrRestore('ws-proxy');
    await sandbox.getContext()!.close();
    await m.reconnectOrRestore('ws-proxy');
    expect(state.launches.map((l) => l.opts.proxy)).toEqual([
      { server: 'http://proxy.example:8080' },
      { server: 'http://proxy.example:8080' },
    ]);
    expect(proxyFor).toHaveBeenCalledTimes(1);
    await m.dispose();
  });

  it('passes no proxy option when none is configured', async () => {
    const m = newManager({ proxyForWorkspace: () => null });
    await m.getOrCreate('ws-direct');
    expect('proxy' in state.launches[0]!.opts).toBe(false);
    expect(fakeChrome.spawns.at(-1)!.args.some((a) => a.startsWith('--proxy'))).toBe(false);
    await m.dispose();
  });

  it('passes the proxy as --proxy-server and never logs its value', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const m = newManager({
      proxyForWorkspace: () => ({
        server: 'http://proxy.secret-host.example:3128',
        bypass: 'localhost',
      }),
    });
    await m.getOrCreate('ws-proxyarg');
    const s = fakeChrome.spawns.at(-1)!;
    expect(s.args).toContain('--proxy-server=http://proxy.secret-host.example:3128');
    expect(s.args).toContain('--proxy-bypass-list=localhost');
    const logged = [
      ...logSpy.mock.calls.map((c) => String(c[0])),
      ...lines.map((l) => JSON.stringify(l)),
    ].join('\n');
    expect(logged).toContain('--proxy-server=[REDACTED]');
    expect(logged).not.toContain('secret-host');
    await m.dispose();
  });

  it('a proxy with credentials is refused before Chrome starts (no unproxied request)', async () => {
    const m = newManager({
      proxyForWorkspace: () => ({ server: 'http://p:1', username: 'u', password: 'pw' }),
    });
    const events = collect(m);
    await expect(m.getOrCreate('ws-proxyauth')).rejects.toThrow(/ws-proxyauth.*proxy credentials/);
    expect(fakeChrome.spawns).toHaveLength(0);
    expect(events.map((e) => e.kind)).toEqual(['proxy-failed']);
    await m.dispose();
  });

  it('a proxy that cannot be applied fails the launch, notifies the UI and leaves the profile unchanged', async () => {
    const m = newManager({ proxyForWorkspace: () => ({ server: 'http://bad-proxy:1' }) });
    const events = collect(m);
    const dir = m.profileDir('ws-badproxy');
    mkdirSync(dir, { recursive: true });
    const before = readdirSync(dir).sort();
    state.failNext = new Error('net::ERR_PROXY_CONNECTION_FAILED');
    await expect(m.getOrCreate('ws-badproxy')).rejects.toThrow(/ws-badproxy.*proxy.*ERR_PROXY/);
    expect(m.has('ws-badproxy')).toBe(false);
    expect(events.map((e) => e.kind)).toEqual(['proxy-failed']);
    await vi.waitFor(() => expect(readdirSync(dir).sort()).toEqual(before));
    await m.dispose();
  });

  it('a throwing proxy seam refuses the launch without starting Chrome', async () => {
    const m = newManager({
      proxyForWorkspace: () => {
        throw new Error('no credentials');
      },
    });
    const events = collect(m);
    await expect(m.getOrCreate('ws-proxythrow')).rejects.toThrow(/proxy.*no credentials/);
    expect(state.launches).toHaveLength(0);
    expect(events.map((e) => e.kind)).toEqual(['proxy-failed']);
    await m.dispose();
  });
});

describe('locale / timezone', () => {
  it('applies no environment overrides when nothing is configured', async () => {
    const m = newManager({ environmentForWorkspace: () => null });
    await m.getOrCreate('ws-native');
    const opts = state.launches[0]!.opts;
    for (const k of ['locale', 'timezoneId', 'userAgent', 'viewport', 'extraHTTPHeaders']) {
      if (k === 'viewport') expect(opts.viewport).toBeNull();
      else expect(k in opts).toBe(false);
    }
    const s = fakeChrome.spawns.at(-1)!;
    expect(s.args.some((a) => a.startsWith('--lang') || a.startsWith('--user-agent'))).toBe(false);
    expect(s.env.LANGUAGE).toBe(process.env.LANGUAGE);
    expect(s.env.TZ).toBe(process.env.TZ);
    await m.dispose();
  });

  it('when configured, uses the locale/timezone of the Egress_IP country', async () => {
    const f = fakeFetch(['203.0.113.9']);
    const resolve = vi.fn(async () => ({
      country: 'DE',
      locale: 'de-DE',
      timezoneId: 'Europe/Berlin',
    }));
    const m = newManager({
      egressFetch: f.impl,
      egressOptions,
      environmentForWorkspace: () => ({ locale: 'en-US', timezoneId: 'America/New_York' }),
      resolveEgressRegion: resolve,
    });
    await m.getOrCreate('ws-region');
    await m.settleBackgroundChecks();
    expect(resolve).toHaveBeenCalledWith('203.0.113.9');
    expect(state.launches[0]!.opts).toMatchObject({ locale: 'de-DE', timezoneId: 'Europe/Berlin' });
    // Applied to the spawned Chrome as --lang + LANGUAGE (Linux) and TZ.
    const s = fakeChrome.spawns.at(-1)!;
    expect(s.args).toContain('--lang=de-DE');
    expect(s.env.LANGUAGE).toBe('de-DE');
    expect(s.env.TZ).toBe('Europe/Berlin');
    // The check done for the region is the launch check: one fetch, one entry.
    expect(f.calls).toHaveLength(1);
    expect(lines.filter((l) => l.event === 'egress')).toHaveLength(1);
    await m.dispose();
  });

  const unresolvedCases: Array<[string, Pick<SandboxManagerOptions, 'resolveEgressRegion'>]> = [
    ['no resolver', {}],
    ['resolver returns null', { resolveEgressRegion: async () => null }],
    ['resolver throws', { resolveEgressRegion: async () => Promise.reject(new Error('geo down')) }],
    [
      'invalid timezone',
      {
        resolveEgressRegion: async () => ({ country: 'XX', locale: 'xx', timezoneId: 'Not/AZone' }),
      },
    ],
  ];
  it.each(unresolvedCases)(
    'refuses the launch when the region is unresolved (%s)',
    async (_name, extra) => {
      const cfg = { locale: 'en-US' };
      const m = newManager({
        egressFetch: fakeFetch(['203.0.113.10']).impl,
        egressOptions,
        environmentForWorkspace: () => cfg,
        ...extra,
      });
      const events = collect(m);
      await expect(m.getOrCreate('ws-noregion')).rejects.toThrow(REGION_UNRESOLVED);
      expect(state.launches).toHaveLength(0);
      expect(events.map((e) => e.kind)).toContain('region-unresolved');
      expect(cfg).toEqual({ locale: 'en-US' });
      expect(lines.find((l) => l.event === 'launch-failed')?.reason).toMatch(REGION_UNRESOLVED);
      await m.dispose();
    },
  );

  it('refuses the launch when the Egress_IP itself is unknown', async () => {
    const m = newManager({
      egressFetch: fakeFetch([null]).impl,
      egressOptions,
      environmentForWorkspace: () => ({ timezoneId: 'UTC' }),
      resolveEgressRegion: async () => ({
        country: 'DE',
        locale: 'de-DE',
        timezoneId: 'Europe/Berlin',
      }),
    });
    await expect(m.getOrCreate('ws-noip')).rejects.toThrow(REGION_UNRESOLVED);
    expect(state.launches).toHaveLength(0);
    await m.dispose();
  });
});

describe('browser environment log', () => {
  it('logs UA, Client Hints, OS, WebGL, viewport, locale and timezone read from the page', async () => {
    const env = {
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0.0.0',
      clientHints: { platform: 'Linux', mobile: false },
      platform: 'Linux x86_64',
      webglVendor: 'Google Inc.',
      webglRenderer: 'ANGLE (SwiftShader)',
      viewport: { width: 1280, height: 800, devicePixelRatio: 1 },
      locale: 'en-US',
      languages: ['en-US'],
      timezone: 'Europe/Kyiv',
    };
    state.evaluate = vi.fn(async () => env);
    const m = newManager();
    await m.getOrCreate('ws-env');
    await m.settleBackgroundChecks();
    expect(lines.find((l) => l.event === 'browser-environment')).toMatchObject({
      workspaceId: 'ws-env',
      userAgent: env.userAgent,
      platform: env.platform,
      webglRenderer: env.webglRenderer,
      viewport: env.viewport,
      locale: 'en-US',
      timezone: 'Europe/Kyiv',
    });
    await m.dispose();
  });

  it('a failing page.evaluate is logged as unavailable and does not affect the session', async () => {
    state.evaluate = async () => {
      throw new Error('Execution context was destroyed');
    };
    const m = newManager();
    const sb = await m.getOrCreate('ws-envfail');
    await m.settleBackgroundChecks();
    expect(lines.find((l) => l.event === 'browser-environment')).toMatchObject({
      status: 'unavailable',
      error: expect.stringMatching(/Execution context was destroyed/),
    });
    expect(m.get('ws-envfail')).toBe(sb);
    await m.dispose();
  });

  it('a navigation that destroys the first evaluate is retried and logs real values', async () => {
    const env = {
      url: 'https://example.test/',
      webdriver: false,
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/158.0.0.0',
      clientHints: { platform: 'Linux' },
      platform: 'Linux x86_64',
      webglVendor: null,
      webglRenderer: null,
      viewport: { width: 1280, height: 712, devicePixelRatio: 1 },
      screen: { width: 1280, height: 800, availWidth: 1280, availHeight: 800 },
      outer: { width: 1280, height: 800 },
      locale: 'en-US',
      languages: ['en-US'],
      timezone: 'UTC',
    };
    let calls = 0;
    state.evaluate = async () => {
      calls++;
      if (calls === 1)
        throw new Error(
          'page.evaluate: Execution context was destroyed, most likely because of a navigation',
        );
      return env;
    };
    const m = newManager();
    await m.getOrCreate('ws-envnav');
    await m.settleBackgroundChecks();
    expect(calls).toBe(2);
    const rec = lines.find((l) => l.event === 'browser-environment')!;
    expect(rec.status).toBeUndefined();
    expect(rec).toMatchObject({
      webdriver: false,
      userAgent: env.userAgent,
      screen: env.screen,
      outer: env.outer,
      url: env.url,
    });
    await m.dispose();
  });
});
