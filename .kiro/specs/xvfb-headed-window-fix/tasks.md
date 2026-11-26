# Implementation Plan

- [x] 1. Write bug condition exploration test (includes vitest and fast-check setup for apps/agent)
  - **Property 1: Bug Condition** - Private display, selection order, no session leaks
  - **CRITICAL**: This test MUST FAIL on unfixed code - failure confirms the bug exists
  - **DO NOT attempt to fix the test or the code when it fails**
  - **NOTE**: This test encodes the expected behavior - it will validate the fix when it passes after implementation
  - **GOAL**: Surface counterexamples that demonstrate the bug exists and confirm or refute the root cause
  - Setup (needed to run any test in `apps/agent`, which has no test runner yet):
    - Add `vitest` (`^2.1.8`) and `fast-check` (`^3.23.1`) to `devDependencies` in `apps/agent/package.json` (same versions as `packages/core`)
    - Add scripts `"test": "vitest run"` and `"test:watch": "vitest"` to `apps/agent/package.json`
    - Add `apps/agent/vitest.config.ts` (node environment, `include: ['src/**/*.test.ts']`, `exclude` for nothing else) and make sure `tsconfig.json` still typechecks the test files
    - Run `pnpm install` so the lockfile is updated
  - Create `apps/agent/src/sandbox/manager.bug.test.ts`. On UNFIXED code the pure seams (`selectDisplay`, `buildBrowserEnv`) do not exist, so drive the existing `SandboxManager` with `vi.mock('playwright')` (capture the options passed to `chromium.launch`) and `vi.mock('node:child_process')` (fake `spawn`), plus `node:fs` stubs for the X socket checks
  - **Scoped PBT Approach**: the bug is deterministic, so scope properties to the concrete failing inputs from the design and use fast-check only to vary the irrelevant parts (display numbers, extra env values)
  - Bug Condition (from design): `isBugCondition(input)` is true when the display comes from inherited `DISPLAY`/`WAYLAND_DISPLAY` or `AGENT_USE_REAL_DISPLAY=true`, Xvfb failed or is unverified, the browser env leaks session variables, Xvfb is missing without a safe fallback, or automation signals are exposed
  - Assert Expected Behavior (from design):
    - Test case 1, env leak: with `WAYLAND_DISPLAY`, `XAUTHORITY`, `NIXOS_OZONE_WL`, `XDG_SESSION_TYPE` set, the `env` given to `chromium.launch` contains none of the host values
    - Test case 2, dead Xvfb: a fake Xvfb that exits immediately must not produce a usable display (result is a retry, then headless or error)
    - Test case 3, no Xvfb with `DISPLAY=:0`: the display used is never `:0`; result is headless
    - Test case 4, real-display flag: with `AGENT_USE_REAL_DISPLAY=true` and `DISPLAY=:0`, `:0` is not used and a warning is logged
    - Test case 5, headed with no display and no Xvfb (`AGENT_HEADED=true`): `chromium.launch` receives `headless: true`
    - Test case 6, headless signals (integration, skipped when no Chrome is found): the headless fallback must not show `HeadlessChrome` or `SwiftShader`
  - Run on UNFIXED code with `pnpm --filter @pmh/agent test`
  - **EXPECTED OUTCOME**: Test FAILS (this is correct - it proves the bug exists)
  - Document counterexamples found (for example "env passed to chromium.launch still has WAYLAND_DISPLAY=wayland-1", "dead display `:123` returned as usable", "`:0` returned when Xvfb is missing") and note whether test case 1 passes, which would mean the NixOS wrapper behavior must be checked directly
  - Mark task complete when the test is written, run, and the failure is documented
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9_

- [x] 2. Write preservation property tests (BEFORE implementing fix)
  - **Property 2: Preservation** - Unrelated launch and sandbox behavior
  - **IMPORTANT**: Follow observation-first methodology
  - Create `apps/agent/src/sandbox/manager.preservation.test.ts` using the same mocks as task 1
  - Observe on UNFIXED code for inputs where `isBugCondition` is false:
    - `AGENT_BROWSER_PATH=/run/current-system/sw/bin/google-chrome` gives `executablePath` equal to that value in the `chromium.launch` options
    - Two different service ids get two distinct `BrowserContext` objects (one context per service id, no shared state)
    - `dispose()` closes all sandboxes and the browser and kills the Xvfb process that was started
    - On a working Xvfb the context options contain no `userAgent` override and no WebGL override (headed fingerprint kept)
    - `AGENT_USE_REAL_DISPLAY` unset or `'false'` gives the same display selection as before when Xvfb is ready
    - `AGENT_HEADED=false` never yields a user-visible display
    - Screencast start and input handling calls on the CDP session are unchanged (record the call sequence)
  - Write property-based tests (fast-check) from the Preservation Requirements in design: for all generated `AGENT_BROWSER_PATH` values and service id sets, the observed outputs above hold; for all generated base envs, non-session variables (`PATH`, `HOME`, arbitrary keys) reach the browser env unchanged
  - Run tests on UNFIXED code
  - **EXPECTED OUTCOME**: Tests PASS (this confirms baseline behavior to preserve)
  - Mark task complete when the tests are written, run, and passing on unfixed code
  - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7_

