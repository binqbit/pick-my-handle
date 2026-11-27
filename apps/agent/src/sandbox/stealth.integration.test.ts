/**
 * Stealth / display integration checks for xvfb-headed-window-fix.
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
import { chromium } from 'patchright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SandboxManager } from './manager.js';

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

describe.skipIf(!CHROME)('stealth integration (real Chrome)', () => {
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
    const m = newManager(mode === 'headless');
    const sb = await m.getOrCreate('stealth_test' as never);
    expect(m.displayMode).toBe(mode);
    const page = sb.getPage()!;
    requestUserAgents.length = 0;
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });

    // Page-world evaluation (Patchright defaults to an isolated world).
    const main = (expr: string) => page.evaluate(expr, undefined, {}, false);
    const webdriver = await main('navigator.webdriver');
    const hasWebdriverKey = await main("'webdriver' in navigator");
    const ua = (await main('navigator.userAgent')) as string;
    const platform = (await main('navigator.platform')) as string;
    const renderer = (await main(GL_RENDERER_JS)) as string;
    // Init scripts must reach the main world (WebGL masking proves it), and
    // WebGL must exist (a missing context is itself a bot signal).
    expect(renderer).not.toBe('no-webgl');
    // Headless masks SwiftShader; Xvfb deliberately does not (a main-world-only
    // mask makes worker values inconsistent, which bot detectors flag).
    if (mode === 'headless') expect(renderer).not.toMatch(/SwiftShader/i);
    // Real window.chrome, not a stub, and no automation infobar flags.
    expect(await main("typeof window.chrome === 'object'")).toBe(true);
    const cmdlines = descendants().map((p) => {
      try {
        return readFileSync(`/proc/${p.pid}/cmdline`, 'utf8');
      } catch {
        return '';
      }
    });
    const chromeCmd = cmdlines.filter((c) => c.includes('--remote-debugging-pipe'));
    expect(chromeCmd.length).toBeGreaterThan(0);
    for (const c of chromeCmd) {
      expect(c).not.toContain('--enable-automation');
      expect(c).toContain('--disable-blink-features=AutomationControlled');
      expect(c).not.toMatch(/--remote-debugging-pipe[\s\S]*--headless=old/);
    }

    expect(webdriver).not.toBe(true);
    // Real Chrome keeps the key but reports false; a patched one may drop it.
    // Either way the property must not read as true.
    expect(hasWebdriverKey === false || webdriver !== true).toBe(true);
    expect(ua).not.toMatch(/HeadlessChrome/);
    expect(ua).toMatch(/Chrome\/\d+/);
    expect(ua).toMatch(/Linux/);
    expect(platform).toMatch(/^Linux/);
    expect(requestUserAgents.length).toBeGreaterThan(0);
    expect(requestUserAgents[0]).toBe(ua);
  }

  it.skipIf(!HAS_XVFB)('xvfb mode: no automation signals, consistent fingerprint', async () => {
    await checkSignals('xvfb');
  }, 60_000);

  it('headless mode: no automation signals, consistent fingerprint', async () => {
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
    const environs = procs.map((p) => readEnviron(p.pid)).filter((e): e is Record<string, string> => !!e);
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

  it.skipIf(!HAS_XVFB)('xvfb mode: browser starts with bogus DISPLAY/WAYLAND_DISPLAY and does not inherit them', async () => {
    await checkNoHostDisplay(false);
  }, 60_000);

  async function cookieOf(page: import('patchright').Page, base: string): Promise<string> {
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    return (await page.evaluate('document.cookie', undefined, {}, false)) as string;
  }

  it('persistent profiles: separate dirs, no cookie leak, cookies survive close+reopen', async () => {
    const m = newManager(true);
    const a = await m.getOrCreate('node_a' as never);
    const b = await m.getOrCreate('node_b' as never);
    expect(m.profileDir('node_a')).not.toBe(m.profileDir('node_b'));
    expect(existsSync(m.profileDir('node_a'))).toBe(true);
    expect(existsSync(m.profileDir('node_b'))).toBe(true);

    await a.getContext()!.addCookies([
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

  it.skipIf(!HAS_XVFB)('dispose() leaves no Xvfb process or X11 socket behind', async () => {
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
  }, 60_000);
});
