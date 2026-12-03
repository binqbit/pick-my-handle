import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  ALLOWED_LAUNCH_ARGS,
  buildLaunchArgs,
  buildLaunchOptions,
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
});
