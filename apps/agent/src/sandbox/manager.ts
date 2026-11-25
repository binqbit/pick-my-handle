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
 * Isolation guarantee: at most ONE sandbox (one BrowserContext) per service id,
 * so sessions never share cookies/credentials across services (design §2). The
 * browser is launched lazily on first use so the demo/mock path pays nothing.
 */
export class SandboxManager {
  private browser: Browser | null = null;
  private readonly sandboxes = new Map<ServiceId, BrowserSandbox>();

  constructor(private readonly opts: SandboxManagerOptions) {}

  private async ensureBrowser(): Promise<Browser> {
    if (this.browser) return this.browser;
    this.browser = await chromium.launch({
      headless: !this.opts.headed,
      ...(this.opts.browserPath ? { executablePath: this.opts.browserPath } : {}),
      // Reduce automation fingerprints that sites (Google) use to block bots.
      args: [
        '--disable-blink-features=AutomationControlled',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-infobars',
        '--start-maximized',
        '--disable-features=IsolateOrigins,site-per-process',
      ],
      ignoreDefaultArgs: ['--enable-automation'],
    });
    return this.browser;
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

  /** Tear everything down (closes the browser). */
  async dispose(): Promise<void> {
    for (const sb of this.sandboxes.values()) await sb.close();
    this.sandboxes.clear();
    await this.browser?.close().catch(() => undefined);
    this.browser = null;
  }
}
