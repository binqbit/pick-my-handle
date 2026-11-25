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

  /**
   * Best-effort fill of NON-SECRET signup fields the agent already knows, using
   * generic selectors. Only fills empty, visible, non-password/non-OTP inputs.
   * Returns the labels of fields it filled (for the trace / UI).
   *
   * NEVER fills password, one-time-code, or payment fields — those remain for
   * the human (design Property 9).
   */
  async autofillNonSecret(values: Array<{ selectors: string[]; value: string; label: string }>): Promise<string[]> {
    const page = this.requirePage();
    const filled: string[] = [];
    for (const field of values) {
      if (!field.value) continue;
      for (const sel of field.selectors) {
        try {
          const loc = page.locator(sel).first();
          if ((await loc.count()) === 0) continue;
          if (!(await loc.isVisible().catch(() => false))) continue;
          if (!(await loc.isEditable().catch(() => false))) continue;
          // Safety: never type into a password / OTP field.
          const type = (await loc.getAttribute('type').catch(() => '')) ?? '';
          const name = ((await loc.getAttribute('name').catch(() => '')) ?? '').toLowerCase();
          const auto = ((await loc.getAttribute('autocomplete').catch(() => '')) ?? '').toLowerCase();
          if (type === 'password' || auto.includes('one-time-code') || /otp|code|password|cvc|card/.test(name)) {
            continue;
          }
          const existing = (await loc.inputValue().catch(() => '')) || '';
          if (existing.trim()) continue; // don't overwrite what's there
          await loc.fill(field.value);
          filled.push(field.label);
          break; // this field done; next
        } catch {
          // try the next selector
        }
      }
    }
    return filled;
  }

  /**
   * Try to advance the form by clicking a primary Next / Continue / Sign up /
   * Submit control. Returns true if it clicked something. Avoids destructive or
   * clearly-wrong buttons (cancel/back/login-with-provider).
   */
  async clickNext(): Promise<boolean> {
    const page = this.requirePage();
    const candidates = [
      "button[type='submit']:visible",
      "input[type='submit']:visible",
      "button:has-text('Continue'):visible",
      "button:has-text('Next'):visible",
      "button:has-text('Sign up'):visible",
      "button:has-text('Create'):visible",
      "button:has-text('Agree'):visible",
      "[role='button']:has-text('Continue'):visible",
      "[role='button']:has-text('Next'):visible",
    ];
    for (const sel of candidates) {
      try {
        const loc = page.locator(sel).first();
        if ((await loc.count()) === 0) continue;
        if (!(await loc.isEnabled().catch(() => false))) continue;
        const label = ((await loc.innerText().catch(() => '')) || '').toLowerCase();
        if (/cancel|back|log ?in|sign ?in|google|apple|facebook|github|forgot/.test(label)) continue;
        await loc.click({ timeout: 4000 });
        await page.waitForLoadState('domcontentloaded', { timeout: 6000 }).catch(() => undefined);
        return true;
      } catch {
        // try the next candidate
      }
    }
    return false;
  }

  /** Count of empty, visible, editable NON-secret inputs still on the page. */
  async pendingNonSecretInputs(): Promise<number> {
    const page = this.requirePage();
    try {
      // Runs in the browser; use a local global ref so the Node tsconfig
      // (no DOM lib) doesn't complain about `document`/HTMLInputElement.
      return await page.evaluate(() => {
        const doc = (globalThis as { document?: unknown }).document as {
          querySelectorAll: (s: string) => ArrayLike<{
            getAttribute: (a: string) => string | null;
            getBoundingClientRect: () => { width: number; height: number };
            value: string;
          }>;
        };
        const inputs = Array.from(doc.querySelectorAll('input, textarea'));
        let n = 0;
        for (const el of inputs) {
          const type = (el.getAttribute('type') || 'text').toLowerCase();
          const name = (el.getAttribute('name') || '').toLowerCase();
          const auto = (el.getAttribute('autocomplete') || '').toLowerCase();
          if (type === 'password' || type === 'hidden' || auto.includes('one-time-code')) continue;
          if (/otp|code|password|cvc|card/.test(name)) continue;
          const rect = el.getBoundingClientRect();
          const visible = rect.width > 0 && rect.height > 0;
          if (visible && !el.value) n++;
        }
        return n;
      });
    } catch {
      return 0;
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
