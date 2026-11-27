/**
 * Per-mode stealth patches and context options for sandbox browsers.
 *
 * - xvfb: headed Chrome on a private virtual display already reports a
 *   consistent real UA and platform, so no userAgent/platform override is set.
 *   Init scripts run in the MAIN world under Patchright (addInitScript).
 *   WebGL is NOT masked: a main-world-only mask makes worker values
 *   inconsistent with the page (a detectable signal), so SwiftShader is left as is.
 * - headless: the engine leaks "HeadlessChrome" and SwiftShader, so the user
 *   agent, platform and unmasked WebGL strings are normalized.
 *
 * Init scripts are plain strings (not functions) so a TS/esbuild transform can
 * not inject helpers such as `__name` that do not exist in the page.
 */

export type StealthMode = 'xvfb' | 'headless';

/**
 * Patchright's driver already removes the automation switches (no
 * --enable-automation, AutomationControlled disabled), so navigator.webdriver is
 * false on real Chrome and window.chrome / permissions are genuine. We do not
 * patch them: a stub would be MORE detectable than the real objects.
 */
const BASE_PATCHES = ``;

/** Headless only: platform override (headed Chrome already reports it). */
const PLATFORM_PATCH = `
  try {
    Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Linux x86_64', configurable: true });
  } catch (e) {}
`;

/**
 * WebGL vendor/renderer masking, applied in every mode. Only rewrites values
 * that are SwiftShader, so a real GPU renderer is left untouched. Needed in
 * Xvfb mode too: a GPU-less host still renders WebGL through SwiftShader.
 */
const WEBGL_PATCH = `
  const VENDOR = 'Google Inc. (Intel)';
  const RENDERER = 'ANGLE (Intel, Mesa Intel(R) UHD Graphics, OpenGL 4.6)';
  const wrap = (Ctor) => {
    if (!Ctor || !Ctor.prototype) return;
    const proto = Ctor.prototype;
    const orig = proto.getParameter;
    if (typeof orig !== 'function') return;
    proto.getParameter = function (p) {
      const v = orig.call(this, p);
      // 0x9245 / 0x9246 = UNMASKED_VENDOR_WEBGL / UNMASKED_RENDERER_WEBGL.
      if (p === 0x9245 || p === 0x9246) {
        const r = p === 0x9246 ? v : orig.call(this, 0x9246);
        if (/swiftshader/i.test(String(r))) return p === 0x9245 ? VENDOR : RENDERER;
      }
      return v;
    };
  };
  wrap(window.WebGLRenderingContext);
  wrap(window.WebGL2RenderingContext);
`;

export function stealthInitScript(mode: StealthMode): string {
  // The WebGL mask only patches the main world: workers still report the real
  // renderer, which deviceandbrowserinfo flags as hasInconsistentWorkerValues
  // (verified live). So it is applied to the headless fallback only.
  const body = BASE_PATCHES + (mode === 'headless' ? WEBGL_PATCH + PLATFORM_PATCH : '');
  return `(() => {${body}})();`;
}

export const STEALTH_INIT_SCRIPT: Record<StealthMode, string> = {
  xvfb: stealthInitScript('xvfb'),
  headless: stealthInitScript('headless'),
};

/** Chrome major version from browser.version() (e.g. "130.0.6723.58" -> "130"). */
function chromeMajor(browserVersion: string | undefined): string {
  const m = /(\d+)/.exec(browserVersion ?? '');
  return m?.[1] ?? '130';
}

/** Build a realistic Linux desktop Chrome user agent for the given version. */
export function buildUserAgent(browserVersion: string | undefined): string {
  const major = chromeMajor(browserVersion);
  return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/**
 * Context options for a mode. Headed (Xvfb) Chrome gets NO overrides: no UA, no
 * locale, no headers (Patchright recommends real defaults). Only the headless
 * fallback gets the UA fix. The viewport is never fixed (the window size is
 * pinned with --window-size at launch).
 */
export function contextOptionsFor(
  mode: StealthMode | undefined,
  browserVersion?: string,
): { userAgent?: string } {
  return mode === 'headless' ? { userAgent: buildUserAgent(browserVersion) } : {};
}
