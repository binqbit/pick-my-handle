/**
 * Real-Chrome launch check (browser-session-reliability, Req 1, 4, 8, 10, 14).
 *
 * Uses a REAL Google Chrome spawned by SandboxManager (spawn + connectOverCDP)
 * on a real private Xvfb, and a local HTTP server on 127.0.0.1. No mocks.
 * Skipped when no real Chrome binary or no Xvfb is found, or when running as
 * root (the sandbox launch is refused for root, Req 10.4). Bundled Chromium is
 * not used: the point is the spawned official Chrome.
 *
 * Asserts: navigator.webdriver === false; no Playwright default flags in the
 * real process args; no forced WebGL backend; the window fits the screen;
 * the Chrome sandbox is on; screencast + CDP input reach the page.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SandboxManager } from './manager.js';
import { ScreencastManager } from './screencast.js';
import { setDiagSink } from './diagLog.js';
import type { BrowserSandbox } from './browserSandbox.js';

function findRealChrome(): string | null {
  const candidates = [
    process.env.AGENT_BROWSER_PATH,
    '/run/current-system/sw/bin/google-chrome',
    '/usr/bin/google-chrome',
  ];
  for (const c of candidates) if (c && existsSync(c)) return c;
  return null;
}

const CHROME = findRealChrome();
const HAS_XVFB = ['/run/current-system/sw/bin/Xvfb', '/usr/bin/Xvfb'].some((p) => existsSync(p));
const IS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0;
if (IS_ROOT)
  console.warn(
    '[launch.integration] running as root: skipping (sandbox launch is refused for root)',
  );

/** Flags Playwright's own launch adds. None may reach a Chrome the Agent spawns. */
const PLAYWRIGHT_DEFAULT_FLAGS = [
  '--enable-automation',
  '--disable-extensions',
  '--use-mock-keychain',
  '--disable-sync',
  '--disable-component-update',
  '--disable-background-networking',
  '--disable-default-apps',
  '--disable-field-trial-config',
  '--disable-popup-blocking',
  '--disable-hang-monitor',
  '--password-store',
  '--remote-debugging-pipe',
  '--no-sandbox',
];
const flagName = (a: string) => (a.includes('=') ? a.slice(0, a.indexOf('=')) : a);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, ms = 10_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await sleep(50);
  }
  return cond();
}

/** Full-window input target: records clicks and inserted text. */
const INPUT_PAGE = `<!doctype html><title>input</title>
<body style="margin:0">
<input id="t" style="position:absolute;left:0;top:0;width:600px;height:200px;font-size:40px">
<script>
  window.__clicks = [];
  document.addEventListener('mousedown', (e) => window.__clicks.push({ x: e.clientX, y: e.clientY, trusted: e.isTrusted }));
</script></body>`;

