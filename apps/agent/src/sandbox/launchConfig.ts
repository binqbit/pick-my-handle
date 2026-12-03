import { createRequire } from 'node:module';

/** Marker for diagnostic fields that could not be read (never a documented default). */
export const UNAVAILABLE = 'unavailable' as const;
export type Unavailable = typeof UNAVAILABLE;

/** Display backend the browser runs on. */
export type LaunchMode = 'xvfb' | 'headless';

/**
 * Closed set of Launch_Args the Agent may pass to Chrome. Anything else
 * (notably --no-sandbox, user-agent and language flags) is forbidden.
 */
export const ALLOWED_LAUNCH_ARGS: readonly string[] = [
  '--no-first-run',
  '--no-default-browser-check',
  '--window-size=1280,800',
  '--window-position=0,0',
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ozone-platform=x11',
  '--headless=new',
];

/** Build Launch_Args for the given display mode, drawn only from ALLOWED_LAUNCH_ARGS. */
export function buildLaunchArgs(mode: LaunchMode): string[] {
  return [
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1280,800',
    '--window-position=0,0',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    mode === 'xvfb' ? '--ozone-platform=x11' : '--headless=new',
  ];
}

export interface LaunchOptionsConfig {
  channel?: 'chrome';
  chromiumSandbox: true;
  headless: false;
  viewport: null;
  args: string[];
}

/**
 * Persistent-context launch options. Uses the real Chrome channel; bundled
 * Chromium is used only when `allowBundledChromium` (test flag) is set.
 */
export function buildLaunchOptions(
  mode: LaunchMode,
  opts: { allowBundledChromium?: boolean } = {},
): LaunchOptionsConfig {
  return {
    ...(opts.allowBundledChromium ? {} : { channel: 'chrome' as const }),
    chromiumSandbox: true,
    headless: false,
    viewport: null,
    args: buildLaunchArgs(mode),
  };
}

/** Refuse to launch Chrome (with its sandbox) as root. */
export function assertNotRoot(
  uid: number | undefined = typeof process.getuid === 'function' ? process.getuid() : undefined,
  user: string = process.env.USER ?? 'unknown',
): void {
  if (uid === 0) {
    throw new Error(
      `Running the browser as root is forbidden (user "${user}", uid 0): run the Agent as an unprivileged user`,
    );
  }
}

export interface ReadItem<T> {
  value: T | Unavailable;
  /** Set when the value could not be read; names the unavailable item. */
  error?: string;
}

function unavailable<T>(item: string, why: unknown): ReadItem<T> {
  const msg = why instanceof Error ? why.message : String(why);
  return { value: UNAVAILABLE, error: `${item} unavailable: ${msg}` };
}

/** Playwright package version, or `unavailable`. */
export function readPlaywrightVersion(): ReadItem<string> {
  try {
    const req = createRequire(import.meta.url);
    const v = (req('playwright/package.json') as { version?: unknown }).version;
    if (typeof v === 'string' && v) return { value: v };
    return unavailable('Playwright version', 'no version field');
  } catch (e) {
    return unavailable('Playwright version', e);
  }
}

interface BrowserLike {
  version?: () => string;
  process?: () => { spawnargs?: string[] } | null | undefined;
}
interface ContextLike {
  browser?: () => BrowserLike | null;
}

/** Chrome version from the running browser, or `unavailable`. */
export function readChromeVersion(context: ContextLike): ReadItem<string> {
  try {
    const v = context.browser?.()?.version?.();
    if (typeof v === 'string' && v) return { value: v };
    return unavailable('Chrome version', 'browser exposes no version');
  } catch (e) {
    return unavailable('Chrome version', e);
  }
}

/** Actual Chrome process arguments (`spawnargs`), or `unavailable`. */
export function readSpawnArgs(context: ContextLike): ReadItem<string[]> {
  try {
    const args = context.browser?.()?.process?.()?.spawnargs;
    if (Array.isArray(args) && args.length > 0) return { value: [...args] };
    return unavailable('Chrome process arguments', 'process() not available');
  } catch (e) {
    return unavailable('Chrome process arguments', e);
  }
}
