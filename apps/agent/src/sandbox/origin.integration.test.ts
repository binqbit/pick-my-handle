/**
 * Origin, frames and network integration checks (task 12.3).
 *
 * Uses REAL Playwright, a real Chrome launched through SandboxManager on a
 * temporary dataDir, and a local HTTP server on 127.0.0.1 (no mocks). Skipped
 * when no Chrome is found. Runs headless (`disableXvfb`) so it works on hosts
 * without Xvfb.
 *
 * Validates: Requirements 6.1, 6.2, 6.3, 9.1, 9.5, 9.6, 10.1, 10.3
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SandboxManager } from './manager.js';
import { ScreencastManager } from './screencast.js';
import { setDiagSink } from './diagLog.js';
import type { BrowserSandbox } from './browserSandbox.js';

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

const CHROME = findChrome();
// SandboxManager refuses to launch Chrome as root (Req 10.4), so the whole
// suite is skipped there instead of failing in beforeAll.
const IS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0;
if (IS_ROOT)
  console.warn(
    '[origin.integration] running as root: skipping (sandbox launch is refused for root)',
  );
/**
 * Req 9.5: a redirect chain of up to 20 hops is followed. Counted as 20
 * requests: /r/19 -> ... -> /r/1 -> /final (19 redirect responses + the final
 * URL). Chrome's own network stack caps a navigation at 20 requests and fails
 * a 20th redirect with net::ERR_TOO_MANY_REDIRECTS, measured identically on a
 * plain chromium.launch, so this is the longest chain native Chrome follows.
 */
const REDIRECT_HOPS = 20;
const REDIRECTS = REDIRECT_HOPS - 1;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, ms = 12_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await sleep(50);
  }
  return cond();
}

const COUNTER_PAGE = `<!doctype html><title>counter</title>
<body style="margin:0;font:64px sans-serif">
<div id="c">0</div>
<script>
  let n = 0;
  window.__timer = setInterval(() => {
    n++;
    const el = document.getElementById('c');
    el.textContent = String(n);
    document.body.style.background = n % 2 ? '#fff' : '#ddd';
  }, 100);
</script></body>`;

