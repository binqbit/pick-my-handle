/**
 * Per-mode stealth patches and context options for sandbox browsers.
 *
 * - xvfb: headed Chrome on a private virtual display already reports a
 *   consistent real UA and platform, so no userAgent/platform override is set.
 *   SwiftShader WebGL strings are still masked (GPU-less hosts expose them).
 * - headless: the engine leaks "HeadlessChrome" and SwiftShader, so the user
 *   agent, platform and unmasked WebGL strings are normalized.
 *
 * Init scripts are plain strings (not functions) so a TS/esbuild transform can
 * not inject helpers such as `__name` that do not exist in the page.
 */

export type StealthMode = 'xvfb' | 'headless';

/** Patches that are true on a normal browser and only differ under automation. */
const BASE_PATCHES = `
  try {
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => undefined, configurable: true });
  } catch (e) {}
  try { delete navigator.webdriver; } catch (e) {}
  if (!window.chrome) window.chrome = { runtime: {} };
  try {
    const perms = navigator.permissions;
    if (perms && perms.query) {
      const orig = perms.query.bind(perms);
      perms.query = (d) =>
        d && d.name === 'notifications'
          ? Promise.resolve({ state: 'default', onchange: null })
          : orig(d);
    }
  } catch (e) {}
`;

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
  const body = BASE_PATCHES + WEBGL_PATCH + (mode === 'headless' ? PLATFORM_PATCH : '');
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

/** Context options for a mode. Xvfb sets no userAgent override. */
export function contextOptionsFor(
  mode: StealthMode | undefined,
  browserVersion?: string,
): { locale: string; viewport: { width: number; height: number }; userAgent?: string } {
  return {
    locale: 'en-US',
    viewport: { width: 1280, height: 800 },
    ...(mode === 'headless' ? { userAgent: buildUserAgent(browserVersion) } : {}),
  };
}
