import type { Browser, BrowserContext, Page } from 'playwright';
import type { HumanReason, ServiceId, SessionId } from '@pmh/core';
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

/** One interactable element the LLM planner can reason about and target. */
export interface Interactable {
  /** Stable handle (data-pmh-ref) used to target the element in an action. */
  ref: string;
  kind: 'input' | 'textarea' | 'select' | 'button';
  /** Best human-readable label (aria-label / placeholder / name / text). */
  label: string;
  inputType?: string;
  value?: string;
  /** For <select>: the visible option texts. */
  options?: string[];
  isPassword?: boolean;
  isOtp?: boolean;
  disabled?: boolean;
}

export interface InteractableSnapshot {
  url: string;
  title: string;
  items: Interactable[];
}

/** A single action the planner wants to perform on the page. */
export interface FormActionCmd {
  kind: 'fill' | 'select' | 'click' | 'scroll';
  /** Target element ref (required for fill/select/click). */
  ref?: string;
  /** Value for fill/select. */
  value?: string;
  /** Scroll delta in px (scroll only; default 600). */
  dy?: number;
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
    // Realistic, consistent browser fingerprint so signup sites (Google) don't
    // flag the session as automated. A real Chrome UA + locale/timezone/viewport.
    this.context = await this.browser.newContext({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      locale: 'en-US',
      timezoneId: 'America/New_York',
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1,
      ...(restoreFrom?.storageState ? { storageState: restoreFrom.storageState as never } : {}),
    });

