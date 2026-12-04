/**
 * Sandbox / display integration checks (honest browser, no fingerprint patches).
 *
 * Uses REAL playwright, a real Chrome, a real Xvfb and a local HTTP server (no
 * mocks). Skipped when no Chrome is found; the Xvfb cases are skipped when
 * Xvfb is missing. Headless mode is forced with the manager's `disableXvfb`
 * option.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SandboxManager } from './manager.js';
import { setDiagSink } from './diagLog.js';

function findChrome(): string | null {
  const candidates = [process.env.AGENT_BROWSER_PATH, '/run/current-system/sw/bin/google-chrome'];
  for (const c of candidates) if (c && existsSync(c)) return c;
  try {
    const p = chromium.executablePath();
    if (p && existsSync(p)) return p;
  } catch {
    /* no playwright install */
  }
  return null;
}

function findXvfb(): boolean {
  return ['/run/current-system/sw/bin/Xvfb', '/usr/bin/Xvfb'].some((p) => existsSync(p));
}

const CHROME = findChrome();
const HAS_XVFB = findXvfb();

interface ProcInfo {
  pid: number;
  ppid: number;
  comm: string;
}

function listProcs(): ProcInfo[] {
  const out: ProcInfo[] = [];
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
      const open = stat.indexOf('(');
      const close = stat.lastIndexOf(')');
      const rest = stat.slice(close + 2).split(' ');
      out.push({ pid: Number(name), ppid: Number(rest[1]), comm: stat.slice(open + 1, close) });
    } catch {
      /* process vanished */
    }
  }
  return out;
}

/** All descendants of this process (the browser and Xvfb are children of it). */
function descendants(): ProcInfo[] {
  const all = listProcs();
  const seen = new Set<number>([process.pid]);
  const result: ProcInfo[] = [];
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of all) {
      if (!seen.has(p.pid) && seen.has(p.ppid)) {
        seen.add(p.pid);
        result.push(p);
        grew = true;
      }
    }
  }
  return result;
}

function readEnviron(pid: number): Record<string, string> | null {
  try {
    const env: Record<string, string> = {};
    for (const kv of readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0')) {
      const i = kv.indexOf('=');
      if (i > 0) env[kv.slice(0, i)] = kv.slice(i + 1);
    }
    return env;
  } catch {
    return null;
  }
}

function xvfbProcs(): ProcInfo[] {
  return descendants().filter((p) => p.comm === 'Xvfb');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, ms = 8000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await sleep(100);
  }
  return cond();
}

const GL_RENDERER_JS = `(() => {
  const c = document.createElement('canvas');
  const gl = c.getContext('webgl') || c.getContext('experimental-webgl');
  if (!gl) return 'no-webgl';
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  return String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
})()`;