describe.skipIf(!CHROME || !HAS_XVFB || IS_ROOT)(
  'sandbox launch (real Chrome, spawn + CDP, Xvfb)',
  () => {
    let server: Server;
    let origin = '';
    let dataDir = '';
    let manager: SandboxManager;
    let screencasts: ScreencastManager;
    let sb: BrowserSandbox;
    const diag: Record<string, unknown>[] = [];
    let restoreSink: () => void = () => undefined;
    const WS = 'launch_test';

    beforeAll(async () => {
      server = createServer((req, res) => {
        res.setHeader('content-type', 'text/html');
        res.end(
          req.url === '/input'
            ? INPUT_PAGE
            : `<!doctype html><title>${req.url}</title><body>page</body>`,
        );
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      dataDir = mkdtempSync(join(tmpdir(), 'pmh-launch-'));
      restoreSink = setDiagSink((line) => {
        try {
          diag.push(JSON.parse(line) as Record<string, unknown>);
        } catch {
          /* non-JSON */
        }
      });
      manager = new SandboxManager({
        headed: true,
        dataDir,
        browserPath: CHROME,
        egressFetch: null,
      });
      screencasts = new ScreencastManager();
      sb = await manager.getOrCreate(WS as never);
    }, 60_000);

    afterAll(async () => {
      await screencasts?.dispose();
      await manager?.dispose();
      restoreSink();
      await new Promise<void>((r) => server.close(() => r()));
      rmSync(dataDir, { recursive: true, force: true });
    });

    const startRecord = () => diag.find((l) => l.event === 'session-start' && l.workspaceId === WS);

    it('runs on the private Xvfb display', () => {
      expect(manager.displayMode).toBe('xvfb');
    });

    it('navigator.webdriver is false', async () => {
      const page = sb.getPage()!;
      await page.goto(`${origin}/home`, { waitUntil: 'domcontentloaded' });
      expect(await page.evaluate('navigator.webdriver')).toBe(false);
      // Also in a new tab opened after the CDP attach.
      const p2 = await sb.getContext()!.newPage();
      try {
        await p2.goto(`${origin}/second`, { waitUntil: 'domcontentloaded' });
        expect(await p2.evaluate('navigator.webdriver')).toBe(false);
      } finally {
        await p2.close();
      }
    }, 30_000);

    it('the real process args have no Playwright default flags and the sandbox is on', async () => {
      expect(await waitFor(() => !!startRecord())).toBe(true);
      const start = startRecord()!;
      const pid = Number(start.pid);
      expect(Number.isInteger(pid) && pid > 0).toBe(true);
      // Read the live process directly, not only the record.
      const args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
      expect(args).toEqual(start.launchArgs);
      for (const f of PLAYWRIGHT_DEFAULT_FLAGS) expect(args.map(flagName)).not.toContain(f);
      expect(args).toContain(`--user-data-dir=${manager.profileDir(WS)}`);
      expect(args.some((a) => /^--remote-debugging-port=[1-9]\d*$/.test(a))).toBe(true);
      expect(start.chromiumSandbox).toBe('enabled');
      // The DevTools port listens on loopback only.
      const port = args.find((a) => a.startsWith('--remote-debugging-port='))!.split('=')[1];
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      expect(res.ok).toBe(true);
      const tcp = readFileSync('/proc/net/tcp', 'utf8') + readFileSync('/proc/net/tcp6', 'utf8');
      const hexPort = Number(port).toString(16).toUpperCase().padStart(4, '0');
      const listeners = tcp.split('\n').filter((l) => l.includes(`:${hexPort} `) && / 0A /.test(l));
      expect(listeners.length).toBeGreaterThan(0);
      for (const l of listeners) {
        const local = l.trim().split(/\s+/)[1]!.split(':')[0]!;
        // 0100007F = 127.0.0.1; 00000000000000000000000001000000 = ::1
        expect(['0100007F', '00000000000000000000000001000000']).toContain(local);
      }
      // Chrome's own sandbox helper processes run (zygote with the sandbox).
      expect(args).not.toContain('--no-sandbox');
    }, 30_000);

    it('WebGL renderer is not forced by Agent args', async () => {
      const start = startRecord()!;
      expect(JSON.stringify(start.launchArgs)).not.toMatch(
        /swiftshader|--use-angle|--use-gl|--ignore-gpu-blocklist/,
      );
    });

    it('the window fits on the screen (outerWidth/Height <= screen)', async () => {
      const page = sb.getPage()!;
      await page.goto(`${origin}/size`, { waitUntil: 'domcontentloaded' });
      const s = (await page.evaluate(
        '({ sw: screen.width, sh: screen.height, ow: outerWidth, oh: outerHeight, dpr: devicePixelRatio })',
      )) as { sw: number; sh: number; ow: number; oh: number; dpr: number };
      console.info(
        `[launch.integration] screen ${s.sw}x${s.sh} outer ${s.ow}x${s.oh} dpr ${s.dpr}`,
      );
      expect(s.ow).toBeLessThanOrEqual(s.sw);
      expect(s.oh).toBeLessThanOrEqual(s.sh);
      expect(s.dpr).toBe(1);
    }, 30_000);

    it('browser-environment record carries real values', async () => {
      expect(
        await waitFor(() =>
          diag.some((l) => l.event === 'browser-environment' && l.workspaceId === WS),
        ),
      ).toBe(true);
      const env = diag.find((l) => l.event === 'browser-environment' && l.workspaceId === WS)!;
      expect(env.status).toBeUndefined();
      expect(String(env.userAgent)).toMatch(/Chrome\/\d+/);
      expect(env.webdriver).toBe(false);
    }, 30_000);

    it('screencast streams frames and one CDP click + one text insert reach the page', async () => {
      const page = sb.getPage()!;
      await page.goto(`${origin}/input`, { waitUntil: 'load' });
      let frames = 0;
      await screencasts.open(WS as never, sb, () => frames++);
      try {
        expect(await waitFor(() => frames > 0, 5000)).toBe(true);
        expect(
          await screencasts.input(WS as never, { kind: 'click', x: 100, y: 50 } as never),
        ).toEqual({ ok: true });
        expect(
          await screencasts.input(WS as never, { kind: 'text', text: 'hello' } as never),
        ).toEqual({ ok: true });
        const clicks = (await page.evaluate('window.__clicks')) as Array<{
          x: number;
          y: number;
          trusted: boolean;
        }>;
        expect(clicks).toHaveLength(1);
        expect(clicks[0]).toMatchObject({ x: 100, y: 50, trusted: true });
        expect(await page.evaluate("document.getElementById('t').value")).toBe('hello');
      } finally {
        await screencasts.close(WS as never);
      }
    }, 30_000);

    it('closing the sandbox terminates the Chrome process and frees the profile', async () => {
      const pid = Number(startRecord()!.pid);
      await manager.closeSandbox(WS as never);
      const alive = () => {
        try {
          process.kill(pid, 0);
          return !readFileSync(`/proc/${pid}/stat`, 'utf8').includes(') Z ');
        } catch {
          return false;
        }
      };
      expect(await waitFor(() => !alive(), 8000)).toBe(true);
      expect(manager.has(WS as never)).toBe(false);
      // A new launch on the same profile works (lock released, no orphan).
      const again = await manager.getOrCreate(WS as never);
      await again.getPage()!.goto(`${origin}/again`, { waitUntil: 'domcontentloaded' });
      expect(await again.getPage()!.evaluate('navigator.webdriver')).toBe(false);
    }, 60_000);
  },
);
