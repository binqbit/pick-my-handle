/**
 * Reconnect / Restore integration check (task 12.2, Req 2.2, 2.3, 2.4, 2.7, 2.8).
 *
 * Uses REAL playwright and a real Chrome (launchPersistentContext through
 * SandboxManager on a temp dataDir) plus a local HTTP server. Headless mode is
 * forced with `disableXvfb`. Skipped when no Chrome is found. The only fake is
 * the Egress echo endpoint (`egressFetch`), so the test never leaves the host.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { RESTORE_WARNING, SandboxManager, type SandboxSessionEvent } from './manager.js';
import { ProfileLockRegistry } from './profileLock.js';
import { ScreencastManager } from './screencast.js';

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
const WS = 'ws-reconnect-it';
const FIXED_IP = '203.0.113.77';

describe.skipIf(!CHROME)('SandboxManager Reconnect/Restore (real Chrome)', () => {
  let server: Server;
  let baseUrl = '';
  let dataDir = '';
  let manager: SandboxManager | null = null;
  let screencasts: ScreencastManager | null = null;

  beforeAll(async () => {
    server = createServer((req, res) => {
      res.setHeader('content-type', 'text/html');
      res.end(`<!doctype html><title>page ${req.url}</title><body>${req.url}</body>`);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    dataDir = mkdtempSync(join(tmpdir(), 'pmh-reconnect-it-'));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    await screencasts?.dispose();
    screencasts = null;
    await manager?.dispose();
    manager = null;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(dataDir, { recursive: true, force: true });
  });

  const urls = (pages: Page[]) => pages.map((p) => p.url());

  it('a dropped Stream_Connection reconnects to the same session; a Chrome exit restores from the profile', async () => {
    let egressCalls = 0;
    const egressFetch = (async () => {
      egressCalls++;
      return new Response(JSON.stringify({ ip: FIXED_IP }), { status: 200 });
    }) as unknown as typeof fetch;
    const m = (manager = new SandboxManager({
      headed: true,
      dataDir,
      browserPath: CHROME,
      disableXvfb: true,
      profileLocks: new ProfileLockRegistry(),
      egressFetch,
      egressOptions: { timeoutMs: 2000, retries: 0 },
    }));
    const events: SandboxSessionEvent[] = [];
    m.onSessionEvent((e) => events.push(e));

    // First launch: fresh profile, no 'restored' notification.
    const first = await m.reconnectOrRestore(WS);
    expect(first.kind).toBe('restore');
    expect(events.filter((e) => e.kind === 'restored')).toEqual([]);
    const sb = first.sandbox;
    const ctx = sb.getContext()!;
    const profileDir = m.profileDir(WS);
    expect(existsSync(profileDir)).toBe(true);

    // Three tabs on distinct URLs; the sandbox page is the active tab.
    const active = sb.getPage()!;
    await active.goto(`${baseUrl}/a`, { waitUntil: 'domcontentloaded' });
    for (const path of ['/b', '/c']) {
      const p = await ctx.newPage();
      await p.goto(`${baseUrl}${path}`, { waitUntil: 'domcontentloaded' });
    }
    await active.bringToFront();
    const tabsBefore = urls(ctx.pages());
    expect(tabsBefore).toEqual([`${baseUrl}/a`, `${baseUrl}/b`, `${baseUrl}/c`]);

    // Session state: a persistent cookie and a localStorage entry.
    await active.evaluate(`(() => {
      document.cookie = 'pmh_it=kept; max-age=3600; path=/';
      localStorage.setItem('pmh_ls', 'kept');
    })()`);

    await m.settleBackgroundChecks();
    const ipBefore = m.egressIp(WS);
    expect(ipBefore).toBe(FIXED_IP);

    // Stream_Connection opens and then drops (UI closed / WS broke).
    screencasts = new ScreencastManager();
    await screencasts.open(WS as never, sb, () => undefined);
    await screencasts.close(WS as never);

    // Reconnect: same sandbox, same tabs/order/URLs, same active tab, same profile.
    const callsBeforeReconnect = egressCalls;
    const re = await m.reconnectOrRestore(WS);
    expect(re.kind).toBe('reconnect');
    expect(re.sandbox).toBe(sb);
    expect(re.sandbox.getContext()).toBe(ctx);
    expect(urls(ctx.pages())).toEqual(tabsBefore);
    expect(re.sandbox.getPage()).toBe(active);
    expect(await active.evaluate('document.visibilityState')).toBe('visible');
    expect(m.profileDir(WS)).toBe(profileDir);
    expect(events.some((e) => e.kind === 'reconnected' && e.workspaceId === WS)).toBe(true);
    expect(events.some((e) => e.kind === 'restored')).toBe(false);
    expect(await active.evaluate('document.cookie')).toContain('pmh_it=kept');
    expect(await active.evaluate("localStorage.getItem('pmh_ls')")).toBe('kept');

    // Egress_IP unchanged across the Reconnect (and it was re-checked).
    await m.settleBackgroundChecks();
    expect(egressCalls).toBeGreaterThan(callsBeforeReconnect);
    expect(m.egressIp(WS)).toBe(ipBefore);
    expect(events.some((e) => e.kind === 'egress-changed')).toBe(false);

    // Chrome exits: the context closes underneath the sandbox.
    await ctx.close();
    expect(m.has(WS)).toBe(false);

    // Restore: new Chrome on the same profile, UI warned, cookie survived.
    const restored = await m.reconnectOrRestore(WS);
    expect(restored.kind).toBe('restore');
    expect(restored.sandbox).not.toBe(sb);
    expect(m.profileDir(WS)).toBe(profileDir);
    const restoredEvents = events.filter((e) => e.kind === 'restored');
    expect(restoredEvents).toEqual([
      { kind: 'restored', workspaceId: WS, message: RESTORE_WARNING },
    ]);

    const cookies = await restored.sandbox.getContext()!.cookies(baseUrl);
    expect(cookies.find((c) => c.name === 'pmh_it')?.value).toBe('kept');
    const page = restored.sandbox.getPage()!;
    await page.goto(`${baseUrl}/a`, { waitUntil: 'domcontentloaded' });
    expect(await page.evaluate('document.cookie')).toContain('pmh_it=kept');
    expect(await page.evaluate("localStorage.getItem('pmh_ls')")).toBe('kept');

    await m.settleBackgroundChecks();
    expect(m.egressIp(WS)).toBe(ipBefore);
  }, 90_000);
});