    // Strip the common headless/automation fingerprints BEFORE any page script
    // runs, so anti-bot checks (GitHub/Google) don't flag us. Covers:
    // navigator.webdriver, languages, a real chrome object, non-empty plugins/
    // mimeTypes, permissions.query, hardwareConcurrency/deviceMemory, and the
    // WebGL vendor/renderer (headless reports SwiftShader → an instant tell).
    await this.context.addInitScript(() => {
      const w = globalThis as unknown as Record<string, unknown>;
      const nav = (w.navigator as object) ?? {};
      const def = (obj: object, prop: string, get: () => unknown) => {
        try {
          Object.defineProperty(obj, prop, { get, configurable: true });
        } catch {
          /* some props can't be redefined; ignore */
        }
      };

      def(nav, 'webdriver', () => undefined);
      def(nav, 'languages', () => ['en-US', 'en']);
      def(nav, 'hardwareConcurrency', () => 8);
      def(nav, 'deviceMemory', () => 8);

      // Non-empty plugins + mimeTypes (headless has none → a classic bot tell).
      const fakePlugins = [
        { name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer' },
        { name: 'Chromium PDF Plugin', filename: 'internal-pdf-viewer' },
        { name: 'PDF Viewer', filename: 'internal-pdf-viewer' },
      ];
      def(nav, 'plugins', () => {
        const arr = fakePlugins.slice() as unknown as { length: number };
        arr.length = fakePlugins.length;
        return arr;
      });
      def(nav, 'mimeTypes', () => {
        const arr = [{ type: 'application/pdf' }] as unknown as { length: number };
        arr.length = 1;
        return arr;
      });

      // A realistic window.chrome object (headless lacks it).
      if (!w.chrome) w.chrome = { runtime: {}, app: {}, csi: () => undefined, loadTimes: () => undefined };

      // permissions.query should not throw / report 'denied' for notifications.
      const perms = (nav as { permissions?: { query?: (d: { name: string }) => Promise<unknown> } }).permissions;
      if (perms && perms.query) {
        const orig = perms.query.bind(perms);
        perms.query = (d: { name: string }) =>
          d.name === 'notifications'
            ? Promise.resolve({ state: 'default', onchange: null })
            : orig(d);
      }

      // Spoof the WebGL vendor/renderer (SwiftShader == headless giveaway).
      const patchGL = (proto: { getParameter?: (p: number) => unknown } | undefined) => {
        if (!proto?.getParameter) return;
        const orig = proto.getParameter;
        proto.getParameter = function (p: number) {
          if (p === 37445) return 'Intel Inc.'; // UNMASKED_VENDOR_WEBGL
          if (p === 37446) return 'Intel Iris OpenGL Engine'; // UNMASKED_RENDERER_WEBGL
          return orig.call(this, p);
        };
      };
      patchGL((w.WebGLRenderingContext as { prototype?: { getParameter?: (p: number) => unknown } })?.prototype);
      patchGL((w.WebGL2RenderingContext as { prototype?: { getParameter?: (p: number) => unknown } })?.prototype);
    });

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

  /**
   * Wait until the page is genuinely usable: settled load state AND some real
   * content/inputs present. If it stays blank, reload once and wait again.
   * Prevents false "needs user" handoffs caused by a still-loading page.
   */
  async waitReady(timeoutMs = 12_000): Promise<boolean> {
    const page = this.requirePage();
    const settle = async () => {
      await page.waitForLoadState('domcontentloaded', { timeout: timeoutMs }).catch(() => undefined);
      // Consider "ready" when there's visible text or any form control.
      try {
        await page.waitForFunction(
          () => {
            const d = (globalThis as { document?: { body?: { innerText?: string }; querySelector?: (s: string) => unknown } }).document;
            if (!d?.body) return false;
            const hasText = ((d.body.innerText as string) || '').trim().length > 20;
            const hasControl = !!d.querySelector?.('input, button, select, textarea, a');
            return hasText || hasControl;
          },
          { timeout: timeoutMs },
        );
        return true;
      } catch {
        return false;
      }
    };

    if (await settle()) return true;
    // Blank/stuck — reload once and try again.
    try {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: timeoutMs });
    } catch {
      /* ignore */
    }
    return settle();
  }

  /**
   * Fill a date of birth across the common shapes:
   *  - a single <input type="date"> (ISO),
   *  - three selects (year/month/day) or inputs,
   *  - segmented day/month/year fields.
   * Returns true if it set a date anywhere.
   */
  async fillDateOfBirth(iso: string): Promise<boolean> {
    const page = this.requirePage();
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    if (!m) return false;
    const [, yyyy, mm, dd] = m as unknown as [string, string, string, string];
    const day = String(Number(dd));
    const month = String(Number(mm));

    // 1) native date input
    try {
      const d = page.locator("input[type='date']").first();
      if ((await d.count()) > 0 && (await d.isVisible().catch(() => false))) {
        await d.fill(iso);
        return true;
      }
    } catch { /* continue */ }

    // 2) select dropdowns (year/month/day) by common name/id hints
    const trySelect = async (hints: string[], values: string[]): Promise<boolean> => {
      for (const h of hints) {
        const sel = page.locator(`select[name*='${h}' i], select[id*='${h}' i], select[aria-label*='${h}' i]`).first();
        if ((await sel.count()) === 0) continue;
        for (const v of values) {
          try {
            await sel.selectOption(v, { timeout: 1500 });
            return true;
          } catch { /* try next value form */ }
        }
      }
      return false;
    };
    const monthNames = ['January','February','March','April','May','June','July','August','September','October','November','December'];
    const monthName = monthNames[Number(mm) - 1] ?? month;
    const y = await trySelect(['year', 'yyyy', 'birth_year', 'dob_year'], [yyyy]);
    const mo = await trySelect(['month', 'mm', 'birth_month', 'dob_month'], [month, mm, monthName]);
    const da = await trySelect(['day', 'dd', 'birth_day', 'dob_day'], [day, dd]);
    if (y || mo || da) return true;

    // 3) segmented/plain inputs by hint
    const tryInput = async (hints: string[], value: string): Promise<boolean> => {
      for (const h of hints) {
        const inp = page.locator(`input[name*='${h}' i], input[id*='${h}' i], input[aria-label*='${h}' i], input[placeholder*='${h}' i]`).first();
        if ((await inp.count()) === 0) continue;
        if (!(await inp.isVisible().catch(() => false))) continue;
        try { await inp.fill(value); return true; } catch { /* next */ }
      }
      return false;
    };
    const yi = await tryInput(['year', 'yyyy'], yyyy);
    const mi = await tryInput(['month', 'mm'], mm);
    const di = await tryInput(['day', 'dd'], dd);
    return yi || mi || di;
  }

  /**
   * Fill the agent-generated password into password / confirm-password fields.
   * This is the ONE secret the agent is allowed to type, because it generated
   * it (the user never pre-enters a password). The value flows to export so the
   * user can save it. Returns true if it set a password field.
   *
   * Explicitly skips one-time-code / OTP fields — those remain for the human.
   */
  async fillGeneratedPassword(password: string): Promise<boolean> {
    const page = this.requirePage();
    let set = false;
    try {
      const fields = page.locator("input[type='password']");
      const count = await fields.count();
      for (let i = 0; i < count; i++) {
        const loc = fields.nth(i);
        if (!(await loc.isVisible().catch(() => false))) continue;
        if (!(await loc.isEditable().catch(() => false))) continue;
        const auto = ((await loc.getAttribute('autocomplete').catch(() => '')) ?? '').toLowerCase();
        const name = ((await loc.getAttribute('name').catch(() => '')) ?? '').toLowerCase();
        // Never type into a one-time-code field disguised as password.
        if (auto.includes('one-time-code') || /otp|code/.test(name)) continue;
        const existing = (await loc.inputValue().catch(() => '')) || '';
        if (existing.trim()) continue; // don't overwrite
        await loc.fill(password);
        set = true;
      }
    } catch {
      /* ignore */
    }
    return set;
  }

  /**
   * Snapshot every INTERACTABLE element on the page as a flat, indexed list the
   * LLM can reason about: inputs, textareas, selects (with their option texts),
   * and buttons/links that look clickable. Each element gets a stable `ref`
   * (data-pmh-ref) so a later action can target it precisely without brittle
   * CSS. Secrets are flagged (isPassword/isOtp) but still listed so the planner
   * knows they exist.
   */
  async describeInteractables(): Promise<InteractableSnapshot> {
    const page = this.requirePage();
    // NOTE: this callback is serialized and run in the browser. It must NOT use
    // nested named function declarations — the TS/esbuild transform (tsx) would
    // inject a `__name` helper that doesn't exist in the page, throwing
    // "ReferenceError: __name is not defined". Everything is inlined as a single
    // arrow with loops only.
    const raw = await page.evaluate(() => {
      const doc = (globalThis as { document?: unknown }).document as {
        querySelectorAll: (s: string) => ArrayLike<Record<string, unknown>>;
        title?: string;
      };
      const win = globalThis as { location?: { href?: string }; __pmhRefCounter?: number };
      const out: Array<Record<string, unknown>> = [];
      // Persist the ref counter on window so refs stay unique across repeated
      // snapshots (otherwise a reset counter collides with earlier refs).
      let counter = typeof win.__pmhRefCounter === 'number' ? win.__pmhRefCounter : 0;

      const all = Array.from(
        doc.querySelectorAll(
          "input, textarea, select, button, input[type='submit'], [role='button'], [role='combobox'], [role='listbox']",
        ),
      );
      for (const node of all) {
        const el = node as unknown as {
          getAttribute: (a: string) => string | null;
          setAttribute: (a: string, v: string) => void;
          tagName: string;
          getBoundingClientRect: () => { width: number; height: number };
          value?: string;
          options?: ArrayLike<{ text: string }>;
          innerText?: string;
          disabled?: boolean;
          labels?: ArrayLike<{ innerText?: string }>;
        };
        const tagName = el.tagName.toLowerCase();
        const type = (el.getAttribute('type') || tagName).toLowerCase();
        if (type === 'hidden') continue;

        // Visibility: skip tiny/offscreen elements EXCEPT real <select>s, which
        // sites often render 0-size behind a styled overlay (e.g. Google's
        // Month/Gender). Playwright can still operate the real select, so keep it.
        const rect = el.getBoundingClientRect();
        const tooSmall = rect.width <= 2 || rect.height <= 2;
        if (tooSmall && tagName !== 'select') continue;

        // Build the best label inline. Prefer the STABLE attribute label over
        // innerText, because a custom dropdown's innerText grows to include the
        // chosen value after selection (e.g. "Month\nJuly").
        const ariaLabel = el.getAttribute('aria-label') || '';
        const placeholder = el.getAttribute('placeholder') || '';
        let label = ariaLabel || placeholder || el.getAttribute('name') || '' || el.getAttribute('id') || '';
        if (!label && el.labels && el.labels.length) label = el.labels[0]?.innerText || '';
        const innerTextTrim = (el.innerText || '').trim();
        if (!label) label = innerTextTrim.split('\n')[0]?.slice(0, 40) || '';

        const role = (el.getAttribute('role') || '').toLowerCase();
        const hasPopup = (el.getAttribute('aria-haspopup') || '').toLowerCase();
        // A custom dropdown: role=combobox/listbox or aria-haspopup=listbox/menu.
        // Treat it as a SELECT so the planner opens it and chooses an option,
        // rather than treating it as a plain click target.
        const isAriaDropdown =
          role === 'combobox' || role === 'listbox' || hasPopup === 'listbox' || hasPopup === 'menu' || hasPopup === 'true';
        const isField = tagName === 'input' || tagName === 'textarea' || tagName === 'select';
        const kind =
          tagName === 'select' || isAriaDropdown
            ? 'select'
            : tagName === 'textarea'
              ? 'textarea'
              : isField
                ? 'input'
                : 'button';

        // Buttons without any label are useless to the planner.
        if (kind === 'button' && !label) continue;

        // Assign a stable ref (persisted counter avoids cross-snapshot clashes).
        let ref = el.getAttribute('data-pmh-ref');
        if (!ref) {
          ref = 'pmh' + counter;
          counter = counter + 1;
          el.setAttribute('data-pmh-ref', ref);
        }

        const name = (el.getAttribute('name') || '').toLowerCase();
        const auto = (el.getAttribute('autocomplete') || '').toLowerCase();
        const isPassword = type === 'password';
        const isOtp = auto.indexOf('one-time-code') >= 0 || /\botp\b|verif|one.?time/.test(name);
        const options =
          tagName === 'select' && el.options ? Array.from(el.options).map((o) => o.text).filter(Boolean) : null;

        // Current value/selection. For a custom ARIA dropdown (rendered as a
        // button/div) the chosen value usually becomes visible inner text that
        // DIFFERS from the field label — expose it so the planner can tell the
        // field is already set and move on instead of re-selecting.
        let value: string | null = null;
        if (isField) {
          value = el.value || '';
        } else if (isAriaDropdown) {
          // The chosen value is the innerText with the label line(s) removed.
          // "Month\nJuly" (label "Month") => "July". If nothing extra remains,
          // the dropdown is still unset.
          let shown = innerTextTrim;
          const labelLower = label.toLowerCase();
          const lines = shown
            .split('\n')
            .map((s) => s.trim())
            .filter((s) => s && s.toLowerCase() !== labelLower && s.toLowerCase() !== ariaLabel.toLowerCase() && s.toLowerCase() !== placeholder.toLowerCase());
          shown = lines.join(' ');
          value = shown;
        }

        out.push({
          ref,
          kind,
          label,
          inputType: isField ? type : null,
          value,
          options,
          isPassword,
          isOtp,
          disabled: !!el.disabled,
        });
      }

      win.__pmhRefCounter = counter;
      return { url: win.location?.href ?? '', title: doc.title ?? '', items: out };
    });

    // Normalize into the typed shape (drop nulls) on the Node side.
    const items: Interactable[] = raw.items.map((r) => {
      const o = r as {
        ref: string;
        kind: Interactable['kind'];
        label: string;
        inputType: string | null;
        value: string | null;
        options: string[] | null;
        isPassword: boolean;
        isOtp: boolean;
        disabled: boolean;
      };
      return {
        ref: o.ref,
        kind: o.kind,
        label: o.label,
        ...(o.inputType ? { inputType: o.inputType } : {}),
        ...(o.value !== null ? { value: o.value } : {}),
        ...(o.options && o.options.length ? { options: o.options } : {}),
        ...(o.isPassword ? { isPassword: true } : {}),
        ...(o.isOtp ? { isOtp: true } : {}),
        ...(o.disabled ? { disabled: true } : {}),
      };
    });
    return { url: raw.url, title: raw.title, items };
  }

  /** PNG screenshot of the current viewport as base64 (for LLM self-check). */
  async screenshotBase64(): Promise<string> {
    const page = this.requirePage();
    const buf = await page.screenshot({ type: 'jpeg', quality: 60 });
    return buf.toString('base64');
  }

  /**
   * Apply one planner action by element ref (data-pmh-ref). Returns ok + an
   * optional message. Handles native fill, select-by-visible-text (with a click
   * fallback for custom dropdowns), click, and scroll-into-view.
   */
  async applyFormAction(action: FormActionCmd): Promise<{ ok: boolean; message?: string }> {
    const page = this.requirePage();
    try {
      if (action.kind === 'scroll') {
        await page.mouse.wheel(0, action.dy ?? 600);
        return { ok: true };
      }
      const loc = action.ref ? page.locator(`[data-pmh-ref='${action.ref}']`).first() : null;
      if (!loc || (await loc.count()) === 0) return { ok: false, message: `ref ${action.ref} not found` };
      await loc.scrollIntoViewIfNeeded().catch(() => undefined);

      switch (action.kind) {
        case 'fill':
          await this.humanType(loc, action.value ?? '');
          return { ok: true };
        case 'select': {
          const want = (action.value ?? '').trim();
          if (!want) return { ok: false, message: 'empty select value' };

          // 1) Native <select>: try by label, then value, then partial label.
          const tagName = await loc.evaluate((e: unknown) => (e as { tagName: string }).tagName.toLowerCase()).catch(() => '');
          if (tagName === 'select') {
            try {
              await loc.selectOption({ label: want }, { timeout: 1500 });
              return { ok: true };
            } catch { /* try value */ }
            try {
              await loc.selectOption(want, { timeout: 1500 });
              return { ok: true };
            } catch { /* try a contains match on option text */ }
            const matched = await loc
              .evaluate((el: unknown, text: string) => {
                const sel = el as { options: ArrayLike<{ text: string; value: string; selected: boolean }>; };
                const lower = text.toLowerCase();
                for (const o of Array.from(sel.options)) {
                  if (o.text.toLowerCase().indexOf(lower) >= 0) {
                    o.selected = true;
                    return o.value;
                  }
                }
                return null;
              }, want)
              .catch(() => null);
            if (matched) {
              await loc.dispatchEvent('change').catch(() => undefined);
              return { ok: true };
            }
            return { ok: false, message: `no option matching "${want}"` };
          }

          // 2) Custom ARIA dropdown (e.g. Google's Month/Gender). Open it, then
          //    pick the matching option. These widgets keep hidden duplicate
          //    <li role=option> nodes, so a naive ":visible" click can hit a
          //    detached one. We match by ACCESSIBLE NAME and fall back to a
          //    force-click, then to keyboard selection.
          await loc.scrollIntoViewIfNeeded().catch(() => undefined);
          await loc.click({ timeout: 2500 }).catch(() => undefined);
          // Give the popup a moment to render.
          await page.waitForTimeout(250);

          const wantRe = new RegExp(`^\\s*${want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i');
          // (a) Exact accessible-name match via role=option.
          const byRole = page.getByRole('option', { name: wantRe });
          if ((await byRole.count().catch(() => 0)) > 0) {
            const first = byRole.first();
            if (await first.click({ timeout: 1500 }).then(() => true).catch(() => false)) return { ok: true };
            if (await first.click({ timeout: 1500, force: true }).then(() => true).catch(() => false)) return { ok: true };
          }
          // (b) Any option whose text contains the wanted value (visible first).
          const opt = page
            .locator("[role='option'], li[role='option'], [role='menuitem']")
            .filter({ hasText: new RegExp(want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') });
          const oc = await opt.count().catch(() => 0);
          for (let i = 0; i < oc; i++) {
            const o = opt.nth(i);
            if (!(await o.isVisible().catch(() => false))) continue;
            if (await o.click({ timeout: 1500 }).then(() => true).catch(() => false)) return { ok: true };
            if (await o.click({ timeout: 1500, force: true }).then(() => true).catch(() => false)) return { ok: true };
          }
          // (c) Keyboard fallback: type the value and press Enter (many ARIA
          //     comboboxes support type-ahead selection).
          try {
            await loc.focus();
            await page.keyboard.type(want.slice(0, 3));
            await page.keyboard.press('Enter');
            return { ok: true };
          } catch {
            return { ok: false, message: `could not select "${want}"` };
          }
        }
        case 'click':
          // A short "look before you click" pause + hover, like a person.
          await this.humanPause(200, 500);
          await loc.hover({ timeout: 2000 }).catch(() => undefined);
          await this.humanPause(80, 220);
          await loc.click({ timeout: 3000 });
          await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => undefined);
          return { ok: true };
        default:
          return { ok: false, message: 'unknown action' };
      }
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Random pause in [min, max] ms — makes the pacing look human. */
  private async humanPause(min: number, max: number): Promise<void> {
    const ms = Math.floor(min + Math.random() * Math.max(0, max - min));
    await new Promise((r) => setTimeout(r, ms));
  }

  /**
   * Type into a field like a person: focus, clear, then press keys one at a time
   * with small randomized delays (and the odd longer pause), instead of an
   * instant fill() that sites flag as automation.
   */
  private async humanType(loc: import('playwright').Locator, value: string): Promise<void> {
    try {
      await loc.scrollIntoViewIfNeeded().catch(() => undefined);
      await loc.click({ timeout: 2500 }).catch(() => undefined);
      await this.humanPause(60, 160);
      // Clear anything already there.
      await loc.fill('').catch(() => undefined);
      for (const ch of value) {
        await loc.pressSequentially(ch, { delay: 30 + Math.floor(Math.random() * 90) }).catch(async () => {
          await loc.type(ch).catch(() => undefined);
        });
        // Occasional brief "thinking" pause mid-word.
        if (Math.random() < 0.08) await this.humanPause(150, 420);
      }
      await this.humanPause(80, 200);
    } catch {
      // Fall back to a plain fill if anything above fails.
      await loc.fill(value).catch(() => undefined);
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

  /**
   * Detect a visible error / failure page (e.g. Google's "Sorry, we could not
   * create your Google Account", "something went wrong", "try again later").
   * Used so the agent never marks a node "done" on a failure screen.
   */
  async hasErrorState(): Promise<{ error: boolean; message?: string }> {
    const page = this.requirePage();
    try {
      return await page.evaluate(() => {
        const doc = (globalThis as { document?: { body?: { innerText?: string } } }).document;
        const text = (doc?.body?.innerText || '').toLowerCase();
        // Only look at a reasonable amount of text to avoid false positives deep
        // in long legal pages.
        const head = text.slice(0, 1200);
        const patterns = [
          /could not create/,
          /couldn.?t create/,
          /something went wrong/,
          /that didn.?t work/,
          /try again later/,
          /an error (occurred|happened)/,
          /\berror\b.*(account|sign ?up|create)/,
          /(account|sign ?up).*\berror\b/,
          /unable to (create|complete|sign)/,
          /we (couldn.?t|could not|were unable)/,
        ];
        const hit = patterns.find((re) => re.test(head));
        if (!hit) return { error: false };
        // Pull a short human message around the match.
        const m = head.match(hit);
        const idx = m ? head.indexOf(m[0]) : 0;
        const snippet = head.slice(Math.max(0, idx - 10), idx + 80).replace(/\s+/g, ' ').trim();
        return { error: true, message: snippet };
      });
    } catch {
      return { error: false };
    }
  }

  /**
   * Detect a step that needs the USER to act outside the form: a device/phone
   * verification, "scan the QR", "check your phone", 2-step / 2FA, "verify it's
   * you", or an SMS/OTP code. These are NEVER "done" — they require the human.
   * Returns a short reason label when present.
   */
  async pendingVerification(): Promise<{ pending: boolean; reason?: HumanReason; message?: string }> {
    const page = this.requirePage();
    try {
      const res = await page.evaluate(() => {
        const doc = (globalThis as { document?: { body?: { innerText?: string } } }).document;
        const text = (doc?.body?.innerText || '').toLowerCase().slice(0, 2000);
        const checks: Array<[RegExp, string]> = [
          [/scan (the|this) (qr|code)|scan it with|use your (phone|camera)/, 'code'],
          [/check your (phone|device)|open the .* app|approve .* on your phone/, 'code'],
          [/2-?step|two-?step|two-?factor|2fa|authenticator/, 'code'],
          [/verify (it'?s you|your identity|your phone|some info)/, 'code'],
          [/confirm it'?s you|prove you'?re not a robot/, 'code'],
          [/enter the (code|verification)|verification code|we sent (a|you)/, 'code'],
          [/verify .* before (you can )?(continue|creating)/, 'code'],
          [/(verify|confirm) .* (device|phone number) before/, 'phone'],
          [/add a phone|confirm your phone|phone number to continue/, 'phone'],
        ];
        for (const [re, reason] of checks) {
          const m = text.match(re);
          if (m) {
            const idx = text.indexOf(m[0]);
            const snippet = text.slice(Math.max(0, idx - 5), idx + 70).replace(/\s+/g, ' ').trim();
            return { pending: true, reason, message: snippet };
          }
        }
        return { pending: false };
      });
      return res as { pending: boolean; reason?: HumanReason; message?: string };
    } catch {
      return { pending: false };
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

  /** A short human description of the current page (title + first heading). */
  async pageSummary(): Promise<string> {
    const page = this.requirePage();
    try {
      return await page.evaluate(() => {
        const doc = (globalThis as { document?: { title?: string; querySelector?: (s: string) => { innerText?: string } | null } }).document;
        const title = (doc?.title || '').trim();
        const h = doc?.querySelector?.('h1, h2');
        const heading = (h?.innerText || '').trim().slice(0, 80);
        if (heading && heading.toLowerCase() !== title.toLowerCase()) return `${title} — “${heading}”`;
        return title || heading || 'the current page';
      });
    } catch {
      return 'the current page';
    }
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
