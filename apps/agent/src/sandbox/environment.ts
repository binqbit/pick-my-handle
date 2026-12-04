/**
 * Browser environment helpers for SandboxManager (Req 7.6, 8.1-8.6).
 *
 * - Locale/timezone are only set when a Workspace explicitly configures them,
 *   and then always to the values of the Egress_IP country (Req 8.4, 8.6).
 *   Without that configuration no environment value is overridden (Req 8.1-8.3).
 * - `readBrowserEnvironment` only READS what the running Chrome reports
 *   (Req 8.5); it changes nothing in the page.
 */
import type { LaunchOptions, Page } from 'playwright';

/** Proxy of one Workspace's Egress_Policy (Playwright's `proxy` launch option). */
export type ProxySettings = NonNullable<LaunchOptions['proxy']>;

/**
 * Per-Workspace environment configuration. A non-null value with `locale`
 * and/or `timezoneId` set means "match the Egress_IP country"; the actual
 * values always come from the resolved Egress_IP region.
 */
export interface WorkspaceEnvironmentConfig {
  locale?: string;
  timezoneId?: string;
}

/** Country of an Egress_IP and the locale/timezone associated with it. */
export interface EgressRegion {
  country: string;
  locale: string;
  timezoneId: string;
}

export type ResolveEgressRegion = (ip: string) => Promise<EgressRegion | null>;

/** Error text required by Req 8.6. */
export const REGION_UNRESOLVED = 'Egress_IP region unresolved';

/** True when the config asks for a locale or timezone (Req 8.4). */
export function isEnvironmentConfigured(
  cfg: WorkspaceEnvironmentConfig | null | undefined,
): boolean {
  return !!cfg && (cfg.locale !== undefined || cfg.timezoneId !== undefined);
}

function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * A region is usable only with a country, a locale and a valid IANA timezone.
 * Anything else counts as "no locale or timezone associated" (Req 8.6).
 */
export function isUsableRegion(r: EgressRegion | null | undefined): r is EgressRegion {
  return (
    !!r &&
    typeof r.country === 'string' &&
    r.country.trim() !== '' &&
    typeof r.locale === 'string' &&
    r.locale.trim() !== '' &&
    typeof r.timezoneId === 'string' &&
    r.timezoneId.trim() !== '' &&
    isValidTimezone(r.timezoneId)
  );
}

/** Snapshot of what the running browser reports about itself (Req 8.5). */
export interface BrowserEnvironment {
  /** Page the values were read on (Client Hints are null on about:blank: not a secure context). */
  url?: string;
  webdriver?: boolean;
  userAgent: string;
  clientHints: Record<string, unknown> | null;
  platform: string;
  webglVendor: string | null;
  webglRenderer: string | null;
  viewport: { width: number; height: number; devicePixelRatio: number };
  screen?: { width: number; height: number; availWidth: number; availHeight: number };
  outer?: { width: number; height: number };
  locale: string;
  languages: string[];
  timezone: string;
}

/**
 * Evaluated in the page as a string (the agent compiles without DOM types).
 * Read-only: queries navigator/Intl/WebGL and returns plain values.
 */
const READ_ENVIRONMENT_SCRIPT = `(async () => {
  const nav = navigator;
  let clientHints = null;
  try {
    const d = nav.userAgentData;
    if (d) {
      clientHints = { brands: d.brands, mobile: d.mobile, platform: d.platform };
      if (typeof d.getHighEntropyValues === 'function') {
        const h = await d.getHighEntropyValues(['architecture', 'bitness', 'model', 'platformVersion', 'fullVersionList']);
        Object.assign(clientHints, h);
      }
    }
  } catch (e) { clientHints = { error: String(e) }; }
  let webglVendor = null, webglRenderer = null;
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      webglVendor = String(gl.getParameter(ext ? ext.UNMASKED_VENDOR_WEBGL : gl.VENDOR));
      webglRenderer = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    }
  } catch (e) { /* no WebGL */ }
  return {
    url: location.href,
    webdriver: nav.webdriver,
    userAgent: nav.userAgent,
    clientHints,
    platform: nav.platform,
    webglVendor,
    webglRenderer,
    viewport: { width: innerWidth, height: innerHeight, devicePixelRatio: devicePixelRatio },
    screen: { width: screen.width, height: screen.height, availWidth: screen.availWidth, availHeight: screen.availHeight },
    outer: { width: outerWidth, height: outerHeight },
    locale: nav.language,
    languages: Array.from(nav.languages || []),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
})()`;

export interface BrowserEnvironmentRead {
  env: BrowserEnvironment | null;
  /** Why `env` is null (last evaluate error, or the timeout). */
  error?: string;
  attempts: number;
}

const RETRY_DELAY_MS = 250;
const MAX_ATTEMPTS = 4;

/**
 * Read the environment from the running browser within `timeoutMs`.
 *
 * The read usually starts right after the sandbox opened, while the caller is
 * already navigating away from about:blank; `page.evaluate` then fails with
 * "Execution context was destroyed". That (and any other evaluate error) is
 * retried until the deadline, so a navigation does not turn the record into
 * `unavailable`. Returns `env: null` with the last error when nothing could
 * be read in time.
 */
export async function readBrowserEnvironmentDetailed(
  page: (Pick<Page, 'evaluate'> & Partial<Pick<Page, 'waitForLoadState'>>) | null | undefined,
  timeoutMs = 5000,
): Promise<BrowserEnvironmentRead> {
  if (!page || typeof page.evaluate !== 'function')
    return { env: null, error: 'no page', attempts: 0 };
  const deadline = Date.now() + timeoutMs;
  let lastError = 'timed out';
  let attempts = 0;
  while (Date.now() < deadline && attempts < MAX_ATTEMPTS) {
    if (attempts > 0 && typeof page.waitForLoadState === 'function') {
      // After a destroyed context, wait for the new document before retrying.
      await page
        .waitForLoadState('domcontentloaded', { timeout: Math.max(1, deadline - Date.now()) })
        .catch(() => undefined);
    }
    attempts++;
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<'timeout'>((r) => {
        timer = setTimeout(() => r('timeout'), Math.max(1, deadline - Date.now()));
      });
      const read = page.evaluate(READ_ENVIRONMENT_SCRIPT) as Promise<BrowserEnvironment>;
      read.catch(() => undefined);
      const res = await Promise.race([read, timeout]);
      if (res === 'timeout')
        return { env: null, error: `timed out after ${timeoutMs} ms`, attempts };
      if (res && typeof res === 'object') return { env: res, attempts };
      lastError = 'evaluate returned no value';
    } catch (e) {
      lastError = e instanceof Error ? e.message.split('\n')[0]! : String(e);
    } finally {
      if (timer) clearTimeout(timer);
    }
    const wait = Math.min(RETRY_DELAY_MS, deadline - Date.now());
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }
  return { env: null, error: lastError, attempts };
}

/**
 * Read the environment from the running browser, giving up after `timeoutMs`.
 * Returns null when the page cannot be evaluated or the read times out.
 */
export async function readBrowserEnvironment(
  page: Pick<Page, 'evaluate'> | null | undefined,
  timeoutMs = 5000,
): Promise<BrowserEnvironment | null> {
  return (await readBrowserEnvironmentDetailed(page, timeoutMs)).env;
}