- [x] 3. Fix for sandbox Chrome opening on a user-visible display and exposing automation signals

  - [x] 3.1 Implement `selectDisplay`, `startXvfb`, `buildBrowserEnv` in `apps/agent/src/sandbox/manager.ts`
    - Replace `ensureDisplay()` with `selectDisplay()` returning `{ kind: 'xvfb', display } | { kind: 'headless', reason }` or throwing; order is Xvfb, then headless, then clear error; cache the result for the manager lifetime
    - Write display logic as pure functions with injected `spawn`, `exists` and `env` so tests run without X or Chrome
    - `startXvfb()`: locate the binary (`/run/current-system/sw/bin/Xvfb`, `/usr/bin/Xvfb`, then `Xvfb` on `PATH`; `error` event such as ENOENT means unavailable); up to 5 attempts with a random display number in 99..598, skipping numbers where `/tmp/.X11-unix/X<n>` or `/tmp/.X<n>-lock` exists; spawn with `stdio: ['ignore', 'ignore', 'pipe']` and keep the stderr tail; poll every 50 ms for up to 5 s for `/tmp/.X11-unix/X<n>`; on `exit` or `error` first, kill and retry; after the last failure log the stderr tail and fall through to headless; keep an `exit` listener that clears `this.xvfb` and the cached selection
    - `buildBrowserEnv(display?)`: copy `process.env`, delete `DISPLAY`, `WAYLAND_DISPLAY`, `XAUTHORITY`, `XAUTHLOCALHOSTNAME`, `NIXOS_OZONE_WL`, `XDG_SESSION_TYPE`, `XDG_SESSION_ID`, `XDG_SESSION_CLASS`, `DBUS_SESSION_BUS_ADDRESS`, `GDK_BACKEND`, `QT_QPA_PLATFORM`, `OZONE_PLATFORM`; set `DISPLAY` and `XDG_SESSION_TYPE=x11` only for Xvfb; leave `DISPLAY` unset in headless; pass the result as `env` to `chromium.launch`
    - Launch flags: Xvfb mode `headless: false` with `--ozone-platform=x11`; headless mode `headless: true` with `--headless=new`; remove `--disable-infobars` and `--disable-features=IsolateOrigins,site-per-process`; keep `--disable-blink-features=AutomationControlled`, `--no-first-run`, `--no-default-browser-check`, `--window-size=1280,800` and `ignoreDefaultArgs: ['--enable-automation']`; keep `AGENT_BROWSER_PATH` as `executablePath`
    - Remove the `AGENT_USE_REAL_DISPLAY` branch and the `process.env.DISPLAY` fallback; if `AGENT_USE_REAL_DISPLAY` is defined, log `console.warn('⚠️  AGENT_USE_REAL_DISPLAY is no longer supported and is ignored')` once; `AGENT_HEADED` stays in config and is only logged
    - Log with an `[sandbox]` prefix: selected mode, display, each Xvfb attempt and failure with stderr tail, headless fallback reason, ignored env vars, final launch summary (`executablePath`, `headless`, args)
    - If Xvfb is unavailable and the headless launch also fails, throw `Error('Cannot start a sandbox browser: Xvfb unavailable (<reason>) and headless launch failed (<reason>)')`
    - Keep `dispose()` closing sandboxes and the browser and killing the Xvfb process it started
    - _Bug_Condition: isBugCondition(input) where usesUserVisibleDisplay OR xvfbStartFailedOrUnverified OR browserEnvLeaksRealSession OR xvfbBinaryMissingWithoutSafeFallback (design, Bug Details)_
    - _Expected_Behavior: displayKind IN {PrivateXvfb, Headless, Error}, no inherited display vars, Xvfb preferred when verified, selection logged (design, Property 1)_
    - _Preservation: AGENT_BROWSER_PATH, one context per service id, dispose() cleanup, AGENT_HEADED=false (design, Property 2)_
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 3.3, 3.4, 3.6, 3.7_

  - [x] 3.2 Add `apps/agent/src/sandbox/stealth.ts` and use it from `apps/agent/src/sandbox/browserSandbox.ts`
    - Export `STEALTH_INIT_SCRIPT` and `contextOptionsFor(mode, browserVersion)`
    - Headless mode: build the user agent from `browser.version()` as `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/<N> Safari/537.36` and pass it as the context `userAgent` so the request header and `navigator.userAgent` agree
    - Xvfb mode: no user agent or WebGL override (keeps the headed fingerprint)
    - Init script: define `webdriver` on `Navigator.prototype` as `undefined` and delete the instance property; ensure `window.chrome`; keep the existing permissions patch; in headless mode only, wrap `getParameter` on `WebGLRenderingContext` and `WebGL2RenderingContext` to replace a `SwiftShader` unmasked vendor/renderer with `Google Inc. (Intel)` / `ANGLE (Intel, Mesa Intel(R) UHD Graphics, OpenGL 4.6)`, and set `navigator.platform` to `Linux x86_64`
    - `BrowserSandbox.open()` receives the display mode from the manager through the constructor and applies `contextOptionsFor` and the init script instead of the inline patch
    - Keep CDP screencast and manual input code untouched
    - _Bug_Condition: isBugCondition(input) where automationSignalsExposed(input) (webdriver, HeadlessChrome UA, SwiftShader, UA/platform/WebGL mismatch)_
    - _Expected_Behavior: no_automation_signals(page) AND signalsConsistent(page) in PrivateXvfb and Headless (design, Property 1)_
    - _Preservation: Xvfb fingerprint unchanged, screencast and input unchanged (design, Property 2)_
    - _Requirements: 2.8, 2.9, 3.1, 3.2, 3.5_

  - [x] 3.3 Add the stealth integration check `apps/agent/src/sandbox/stealth.integration.test.ts`
    - Skip when no Chrome is found via `AGENT_BROWSER_PATH` or the Playwright install; skip the Xvfb case when Xvfb is missing
    - Launch the sandbox in Xvfb mode and in headless mode, serve a local page with `http.createServer`, and assert: `navigator.webdriver !== true`, UA has no `HeadlessChrome` and matches `Chrome/\d+`, WebGL renderer does not contain `SwiftShader`, `navigator.platform` matches the UA OS, request `User-Agent` header equals `navigator.userAgent`
    - Launch with `DISPLAY` and `WAYLAND_DISPLAY` set to bogus values and assert the browser still starts and `/proc/<pid>/environ` contains no host values
    - Assert `dispose()` leaves no Xvfb process or `/tmp/.X11-unix` socket behind
    - _Requirements: 2.3, 2.5, 2.8, 2.9, 3.6_

  - [x] 3.4 Update `.env.example`
    - Replace the stale `AGENT_HEADED` comment ("no separate OS window") with the real behavior: sandbox browsers always run on a private Xvfb display or headless, never on a user-visible window; `AGENT_HEADED` does not change display selection
    - Remove `AGENT_USE_REAL_DISPLAY` from the documentation (or mark it as ignored)
    - Check `README.md` and `.env` for other mentions of `AGENT_USE_REAL_DISPLAY` and fix them
    - _Requirements: 1.10, 2.6, 2.10_

  - [x] 3.5 Verify bug condition exploration test now passes
    - **Property 1: Expected Behavior** - Private display, selection order, no session leaks
    - **IMPORTANT**: Re-run the SAME test from task 1 - do NOT write a new test
    - The test from task 1 encodes the expected behavior; update only its imports or mock seams if the refactor moved them, without weakening assertions
    - Run `pnpm --filter @pmh/agent test`
    - **EXPECTED OUTCOME**: Test PASSES (confirms bug is fixed)
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10_

  - [x] 3.6 Verify preservation tests still pass
    - **Property 2: Preservation** - Unrelated launch and sandbox behavior
    - **IMPORTANT**: Re-run the SAME tests from task 2 - do NOT write new tests
    - Run `pnpm --filter @pmh/agent test`
    - **EXPECTED OUTCOME**: Tests PASS (confirms no regressions)
    - Confirm all tests still pass after fix (no regressions)
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7_

- [x] 4. Checkpoint - Ensure all tests pass
  - Run `pnpm --filter @pmh/agent typecheck` and `pnpm --filter @pmh/agent test`
  - Remind the user to restart the running agent so it picks up the new code and environment (root cause candidate: stale process)
  - Ensure all tests pass, ask the user if questions arise.
