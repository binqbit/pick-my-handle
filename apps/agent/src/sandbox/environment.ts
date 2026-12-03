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
export function isEnvironmentConfigured(cfg: WorkspaceEnvironmentConfig | null | undefined): boolean {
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
  userAgent: string;
  clientHints: Record<string, unknown> | null;
  platform: string;
  webglVendor: string | null;
  webglRenderer: string | null;
  viewport: { width: number; height: number; devicePixelRatio: number };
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
    userAgent: nav.userAgent,
    clientHints,
    platform: nav.platform,
    webglVendor,
    webglRenderer,
    viewport: { width: innerWidth, height: innerHeight, devicePixelRatio: devicePixelRatio },
    locale: nav.language,
    languages: Array.from(nav.languages || []),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
})()`;

/**
 * Read the environment from the running browser, giving up after `timeoutMs`.
 * Returns null when the page cannot be evaluated or the read times out.
 */
export async function readBrowserEnvironment(
  page: Pick<Page, 'evaluate'> | null | undefined,
  timeoutMs = 5000,
): Promise<BrowserEnvironment | null> {
  if (!page || typeof page.evaluate !== 'function') return null;
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<null>((r) => {
      timer = setTimeout(() => r(null), timeoutMs);
    });
    const read = page.evaluate(READ_ENVIRONMENT_SCRIPT) as Promise<BrowserEnvironment>;
    read.catch(() => undefined);
    return await Promise.race([read, timeout]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
