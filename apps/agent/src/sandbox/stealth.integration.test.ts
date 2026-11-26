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
import { chromium } from 'playwright';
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

    const webdriver = await page.evaluate('navigator.webdriver');
    const hasWebdriverKey = await page.evaluate("'webdriver' in navigator");
    const ua = (await page.evaluate('navigator.userAgent')) as string;
    const platform = (await page.evaluate('navigator.platform')) as string;
    const renderer = (await page.evaluate(GL_RENDERER_JS)) as string;

    expect(webdriver).not.toBe(true);
    // Real Chrome keeps the key but reports false; a patched one may drop it.
    // Either way the property must not read as true.
    expect(hasWebdriverKey === false || webdriver !== true).toBe(true);
    expect(ua).not.toMatch(/HeadlessChrome/);
    expect(ua).toMatch(/Chrome\/\d+/);
    expect(renderer).not.toMatch(/SwiftShader/i);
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
    expect(await waitFor(() => !existsSync(socket))).toBe(true);
  }, 60_000);
});
