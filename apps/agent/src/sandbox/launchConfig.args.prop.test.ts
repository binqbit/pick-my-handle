import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  ALLOWED_LAUNCH_ARGS,
  buildLaunchArgs,
  buildLaunchOptions,
  buildSpawnArgs,
  buildXvfbArgs,
  isAllowedSpawnArg,
  XVFB_SCREEN,
  type LaunchMode,
} from './launchConfig.js';

/** Flags that override the fingerprint or weaken the sandbox; none may ever appear. */
const FORBIDDEN_FLAGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--user-agent',
  '--lang',
  '--accept-lang',
  '--disable-blink-features',
  '--disable-web-security',
  '--timezone',
  '--force-device-scale-factor',
] as const;

function flagName(arg: string): string {
  const eq = arg.indexOf('=');
  return eq === -1 ? arg : arg.slice(0, eq);
}

function assertAllowed(args: readonly string[]): void {
  for (const arg of args) {
    expect(ALLOWED_LAUNCH_ARGS).toContain(arg);
    expect(FORBIDDEN_FLAGS as readonly string[]).not.toContain(flagName(arg));
  }
}

const modeArb: fc.Arbitrary<LaunchMode> = fc.constantFrom('xvfb', 'headless');

describe('launchConfig Launch_Args', () => {
  // Feature: browser-session-reliability, Property 10: Launch_Args завжди підмножина дозволеного закритого набору
  // **Validates: Requirements 4.3, 4.4, 10.2**
  it('Property 10: args are a subset of ALLOWED_LAUNCH_ARGS and never contain forbidden flags', () => {
    // The closed set itself must be free of forbidden flags.
    assertAllowed(ALLOWED_LAUNCH_ARGS);

    fc.assert(
      fc.property(modeArb, fc.option(fc.boolean(), { nil: undefined }), (mode, allowBundled) => {
        const args = buildLaunchArgs(mode);
        assertAllowed(args);

        const opts = buildLaunchOptions(
          mode,
          allowBundled === undefined ? undefined : { allowBundledChromium: allowBundled },
        );
        assertAllowed(opts.args);
        expect(opts.args).toEqual(args);
        expect(opts.chromiumSandbox).toBe(true);

        // Exactly one display-backend flag, matching the mode.
        const display = args.filter((a) => a === '--ozone-platform=x11' || a === '--headless=new');
        expect(display).toEqual([mode === 'xvfb' ? '--ozone-platform=x11' : '--headless=new']);
      }),
      { numRuns: 100 },
    );
  });

  it('no GPU/ANGLE backend override is in the closed set (WebGL stays native)', () => {
    for (const a of ALLOWED_LAUNCH_ARGS)
      expect(a).not.toMatch(/swiftshader|--use-angle|--use-gl|--disable-gpu|--ignore-gpu/);
  });

  it('the Chrome window fits inside the Xvfb screen at device scale 1', () => {
    const size = ALLOWED_LAUNCH_ARGS.find((a) => a.startsWith('--window-size='))!;
    const [w, h] = size.slice('--window-size='.length).split(',').map(Number);
    expect(w).toBeLessThanOrEqual(XVFB_SCREEN.width);
    expect(h).toBeLessThanOrEqual(XVFB_SCREEN.height);
    expect(ALLOWED_LAUNCH_ARGS).toContain('--window-position=0,0');
    const xargs = buildXvfbArgs(':123');
    expect(xargs.slice(0, 4)).toEqual([
      ':123',
      '-screen',
      '0',
      `${XVFB_SCREEN.width}x${XVFB_SCREEN.height}x24`,
    ]);
    // 96 DPI → devicePixelRatio 1, so screen.width/height equal the Xvfb size.
    expect(xargs[xargs.indexOf('-dpi') + 1]).toBe('96');
    expect(xargs).toContain('-nolisten');
  });

  // Spawned-Chrome variant of Property 10 (Req 4.3, 7.6, 8.4, 10.2).
  it('Property 10 (spawn): spawn args = control flags + closed set + start page; proxy/lang only when configured', () => {
    const proxyArb = fc.option(
      fc.record({
        server: fc.constantFrom('http://proxy.example:8080', 'socks5://10.0.0.1:1080'),
        bypass: fc.option(fc.constantFrom('localhost', '*.internal'), { nil: undefined }),
      }),
      { nil: null },
    );
    const langArb = fc.option(fc.constantFrom('de-DE', 'en-GB', 'uk-UA'), { nil: null });
    fc.assert(
      fc.property(
        modeArb,
        fc.integer({ min: 1, max: 65535 }),
        fc.stringMatching(/^\/[a-z0-9/_-]{1,30}$/),
        proxyArb,
        langArb,
        (mode, port, dir, proxy, lang) => {
          const args = buildSpawnArgs(mode, { userDataDir: dir, debugPort: port, proxy, lang });
          expect(args[0]).toBe(`--user-data-dir=${dir}`);
          expect(args[1]).toBe(`--remote-debugging-port=${port}`);
          expect(args.at(-1)).toBe('about:blank');
          expect(args.slice(2, 2 + buildLaunchArgs(mode).length)).toEqual(buildLaunchArgs(mode));
          for (const a of args) {
            expect(isAllowedSpawnArg(a, { proxy: !!proxy, locale: !!lang })).toBe(true);
            expect([
              '--no-sandbox',
              '--disable-setuid-sandbox',
              '--user-agent',
              '--remote-debugging-pipe',
            ]).not.toContain(flagName(a));
          }
          expect(args.some((a) => a.startsWith('--proxy-server='))).toBe(!!proxy);
          expect(args.some((a) => a.startsWith('--lang='))).toBe(!!lang);
          // Without configuration, --proxy-*/--lang are not allowed at all.
          expect(isAllowedSpawnArg('--lang=de-DE')).toBe(false);
          expect(isAllowedSpawnArg('--proxy-server=http://x:1')).toBe(false);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('refuses DevTools port 0 (Chrome then reports navigator.webdriver = true)', () => {
    expect(() => buildSpawnArgs('xvfb', { userDataDir: '/p', debugPort: 0 })).toThrow(/port/);
  });
});
