import type { Browser, BrowserContext, Page } from 'playwright';
import type { ServiceId, SessionId } from '@pmh/core';
import type {
  PendingHandoff,
  SandboxAction,
  SandboxActionResult,
  SandboxSnapshot,
} from './types.js';

let sessionCounter = 0;
function newSessionId(service: ServiceId): SessionId {
  sessionCounter += 1;
  return `sess_${service}_${Date.now()}_${sessionCounter}`;
}

/**
 * One ISOLATED browser session for a single service.
 *
 * Isolation: each sandbox owns its own Playwright BrowserContext — an
 * independent cookie jar + localStorage. Credentials never cross between
 * services (design §2). The context is created either fresh or by restoring a
 * saved storageState snapshot (resume-after-pause).
 *
 * The sandbox only performs platform-allowed, NON-SECRET actions. It never
 * types a secret; secret steps are handed to the human in the visible browser.
 */
export class BrowserSandbox {
  readonly sessionId: SessionId;
  private context: BrowserContext | null = null;
  private page: Page | null = null;

  constructor(
    private readonly browser: Browser,
    readonly service: ServiceId,
    sessionId?: SessionId,
  ) {
    this.sessionId = sessionId ?? newSessionId(service);
  }

  /** Open a fresh isolated context, or restore one from a saved snapshot. */
  async open(restoreFrom?: SandboxSnapshot): Promise<void> {
    if (this.context) return;
    this.context = await this.browser.newContext(
      restoreFrom?.storageState
        ? { storageState: restoreFrom.storageState as never }
        : {},
    );
    this.page = await this.context.newPage();
    if (restoreFrom?.lastUrl) {
      // Re-navigate so the user resumes on the same page (best effort).
      try {
        await this.page.goto(restoreFrom.lastUrl, { waitUntil: 'domcontentloaded' });
      } catch {
        // Ignore navigation failure on resume; the task loop will re-drive.
      }
    }
  }

  /** The live page (for the screencast/input proxy). Null until opened. */
  getPage(): Page | null {
    return this.page;
  }

  /** The browser context (for creating a CDP session). Null until opened. */
  getContext(): BrowserContext | null {
    return this.context;
  }

  private requirePage(): Page {
    if (!this.page) throw new Error(`sandbox ${this.service} not opened`);
    return this.page;
  }

  /** Perform a single non-secret action. */
  async run(action: SandboxAction): Promise<SandboxActionResult> {
    const page = this.requirePage();
    try {
      switch (action.kind) {
        case 'navigate':
          await page.goto(action.url, { waitUntil: 'domcontentloaded' });
          break;
        case 'fillNonSecret':
          await page.fill(action.field.selector, action.field.value);
          break;
        case 'click':
          await page.click(action.selector);
          break;
        case 'waitFor':
          await page.waitForSelector(action.selector, { timeout: action.timeoutMs ?? 10_000 });
          break;
      }
      return { ok: true, url: page.url() };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e), url: page.url() };
    }
  }

  /** True when a selector is currently present (used by handoff detectors). */
  async hasSelector(selector: string): Promise<boolean> {
    const page = this.requirePage();
    try {
      return (await page.locator(selector).count()) > 0;
    } catch {
      return false;
    }
  }

  /** URLs of all frames (used to detect CAPTCHA iframes, etc.). */
  async frameUrls(): Promise<string[]> {
    const page = this.requirePage();
    return page.frames().map((f) => f.url());
  }

  currentUrl(): string {
    return this.page?.url() ?? 'about:blank';
  }

  /**
   * Hand control to the user: bring the window to the front and (best effort)
   * highlight the pending region. The sandbox then stops acting; the caller
   * awaits an explicit "I'm done" or a continuation detector.
   */
  async handToUser(handoff: PendingHandoff): Promise<void> {
    const page = this.requirePage();
    try {
      await page.bringToFront();
      if (handoff.highlightSelector) {
        await page
          .locator(handoff.highlightSelector)
          .first()
          .evaluate((el: unknown) => {
            const node = el as {
              style: { outline: string; outlineOffset: string };
              scrollIntoView: (o: { block: string }) => void;
            };
            node.style.outline = '3px solid #ff7518';
            node.style.outlineOffset = '2px';
            node.scrollIntoView({ block: 'center' });
          })
          .catch(() => undefined);
      }
    } catch {
      // bringToFront can fail on some platforms; non-fatal.
    }
  }

  /** Serializable snapshot (storageState + last URL) for resume-after-pause. */
  async snapshot(): Promise<SandboxSnapshot> {
    if (!this.context) throw new Error(`sandbox ${this.service} not opened`);
    const storageState = await this.context.storageState();
    return {
      sessionId: this.sessionId,
      service: this.service,
      storageState,
      lastUrl: this.currentUrl(),
    };
  }

  async close(): Promise<void> {
    await this.context?.close().catch(() => undefined);
    this.context = null;
    this.page = null;
  }
}
