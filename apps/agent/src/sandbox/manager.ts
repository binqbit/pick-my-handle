import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser } from 'playwright';
import type { ServiceId } from '@pmh/core';
import { BrowserSandbox } from './browserSandbox.js';
import type { SandboxSnapshot } from './types.js';

export interface SandboxManagerOptions {
  headed: boolean;
  dataDir: string;
  /** Optional system browser executable path (overrides bundled Chromium). */
  browserPath?: string | null;
}

/**
 * Owns the single Playwright Browser and the set of per-service sandboxes.
 *
 * Anti-detection: the browser is launched HEADED so sites see a real engine
 * (the UA is real "Chrome/N", not "HeadlessChrome", and WebGL reports a real GPU
 * instead of SwiftShader — the two biggest automation tells). When there's no
 * usable display (DISPLAY unset), we start a virtual X server (Xvfb) so headed
 * Chrome still runs on a server with no monitor. The live view is streamed to
 * the app via CDP regardless.
 *
 * Isolation guarantee: at most ONE sandbox (one BrowserContext) per service id,
 * so sessions never share cookies/credentials across services (design §2).
 */
export class SandboxManager {
  private browser: Browser | null = null;
  private readonly sandboxes = new Map<ServiceId, BrowserSandbox>();
  private xvfb: ChildProcess | null = null;
  private display: string | null = null;

  constructor(private readonly opts: SandboxManagerOptions) {}

  /**
   * Ensure there's a DISPLAY for headed Chrome. If one is already set (a real
   * desktop / X session), reuse it. Otherwise start Xvfb on a private display so
   * headed Chrome runs on a headless box without a monitor.
   */
  private async ensureDisplay(): Promise<string | undefined> {
    if (this.display) return this.display;
    // Prefer a PRIVATE virtual display (Xvfb) so headed Chrome doesn't pop up
    // windows on the user's real screen (the app streams the view anyway). Set
    // AGENT_USE_REAL_DISPLAY=true to use the actual desktop ($DISPLAY) instead.
    if (process.env.AGENT_USE_REAL_DISPLAY === 'true' && process.env.DISPLAY) {
      return process.env.DISPLAY;
    }

    const xvfbBin = ['/run/current-system/sw/bin/Xvfb', '/usr/bin/Xvfb', 'Xvfb'].find(
      (p) => p === 'Xvfb' || existsSync(p),
    );
    // No Xvfb: use the real display if present, else fall back to headless.
    if (!xvfbBin) return process.env.DISPLAY || undefined;

    const disp = `:${99 + Math.floor(Math.random() * 400)}`;
    this.xvfb = spawn(xvfbBin, [disp, '-screen', '0', '1280x800x24', '-nolisten', 'tcp'], {
      stdio: 'ignore',
      detached: false,
    });
    // Give Xvfb a moment to come up.
    await new Promise((r) => setTimeout(r, 700));
    this.display = disp;
    return disp;
  }

  private async ensureBrowser(): Promise<Browser> {
    if (this.browser) return this.browser;

    // Prefer HEADED for a realistic fingerprint; find/start a display for it.
    const display = await this.ensureDisplay();
    const headless = !display && !this.opts.headed ? true : !display ? !this.opts.headed : false;

    this.browser = await chromium.launch({
      headless,
      ...(this.opts.browserPath ? { executablePath: this.opts.browserPath } : {}),
      ...(display ? { env: { ...process.env, DISPLAY: display } } : {}),
      // Reduce automation fingerprints used to block bots.
      args: [
        '--disable-blink-features=AutomationControlled',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-infobars',
        '--disable-features=IsolateOrigins,site-per-process',
        '--window-size=1280,800',
      ],
      ignoreDefaultArgs: ['--enable-automation'],
    });
    return this.browser;
  }

  /** The user-data dir root for persistent per-service profiles. */
  private profileRoot(): string {
    return resolve(this.opts.dataDir, 'profiles');
  }

  /** Get (or lazily create) the single sandbox for a service. */
  async getOrCreate(service: ServiceId, restoreFrom?: SandboxSnapshot): Promise<BrowserSandbox> {
    const existing = this.sandboxes.get(service);
    if (existing) return existing;

    const browser = await this.ensureBrowser();
    const sandbox = new BrowserSandbox(browser, service, restoreFrom?.sessionId);
    await sandbox.open(restoreFrom);
    this.sandboxes.set(service, sandbox);
    return sandbox;
  }

  has(service: ServiceId): boolean {
    return this.sandboxes.has(service);
  }

  /** The shared Browser (launching it if needed) — e.g. for a code-reader tab. */
  async browserInstance(): Promise<Browser> {
    return this.ensureBrowser();
  }

  /** The existing sandbox for a service, if any (no creation). */
  get(service: ServiceId): BrowserSandbox | undefined {
    return this.sandboxes.get(service);
  }

  /** Close and forget one service's sandbox. */
  async closeSandbox(service: ServiceId): Promise<void> {
    const sb = this.sandboxes.get(service);
    if (!sb) return;
    await sb.close();
    this.sandboxes.delete(service);
  }

  /** Tear everything down (closes the browser and any Xvfb we started). */
  async dispose(): Promise<void> {
    for (const sb of this.sandboxes.values()) await sb.close();
    this.sandboxes.clear();
    await this.browser?.close().catch(() => undefined);
    this.browser = null;
    if (this.xvfb) {
      this.xvfb.kill('SIGTERM');
      this.xvfb = null;
    }
  }
}