describe.skipIf(!CHROME || IS_ROOT)('origin, frames and network (real Chrome)', () => {
  let server: Server;
  let origin = '';
  let dataDir = '';
  let manager: SandboxManager;
  let screencasts: ScreencastManager;
  let sb: BrowserSandbox;
  const diagLines: Record<string, unknown>[] = [];
  const consoleLines: string[] = [];
  const redirectHits: string[] = [];
  let restoreSink: () => void = () => undefined;
  const WS = 'origin_test';

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = req.url ?? '/';
      const m = /^\/r\/(\d+)$/.exec(url);
      if (m) {
        redirectHits.push(url);
        const n = Number(m[1]);
        res.statusCode = 302;
        res.setHeader('location', n > 1 ? `/r/${n - 1}` : '/final');
        res.end();
        return;
      }
      res.setHeader('content-type', 'text/html');
      if (url === '/counter') {
        res.end(COUNTER_PAGE);
        return;
      }
      res.end(`<!doctype html><title>${url}</title><body>page ${url}</body>`);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    dataDir = mkdtempSync(join(tmpdir(), 'pmh-origin-'));

    restoreSink = setDiagSink((line) => {
      try {
        diagLines.push(JSON.parse(line) as Record<string, unknown>);
      } catch {
        /* non-JSON line */
      }
    });
    const origLog = console.log.bind(console);
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => {
      consoleLines.push(a.map(String).join(' '));
      origLog(...a);
    });

    manager = new SandboxManager({ headed: true, dataDir, browserPath: CHROME, disableXvfb: true });
    screencasts = new ScreencastManager();
    sb = await manager.getOrCreate(WS as never);
  }, 60_000);

  afterAll(async () => {
    await screencasts?.dispose();
    await manager?.dispose();
    restoreSink();
    vi.restoreAllMocks();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('target page runs in its own top-level origin, not inside an iframe (Req 6.1, 6.2, 6.3)', async () => {
    const page = sb.getPage()!;
    await page.goto(`${origin}/home`, { waitUntil: 'domcontentloaded' });
    const info = (await page.evaluate(
      '({ origin: location.origin, top: window.top === window, frames: window.frames.length })',
    )) as { origin: string; top: boolean; frames: number };
    expect(info.origin).toBe(origin);
    expect(info.top).toBe(true);
    expect(page.mainFrame().url()).toBe(`${origin}/home`);
    expect(page.frames()).toHaveLength(1);
  }, 30_000);

  it('screencast delivers >= 5 fps for a changing page and a frame within 500 ms of a change (Req 9.1)', async () => {
    const page = sb.getPage()!;
    await page.goto(`${origin}/counter`, { waitUntil: 'load' });
    const frames: number[] = [];
    await screencasts.open(WS as never, sb, () => frames.push(Date.now()));
    try {
      // Let the stream settle, then measure over a 2 s window.
      await sleep(500);
      const start = Date.now();
      await sleep(2000);
      const end = Date.now();
      const inWindow = frames.filter((t) => t >= start && t <= end).length;
      const fps = inWindow / ((end - start) / 1000);
      console.info(
        `[origin.integration] screencast: ${inWindow} frames in ${end - start} ms = ${fps.toFixed(1)} fps`,
      );
      expect(fps).toBeGreaterThanOrEqual(5);

      // Stop the counter so the page is static, then make one change and time
      // the first frame that arrives after it.
      await page.evaluate('clearInterval(window.__timer)');
      await sleep(700);
      const t0 = Date.now();
      await page.evaluate(
        "document.body.style.background = '#c00'; document.getElementById('c').textContent = 'changed'",
      );
      const ok = await waitFor(() => frames.some((t) => t >= t0), 3000);
      const first = frames.find((t) => t >= t0);
      const latency = first === undefined ? Infinity : first - t0;
      console.info(`[origin.integration] first frame after change: ${latency} ms`);
      expect(ok).toBe(true);
      expect(latency).toBeLessThanOrEqual(500);
    } finally {
      await screencasts.close(WS as never);
    }
  }, 30_000);

  it('session logs 0 interception routes (Req 9.5, 9.6)', async () => {
    expect(await waitFor(() => diagLines.some((l) => l.event === 'interception-routes'))).toBe(
      true,
    );
    const entries = diagLines.filter(
      (l) => l.event === 'interception-routes' && l.workspaceId === WS,
    );
    expect(entries.length).toBeGreaterThan(0);
    for (const e of entries) expect(e.registeredRoutes).toBe(0);
    expect(diagLines.some((l) => l.event === 'interception-route-registered')).toBe(false);
  }, 30_000);

  it(`follows a ${REDIRECT_HOPS}-hop redirect chain to the final URL (Req 9.1, 9.5)`, async () => {
    redirectHits.length = 0;
    const page = sb.getPage()!;
    const resp = await page.goto(`${origin}/r/${REDIRECTS}`, { waitUntil: 'domcontentloaded' });
    expect(page.url()).toBe(`${origin}/final`);
    expect(resp?.status()).toBe(200);
    expect(redirectHits).toHaveLength(REDIRECTS);
    expect(redirectHits[0]).toBe(`/r/${REDIRECTS}`);
    expect(redirectHits.at(-1)).toBe('/r/1');
  }, 30_000);

  it('cookie, localStorage and sessionStorage written by the page are readable on the next read (Req 9.5)', async () => {
    const page = sb.getPage()!;
    await page.goto(`${origin}/store`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(`(() => {
      document.cookie = 'pmh_c=cookie1; path=/; max-age=3600';
      localStorage.setItem('pmh_l', 'local1');
      sessionStorage.setItem('pmh_s', 'session1');
    })()`);
    await page.reload({ waitUntil: 'domcontentloaded' });
    const read = (await page.evaluate(
      "({ cookie: document.cookie, local: localStorage.getItem('pmh_l'), session: sessionStorage.getItem('pmh_s') })",
    )) as { cookie: string; local: string | null; session: string | null };
    expect(read.cookie).toContain('pmh_c=cookie1');
    expect(read.local).toBe('local1');
    expect(read.session).toBe('session1');
  }, 30_000);

  it('smoke: launched with chromiumSandbox: true and a non-root UID (Req 10.1, 10.3)', async () => {
    const launchLine = consoleLines.find((l) => l.includes(`launching profile ${WS}:`));
    expect(launchLine).toBeDefined();
    expect(launchLine).toContain('chromiumSandbox=true');

    expect(
      await waitFor(() =>
        diagLines.some((l) => l.event === 'session-start' && l.workspaceId === WS),
      ),
    ).toBe(true);
    const start = diagLines.find((l) => l.event === 'session-start' && l.workspaceId === WS)!;
    expect(String(start.chromiumSandbox)).toMatch(/^enabled/);
    expect(String(start.launchArgs ?? '')).not.toContain('--no-sandbox');

    const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
    if (uid === 0) {
      console.warn('[origin.integration] running as root: skipping the non-zero UID assertion');
      return;
    }
    expect(uid).toBeDefined();
    expect(uid).not.toBe(0);
    expect(start.uid).toBe(uid);
  }, 30_000);
});
