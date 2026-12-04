import { createRequire } from 'node:module';
import { errorMessage } from '../shared/errors.js';

/** Marker for diagnostic fields that could not be read (never a documented default). */
export const UNAVAILABLE = 'unavailable' as const;
export type Unavailable = typeof UNAVAILABLE;

/** Display backend the browser runs on. */
export type LaunchMode = 'xvfb' | 'headless';

/**
 * The private Xvfb screen. `-dpi 96` keeps the device scale factor at 1: with
 * Xvfb's default DPI Chrome reports dpr 1.046875 and a 1223x765 screen, which
 * is smaller than the 1280x800 window. With 96 the screen is 1280x800 and the
 * window (same size, at 0,0) fits inside it.
 */
export const XVFB_SCREEN = { width: 1280, height: 800, depth: 24, dpi: 96 } as const;

/** Xvfb arguments for `display` (screen 0 matches the Chrome window size). */
export function buildXvfbArgs(display: string): string[] {
  const s = XVFB_SCREEN;
  return [
    display,
    '-screen',
    '0',
    `${s.width}x${s.height}x${s.depth}`,
    '-dpi',
    String(s.dpi),
    '-nolisten',
    'tcp',
  ];
}

const WINDOW_SIZE_ARG = `--window-size=${XVFB_SCREEN.width},${XVFB_SCREEN.height}`;

/**
 * Closed set of Launch_Args the Agent may pass to Chrome. Anything else
 * (notably --no-sandbox, user-agent and language flags, GPU/ANGLE backend
 * overrides) is forbidden. Per-launch control flags are listed separately in
 * CONTROL_ARG_PREFIXES.
 */
export const ALLOWED_LAUNCH_ARGS: readonly string[] = [
  '--no-first-run',
  '--no-default-browser-check',
  WINDOW_SIZE_ARG,
  '--window-position=0,0',
  '--ozone-platform=x11',
  '--headless=new',
];

/** Build Launch_Args for the given display mode, drawn only from ALLOWED_LAUNCH_ARGS. */
export function buildLaunchArgs(mode: LaunchMode): string[] {
  return [
    '--no-first-run',
    '--no-default-browser-check',
    WINDOW_SIZE_ARG,
    '--window-position=0,0',
    mode === 'xvfb' ? '--ozone-platform=x11' : '--headless=new',
  ];
}

/** Page Chrome opens at start (same as Playwright's launch). Not a flag. */
export const START_URL = 'about:blank';

/**
 * Per-launch control flags with a variable value. `--proxy-*` only when the
 * Workspace has an Egress_Policy proxy (Req 7.6), `--lang` only when the
 * Workspace configures a locale (Req 8.4).
 */
export const CONTROL_ARG_PREFIXES = {
  always: ['--user-data-dir=', '--remote-debugging-port='],
  proxy: ['--proxy-server=', '--proxy-bypass-list='],
  locale: ['--lang='],
} as const;

export interface SpawnArgsInput {
  userDataDir: string;
  /** Explicit DevTools port. Port 0 is refused: Chrome then reports navigator.webdriver = true. */
  debugPort: number;
  proxy?: { server: string; bypass?: string } | null;
  /** Locale of the Egress_IP country; set only when the Workspace configures one. */
  lang?: string | null;
}

/**
 * Full argument list for a Chrome spawned by the Agent: control flags, the
 * closed Launch_Args set, optional proxy/locale and the start page. No
 * Playwright defaults (those come only with launchPersistentContext).
 */
export function buildSpawnArgs(mode: LaunchMode, input: SpawnArgsInput): string[] {
  if (!Number.isInteger(input.debugPort) || input.debugPort <= 0 || input.debugPort > 65535) {
    throw new Error(`invalid DevTools port ${input.debugPort}`);
  }
  const args = [
    `--user-data-dir=${input.userDataDir}`,
    `--remote-debugging-port=${input.debugPort}`,
    ...buildLaunchArgs(mode),
  ];
  if (input.proxy) {
    args.push(`--proxy-server=${input.proxy.server}`);
    if (input.proxy.bypass) args.push(`--proxy-bypass-list=${input.proxy.bypass}`);
  }
  if (input.lang) args.push(`--lang=${input.lang}`);
  args.push(START_URL);
  return args;
}

/** True when `arg` may appear in a spawned Chrome's arguments for this launch. */
export function isAllowedSpawnArg(
  arg: string,
  opts: { proxy?: boolean; locale?: boolean } = {},
): boolean {
  if (arg === START_URL || ALLOWED_LAUNCH_ARGS.includes(arg)) return true;
  const prefixes: string[] = [...CONTROL_ARG_PREFIXES.always];
  if (opts.proxy) prefixes.push(...CONTROL_ARG_PREFIXES.proxy);
  if (opts.locale) prefixes.push(...CONTROL_ARG_PREFIXES.locale);
  return prefixes.some((p) => arg.startsWith(p) && arg.length > p.length);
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
  const msg = errorMessage(why);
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
