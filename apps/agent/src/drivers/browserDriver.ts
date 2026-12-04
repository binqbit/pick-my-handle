/**
 * Driver_Candidate registry. Selects which Playwright-compatible package
 * provides `chromium`. Alternative drivers are loaded lazily via dynamic
 * import so the default path never touches them. No JS stealth plugins.
 */

export const SUPPORTED_BROWSER_DRIVERS = [
  'playwright',
  'patchright',
  'rebrowser-playwright',
] as const;
export type BrowserDriverName = (typeof SUPPORTED_BROWSER_DRIVERS)[number];
export const DEFAULT_BROWSER_DRIVER: BrowserDriverName = 'playwright';

export class UnsupportedDriverError extends Error {
  constructor(public readonly driverName: string) {
    super(
      `Unsupported browser driver "${driverName}". Supported: ${SUPPORTED_BROWSER_DRIVERS.join(', ')}`,
    );
    this.name = 'UnsupportedDriverError';
  }
}

export function isSupportedDriver(name: string): name is BrowserDriverName {
  return (SUPPORTED_BROWSER_DRIVERS as readonly string[]).includes(name);
}

/** Holds the configured driver; a rejected selection leaves it unchanged. */
export class BrowserDriverSelection {
  private current: BrowserDriverName;

  constructor(initial: string = DEFAULT_BROWSER_DRIVER) {
    if (!isSupportedDriver(initial)) throw new UnsupportedDriverError(initial);
    this.current = initial;
  }

  get name(): BrowserDriverName {
    return this.current;
  }

  select(name: string): BrowserDriverName {
    if (!isSupportedDriver(name)) throw new UnsupportedDriverError(name);
    this.current = name;
    return this.current;
  }
}

type PlaywrightModule = typeof import('playwright');

/** Load the `chromium` launcher of the named driver (lazy for non-default drivers). */
export async function loadChromium(name: string): Promise<PlaywrightModule['chromium']> {
  if (!isSupportedDriver(name)) throw new UnsupportedDriverError(name);
  // Variable specifier keeps optional packages out of static resolution.
  const mod = (await import(/* @vite-ignore */ name as string)) as {
    chromium?: PlaywrightModule['chromium'];
    default?: { chromium?: PlaywrightModule['chromium'] };
  };
  const chromium = mod.chromium ?? mod.default?.chromium;
  if (!chromium) throw new Error(`Driver "${name}" does not export chromium`);
  return chromium;
}