describe.skipIf(!CHROME)('sandbox integration (real Chrome)', () => {
  let server: Server;
  let baseUrl = '';
  let dataDir = '';
  const requestUserAgents: string[] = [];
  let manager: SandboxManager | null = null;
  const savedEnv = { DISPLAY: process.env.DISPLAY, WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY };

  beforeAll(async () => {
    server = createServer((req, res) => {
      requestUserAgents.push(String(req.headers['user-agent'] ?? ''));
      res.setHeader('content-type', 'text/html');
      res.end('<!doctype html><title>stealth</title><body>hello</body>');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    dataDir = mkdtempSync(join(tmpdir(), 'pmh-stealth-'));
  });

  afterEach(async () => {
    await manager?.dispose();
    manager = null;
    for (const k of ['DISPLAY', 'WAYLAND_DISPLAY'] as const) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(dataDir, { recursive: true, force: true });
  });

  const newManager = (disableXvfb: boolean) =>
    (manager = new SandboxManager({
      headed: true,
      dataDir,
      browserPath: CHROME,
      disableXvfb,
    }));

  async function checkSignals(mode: 'xvfb' | 'headless') {
    const diag: Array<Record<string, unknown>> = [];
    const restoreSink = setDiagSink((l) => {
      try {
        diag.push(JSON.parse(l) as Record<string, unknown>);
      } catch {
        /* not JSON */
      }
    });
    try {
      await checkSignalsWith(mode, diag);
    } finally {
      restoreSink();
    }
  }

  async function checkSignalsWith(mode: 'xvfb' | 'headless', diag: Array<Record<string, unknown>>) {
    const m = newManager(mode === 'headless');
    const sb = await m.getOrCreate('stealth_test' as never);
    expect(m.displayMode).toBe(mode);
    const page = sb.getPage()!;
    requestUserAgents.length = 0;
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });

    // Playwright evaluates in the page's main world.
    const main = (expr: string) => page.evaluate(expr);
    const ua = (await main('navigator.userAgent')) as string;
    const renderer = (await main(GL_RENDERER_JS)) as string;
    // The renderer is Chrome's native choice: no ANGLE/SwiftShader flags are
    // passed, so it is either the host's GPU path or no WebGL at all (Chrome
    // blocklists the Xvfb GPU), never a backend forced by the Agent.
    expect(typeof renderer).toBe('string');
    const start = diag.find((l) => l.event === 'session-start');
    expect(start, 'session-start record').toBeDefined();
    expect(JSON.stringify(start!.launchArgs)).not.toMatch(/swiftshader|--use-angle|--use-gl/);

    // Honest browser: the page sees the same User-Agent the browser sends,
    // whatever the browser itself reports (headless may say HeadlessChrome).
    expect(requestUserAgents.length).toBeGreaterThan(0);
    expect(requestUserAgents[0]).toBe(ua);
    // No fingerprint patches: the platform getter and WebGL getParameter are
    // the browser's own native functions.
    const platformGetter = (await main(
      "String(Object.getOwnPropertyDescriptor(Navigator.prototype, 'platform')?.get)",
    )) as string;
    expect(platformGetter).toContain('[native code]');
    const getParameter = (await main(
      'String(WebGLRenderingContext.prototype.getParameter)',
    )) as string;
    expect(getParameter).toContain('[native code]');
  }

  it.skipIf(!HAS_XVFB)(
    'xvfb mode: honest browser, no fingerprint patches',
    async () => {
      await checkSignals('xvfb');
    },
    60_000,
  );

  it('headless mode: honest browser, no fingerprint patches', async () => {
    await checkSignals('headless');
  }, 60_000);

  async function checkNoHostDisplay(disableXvfb: boolean) {
    process.env.DISPLAY = ':77';
    process.env.WAYLAND_DISPLAY = 'wayland-bogus';
    const m = newManager(disableXvfb);
    const sb = await m.getOrCreate('stealth_env' as never);
    await sb.getPage()!.goto(baseUrl, { waitUntil: 'domcontentloaded' });

    // Playwright does not expose the browser pid, so inspect every descendant
    // of this process (the browser and its helpers) via /proc.
    const procs = descendants().filter((p) => p.comm !== 'Xvfb');
    const environs = procs
      .map((p) => readEnviron(p.pid))
      .filter((e): e is Record<string, string> => !!e);
    expect(environs.length).toBeGreaterThan(0);
    for (const env of environs) {
      expect(env.DISPLAY).not.toBe(':77');
      expect(env.WAYLAND_DISPLAY).not.toBe('wayland-bogus');
      expect(env.WAYLAND_DISPLAY).toBeUndefined();
      if (disableXvfb) expect(env.DISPLAY).toBeUndefined();
    }
  }

  it('headless mode: browser starts with bogus DISPLAY/WAYLAND_DISPLAY and does not inherit them', async () => {
    await checkNoHostDisplay(true);
  }, 60_000);

  it.skipIf(!HAS_XVFB)(
    'xvfb mode: browser starts with bogus DISPLAY/WAYLAND_DISPLAY and does not inherit them',
    async () => {
      await checkNoHostDisplay(false);
    },
    60_000,
  );

  async function cookieOf(page: import('playwright').Page, base: string): Promise<string> {
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    return (await page.evaluate('document.cookie')) as string;
  }

  it('persistent profiles: separate dirs, no cookie leak, cookies survive close+reopen', async () => {
    const m = newManager(true);
    const a = await m.getOrCreate('node_a' as never);
    const b = await m.getOrCreate('node_b' as never);
    expect(m.profileDir('node_a')).not.toBe(m.profileDir('node_b'));
    expect(existsSync(m.profileDir('node_a'))).toBe(true);
    expect(existsSync(m.profileDir('node_b'))).toBe(true);

    await a
      .getContext()!
      .addCookies([
        { name: 'pmh_a', value: '1', url: baseUrl, expires: Math.floor(Date.now() / 1000) + 3600 },
      ]);
    expect(await cookieOf(a.getPage()!, baseUrl)).toContain('pmh_a=1');
    expect(await cookieOf(b.getPage()!, baseUrl)).not.toContain('pmh_a');

    // Close + reopen node_a: the persistent profile keeps the cookie.
    await m.closeSandbox('node_a' as never);
    expect(m.has('node_a' as never)).toBe(false);
    const a2 = await m.getOrCreate('node_a' as never);
    expect(await cookieOf(a2.getPage()!, baseUrl)).toContain('pmh_a=1');
    // node_b still has no such cookie.
    expect(await cookieOf(b.getPage()!, baseUrl)).not.toContain('pmh_a');
  }, 90_000);

  it('a stale SingletonLock from a crashed run does not block launching', async () => {
    const m = newManager(true);
    const dir = m.profileDir('node_lock');
    const { mkdirSync, symlinkSync } = await import('node:fs');
    mkdirSync(dir, { recursive: true });
    symlinkSync('somehost-999999', join(dir, 'SingletonLock'));
    const sb = await m.getOrCreate('node_lock' as never);
    await sb.getPage()!.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    expect(sb.currentUrl()).toBe(baseUrl);
  }, 60_000);

  it('storageState snapshot restores into a fresh profile (fallback path)', async () => {
    const m = newManager(true);
    const a = await m.getOrCreate('node_snap' as never);
    await a.getContext()!.addCookies([{ name: 'pmh_s', value: '9', url: baseUrl }]);
    await a.getPage()!.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    const snap = await a.snapshot();
    expect(JSON.stringify(snap.storageState)).toContain('pmh_s');
    const t = await m.openTransient('node_snap_copy', snap);
    try {
      expect(await cookieOf(t.getPage()!, baseUrl)).toContain('pmh_s=9');
    } finally {
      await t.close();
    }
  }, 90_000);

  it.skipIf(!HAS_XVFB)(
    'dispose() leaves no Xvfb process or X11 socket behind',
    async () => {
      const before = new Set(xvfbProcs().map((p) => p.pid));
      const m = newManager(false);
      await m.getOrCreate('stealth_dispose' as never);
      const started = xvfbProcs().filter((p) => !before.has(p.pid));
      expect(started.length).toBe(1);
      const pid = started[0]!.pid;
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
      const display = cmd.find((a) => /^:\d+$/.test(a))!;
      const socket = `/tmp/.X11-unix/X${display.slice(1)}`;
      expect(existsSync(socket)).toBe(true);

      await m.dispose();
      manager = null;

      expect(await waitFor(() => !xvfbProcs().some((p) => p.pid === pid))).toBe(true);
      expect(descendants().some((p) => /chrome/i.test(p.comm))).toBe(false);
      expect(await waitFor(() => !existsSync(socket))).toBe(true);
    },
    60_000,
  );
});
