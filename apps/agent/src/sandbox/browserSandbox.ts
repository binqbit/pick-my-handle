import type { BrowserContext, Page, Response } from 'playwright';
import { mkdirSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { BrandAvatar, NavigationCommand, NavigationState, ServiceId, SessionId } from '@pmh/core';
import { isClickAllowedForGoal, isConsentLabel } from '../pipeline/decision/consent.js';
import type {
  NavInfo,
  PendingHandoff,
  SandboxAction,
  SandboxActionResult,
  SandboxSnapshot,
} from './types.js';

import { decideRestore, readProfileMeta, writeProfileMeta } from './profileMeta.js';

type StorageStateLike = {
  cookies?: Parameters<BrowserContext['addCookies']>[0];
  origins?: Array<{ origin: string; localStorage: Array<{ name: string; value: string }> }>;
};

/** Validate a saved storageState (object or JSON string). Never throws; keeps cookies + localStorage only. */
export function parseStorageState(
  raw: unknown,
): { ok: true; state: StorageStateLike } | { ok: false; error: string } {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { ok: false, error: 'storageState is not an object' };
    const o = v as { cookies?: unknown; origins?: unknown };
    if (o.cookies !== undefined && !Array.isArray(o.cookies)) return { ok: false, error: 'storageState.cookies is not an array' };
    if (o.origins !== undefined && !Array.isArray(o.origins)) return { ok: false, error: 'storageState.origins is not an array' };
    const origins = ((o.origins ?? []) as Array<{ origin?: unknown; localStorage?: unknown }>).map((x) => {
      if (!x || typeof x.origin !== 'string') throw new Error('storageState origin entry is malformed');
      return { origin: x.origin, localStorage: Array.isArray(x.localStorage) ? x.localStorage : [] };
    });
    return { ok: true, state: { cookies: (o.cookies ?? []) as StorageStateLike['cookies'], origins } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Write the avatar to a temp file under `dir`, hand its path to `setFiles`,
 * and always delete the file afterwards (success or failure).
 */
export async function uploadAvatarFile(
  setFiles: (path: string) => Promise<unknown>,
  avatar: BrandAvatar,
  dir: string,
): Promise<{ ok: boolean; message?: string }> {
  const ext = avatar.mime === 'image/png' ? 'png' : 'jpg';
  const tmpDir = join(dir, 'tmp');
  const file = join(tmpDir, `avatar-${randomUUID()}.${ext}`);
  try {
    mkdirSync(tmpDir, { recursive: true });
    await writeFile(file, Buffer.from(avatar.dataBase64, 'base64'));
    await setFiles(file);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  } finally {
    await rm(file, { force: true }).catch(() => undefined);
  }
}

let sessionCounter = 0;
function newSessionId(service: ServiceId): SessionId {
  sessionCounter += 1;
  return `sess_${service}_${Date.now()}_${sessionCounter}`;
}

/** Result of a user navigation command. */
export interface NavResult {
  ok: boolean;
  error?: string;
  state: NavigationState;
}

const NAVIGATE_TIMEOUT_MS = 30_000;

/** http/https (case-insensitive), 1 to 2048 chars, parseable by `URL`. */
export function isValidGotoUrl(url: string): boolean {
  if (url.length < 1 || url.length > 2048) return false;
  if (!/^https?:\/\//i.test(url)) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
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
  kind: 'fill' | 'select' | 'click' | 'scroll' | 'upload';
  /** Target element ref (required for fill/select/click/upload). */
  ref?: string;
  /** Which attached file to upload (upload only). */
  file?: 'avatar';
  /** Value for fill/select. */
  value?: string;
  /** Scroll delta in px (scroll only; default 600). */
  dy?: number;
}

/**
 * One ISOLATED browser session for a single service.
 *
 * Isolation: each sandbox owns its own persistent Chrome profile — an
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
  /** Last main-frame navigation response (passively observed). */
  private nav: NavInfo = { status: null };
  /** Main-frame URLs visited via tracked navigation (Playwright exposes no canGoBack). */
  private historyStack: string[] = [];
  /** Index of the current entry in `historyStack` (-1 when empty). */
  private historyCursor = -1;
  /** Set by back/forward handling so the next framenavigated moves the cursor instead of pushing. */
  private pendingTraversal: 'back' | 'forward' | null = null;
  private loading = false;
  private profileDir: string | null = null;
  private workspaceId = '';
  /** Approved avatar for `upload` actions; lives in memory only. */
  private avatarAttachment: { avatar: BrandAvatar; dir: string } | null = null;

  /** Make an approved avatar available to `upload` actions. `dir` is where the temp file is written. */
  attachAvatar(avatar: BrandAvatar | null, dir: string): void {
    this.avatarAttachment = avatar ? { avatar, dir } : null;
  }

  constructor(
    /** Launches this node's persistent Chrome profile (owned by SandboxManager). */
    private readonly launch: () => Promise<BrowserContext>,
    readonly service: ServiceId,
    sessionId?: SessionId,
    /** Display mode the browser was launched in (diagnostics only). */
    readonly mode?: 'xvfb' | 'headless',
  ) {
    this.sessionId = sessionId ?? newSessionId(service);
  }

  /**
   * Open this node's persistent profile. The profile dir already restores
   * cookies/localStorage across restarts, so a saved storageState is only a
   * fallback: it is applied when the profile has no cookies yet (fresh or wiped
   * profile) or when `forceRestore` is set (short-lived mailbox reader).
   */
  async open(
    restoreFrom?: SandboxSnapshot,
    opts: { forceRestore?: boolean; profileDir?: string; workspaceId?: string } = {},
  ): Promise<void> {
    if (this.context) return;
    const context = await this.launch();
    this.context = context;
    this.profileDir = opts.profileDir ?? null;
    this.workspaceId = opts.workspaceId ?? this.service;

    let state: StorageStateLike | undefined;
    let doRestore = false;
    if (restoreFrom) {
      const t0 = Date.now();
      const parsed = parseStorageState(restoreFrom.storageState);
      const meta = this.profileDir ? readProfileMeta(this.profileDir) : null;
      const decision = decideRestore({
        profileUpdatedAt: meta?.lastSessionUpdateAt ?? null,
        snapshotCapturedAt: restoreFrom.capturedAt,
        forceRestore: opts.forceRestore,
        snapshotValid: parsed.ok,
      });
      let reason: string = decision.reason;
      doRestore = decision.restore;
      if (
        doRestore &&
        !opts.forceRestore &&
        (decision.reason === 'profile-has-no-timestamp' || decision.reason === 'snapshot-legacy-no-timestamp')
      ) {
        // Legacy behaviour: without a timestamp to compare, only fill an empty profile.
        if ((await context.cookies().catch(() => [])).length > 0) {
          doRestore = false;
          reason = decision.reason === 'profile-has-no-timestamp' ? 'profile-has-cookies-no-timestamp' : 'profile-has-cookies-legacy-snapshot';
        }
      }
      const stamps = `snapshotCapturedAt=${restoreFrom.capturedAt ?? 'unknown'} profileUpdatedAt=${meta?.lastSessionUpdateAt ?? 'unknown'}`;
      if (!parsed.ok) {
        console.warn(`[sandbox] ${this.service} storageState not restored: ${parsed.error}; profile unchanged (${stamps})`);
      } else {
        console.log(
          `[sandbox] ${this.service} storageState ${doRestore ? 'restore' : 'skip'} reason=${reason} ${stamps} forceRestore=${!!opts.forceRestore} decidedInMs=${Date.now() - t0}`,
        );
      }
      if (doRestore && parsed.ok) state = parsed.state;
      else doRestore = false;
    }
    if (state && doRestore) {
      if (state.cookies?.length) await context.addCookies(state.cookies).catch(() => undefined);
      for (const o of state.origins ?? []) {
        if (!o.localStorage?.length) continue;
        // Set localStorage entries the first time a document of that origin loads.
        const entries = JSON.stringify(o.localStorage);
        await context
          .addInitScript(
            `(() => { try { if (location.origin === ${JSON.stringify(o.origin)}) { for (const e of ${entries}) if (localStorage.getItem(e.name) === null) localStorage.setItem(e.name, e.value); } } catch (e) {} })();`,
          )
          .catch(() => undefined);
      }
    }

    this.page = context.pages()[0] ?? (await context.newPage());
    this.observeNavigations(this.page);
    if (restoreFrom?.lastUrl) {
      // Re-navigate so the user resumes on the same page (best effort).
      try {
        await this.page.goto(restoreFrom.lastUrl, { waitUntil: 'domcontentloaded' });
      } catch {
        // Ignore navigation failure on resume; the task loop will re-drive.
      }
    }
  }

  /**
   * Record the status and Retry-After header of each main-frame navigation
   * response. Read-only: requests and responses are not modified.
   */
  private observeNavigations(page: Page): void {
    page.on('framenavigated', (frame) => {
      try {
        if (frame !== page.mainFrame()) return;
        this.loading = true;
        this.recordHistory(frame.url());
      } catch {
        /* detached frame; ignore */
      }
    });
    page.on('domcontentloaded', () => {
      this.loading = false;
    });
    page.on('load', () => {
      this.loading = false;
    });
    page.on('response', (r: Response) => {
      try {
        if (!r.request().isNavigationRequest() || r.frame() !== page.mainFrame()) return;
        const retryAfter = r.headers()['retry-after'];
        this.nav = { status: r.status(), ...(retryAfter ? { retryAfter } : {}) };
      } catch {
        /* a detached frame cannot be inspected; keep the previous record */
      }
    });
  }

  /** Update the history stack/cursor for a main-frame navigation to `url`. */
  private recordHistory(url: string): void {
    if (!url || url === 'about:blank') return;
    const traversal = this.pendingTraversal;
    this.pendingTraversal = null;
    if (traversal === 'back' && this.historyCursor > 0) {
      this.historyCursor -= 1;
      this.historyStack[this.historyCursor] = url;
      return;
    }
    if (traversal === 'forward' && this.historyCursor < this.historyStack.length - 1) {
      this.historyCursor += 1;
      this.historyStack[this.historyCursor] = url;
      return;
    }
    // Reload / redirect to the same URL keeps the position.
    if (this.historyStack[this.historyCursor] === url) return;
    // A new navigation truncates any forward entries.
    this.historyStack = this.historyStack.slice(0, this.historyCursor + 1);
    this.historyStack.push(url);
    this.historyCursor = this.historyStack.length - 1;
  }

  /** Current navigation state for the Sandbox_View (Requirement 5.2). */
  navigationState(service: ServiceId = this.service): NavigationState {
    const live = this.page?.url();
    const url = (live && live !== 'about:blank' ? live : this.historyStack[this.historyCursor]) ?? live ?? '';
    return {
      service,
      url: url.slice(0, 2048),
      canGoBack: this.historyCursor > 0,
      canGoForward: this.historyCursor < this.historyStack.length - 1,
      loading: this.loading,
    };
  }

  /**
   * Apply a user navigation command (back/forward/reload/goto) to the page.
   * Invalid goto URLs and unavailable history moves never reach Playwright.
   * History is only updated by a successful navigation; cookies/storage are
   * never touched.
   */
  async navigate(service: ServiceId, cmd: NavigationCommand): Promise<NavResult> {
    const fail = (error: string): NavResult => ({ ok: false, error, state: this.navigationState(service) });
    const page = this.page;
    if (!page) return fail(`Sandbox unavailable for ${service}`);
    const opts = { waitUntil: 'domcontentloaded' as const, timeout: NAVIGATE_TIMEOUT_MS };
    try {
      switch (cmd.kind) {
        case 'goto': {
          const url = typeof cmd.url === 'string' ? cmd.url : '';
          if (!isValidGotoUrl(url)) return fail('Invalid URL: enter an http or https address (up to 2048 characters).');
          await page.goto(url, opts);
          break;
        }
        case 'back':
          if (!(this.historyCursor > 0)) return fail('Cannot go back: no earlier page in history.');
          this.pendingTraversal = 'back';
          try {
            const r = await page.goBack(opts);
            if (r === null && this.pendingTraversal === 'back') this.pendingTraversal = null;
          } finally {
            this.pendingTraversal = null;
          }
          break;
        case 'forward':
          if (!(this.historyCursor < this.historyStack.length - 1)) {
            return fail('Cannot go forward: no later page in history.');
          }
          this.pendingTraversal = 'forward';
          try {
            const r = await page.goForward(opts);
            if (r === null && this.pendingTraversal === 'forward') this.pendingTraversal = null;
          } finally {
            this.pendingTraversal = null;
          }
          break;
        case 'reload':
          await page.reload(opts);
          break;
        default:
          return fail('Unknown navigation command.');
      }
      return { ok: true, state: this.navigationState(service) };
    } catch (e) {
      return fail(e instanceof Error ? e.message : String(e));
    }
  }

  /** The last observed main-frame navigation ({ status: null } before any). */
  lastNavigation(): NavInfo {
    return { ...this.nav };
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
          await page.goto(action.url, { waitUntil: 'domcontentloaded', timeout: NAVIGATE_TIMEOUT_MS });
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
      // Requirement 6.5: report the failure with a non-empty message and leave
      // the context open so the caller can retry.
      const raw = e instanceof Error ? e.message : String(e ?? '');
      const error = raw.trim() ? raw : `${action.kind} failed`;
      let url = '';
      try {
        url = page.url();
      } catch {
        /* page may be in a transient state; url is best effort */
      }
      return { ok: false, error, url };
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
   * Try to advance the form by clicking a primary Next / Continue / Submit
   * control. Returns true if it clicked something. Avoids destructive or
   * clearly-wrong buttons (cancel/back/login-with-provider) and never clicks a
   * consent control (Create account / Sign up / Agree …): that is the user's
   * decision.
   */
  async clickNext(goal: 'login' | 'signup' = 'signup'): Promise<boolean> {
    const page = this.requirePage();
    const candidates = [
      "button[type='submit']:visible",
      "input[type='submit']:visible",
      "button:has-text('Continue'):visible",
      "button:has-text('Next'):visible",
      "[role='button']:has-text('Continue'):visible",
      "[role='button']:has-text('Next'):visible",
    ];
    for (const sel of candidates) {
      try {
        const loc = page.locator(sel).first();
        if ((await loc.count()) === 0) continue;
        if (!(await loc.isEnabled().catch(() => false))) continue;
        const text =
          (await loc.innerText().catch(() => '')) || (await loc.getAttribute('value').catch(() => '')) || '';
        if (isConsentLabel(text)) continue;
        if (!isClickAllowedForGoal(text, goal)) continue;
        const label = text.toLowerCase();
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
      const win = globalThis as { location?: { href?: string } };
      const out: Array<Record<string, unknown>> = [];
      // Continue the ref counter from the refs already in the DOM so refs stay
      // unique across repeated snapshots. The DOM is the single source of truth,
      // so refs are stable whichever JS world the evaluation runs in.
      let counter = 0;
      for (const e of Array.from(doc.querySelectorAll('[data-pmh-ref]'))) {
        const m = /^pmh(\d+)$/.exec((e as unknown as { getAttribute: (a: string) => string | null }).getAttribute('data-pmh-ref') || '');
        if (m && Number(m[1]) >= counter) counter = Number(m[1]) + 1;
      }

      const all = Array.from(
        doc.querySelectorAll(
          "input, textarea, select, button, input[type='submit'], [role='button'], [role='combobox'], [role='listbox'], [aria-haspopup]",
        ),
      );
      for (const node of all) {
        const el = node as unknown as {
          getAttribute: (a: string) => string | null;
          setAttribute: (a: string, v: string) => void;
          tagName: string;
          getBoundingClientRect: () => { width: number; height: number };
          value?: string;
          options?: ArrayLike<{ text: string; value: string; disabled: boolean; hidden: boolean }>;
          selectedIndex?: number;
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
        // Instagram's native <select>s carry only title="Month:" / aria-labelledby.
        const titleAttr = (el.getAttribute('title') || '').replace(/[:\s]+$/, '');
        let labelledBy = '';
        const lbId = (el.getAttribute('aria-labelledby') || '').split(' ')[0];
        if (lbId) {
          const lbEl = (doc as unknown as { getElementById?: (i: string) => { innerText?: string } | null }).getElementById?.(lbId);
          labelledBy = (lbEl?.innerText || '').trim();
        }
        let label = ariaLabel || placeholder || titleAttr || labelledBy || el.getAttribute('name') || '' || el.getAttribute('id') || '';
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
        if (tagName === 'select' && el.options) {
          // A native select sitting on its placeholder ("Month", "Select…", an
          // empty/disabled first option) is UNSET, even though it has a selection.
          const idx = typeof el.selectedIndex === 'number' ? el.selectedIndex : -1;
          const sel = idx >= 0 ? el.options[idx] : undefined;
          const txt = (sel?.text || '').trim();
          const isPlaceholder =
            !sel || !(sel.value || '').trim() || sel.disabled || sel.hidden ||
            txt.toLowerCase() === label.toLowerCase() || /^(select|choose|--)/i.test(txt);
          value = isPlaceholder ? '' : el.value || txt;
        } else if (isField) {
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

  /** JPEG screenshot of the current viewport (not full page) as base64, for the vision LLM. */
  async screenshotBase64(): Promise<string> {
    const page = this.requirePage();
    const buf = await page.screenshot({ type: 'jpeg', quality: 65, fullPage: false });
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
      if (action.kind === 'upload') {
        if (action.file !== 'avatar' || !action.ref) return { ok: false, message: 'upload needs ref and file=avatar' };
        if (!this.avatarAttachment) return { ok: false, message: 'no avatar attached' };
        const target = page.locator(`[data-pmh-ref='${action.ref}']`).first();
        if ((await target.count()) === 0) return { ok: false, message: `ref ${action.ref} not found` };
        return await uploadAvatarFile(
          (path) => target.setInputFiles(path),
          this.avatarAttachment.avatar,
          this.avatarAttachment.dir,
        );
      }
      const loc = action.ref ? page.locator(`[data-pmh-ref='${action.ref}']`).first() : null;
      if (!loc || (await loc.count()) === 0) return { ok: false, message: `ref ${action.ref} not found` };
      await loc.scrollIntoViewIfNeeded().catch(() => undefined);

      switch (action.kind) {
        case 'fill':
          await loc.fill(action.value ?? '');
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
          // A click failure propagates to the catch below as { ok: false }.
          await loc.click({ timeout: 5000 });
          await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => undefined);
          return { ok: true };
        default:
          return { ok: false, message: 'unknown action' };
      }
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }

  /** True when a selector is currently present . */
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

  currentUrl(): string {
    return this.page?.url() ?? 'about:blank';
  }

  /** Leading visible text of the current page (lowercase not applied), '' on failure. */
  async visibleText(limit = 1500): Promise<string> {
    if (!this.page) return '';
    try {
      const text = await this.page.evaluate(
        () => ((globalThis as { document?: { body?: { innerText?: string } } }).document?.body?.innerText || ''),
      );
      return text.slice(0, limit);
    } catch {
      return '';
    }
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
    // storageState() covers cookies + localStorage only; sessionStorage is never persisted.
    const storageState = await this.context.storageState();
    const capturedAt = new Date();
    if (this.profileDir) writeProfileMeta(this.profileDir, this.workspaceId, capturedAt);
    return {
      sessionId: this.sessionId,
      service: this.service,
      storageState,
      lastUrl: this.currentUrl(),
      capturedAt: capturedAt.toISOString(),
    };
  }

  async close(): Promise<void> {
    if (this.context && this.profileDir) writeProfileMeta(this.profileDir, this.workspaceId);
    await this.context?.close().catch(() => undefined);
    this.context = null;
    this.page = null;
  }
}
