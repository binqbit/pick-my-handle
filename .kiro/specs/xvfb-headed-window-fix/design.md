# Xvfb Headed Window Fix Bugfix Design

## Overview

`SandboxManager` (`apps/agent/src/sandbox/manager.ts`) is meant to run sandbox Chrome on a private Xvfb display. In practice it can open a window on the user's desktop, use the inherited `DISPLAY`, or launch a headless browser that exposes automation signals. The fix replaces `ensureDisplay()` with a verified display selection (Xvfb, then headless with stealth, then a clear error), builds the browser environment explicitly, removes the real-display mode, logs every decision, and adds a stealth check that runs in both modes.

## Glossary

- **Bug_Condition (C)**: A launch where a user-visible display could be used, Xvfb failure goes unnoticed, the browser env leaks the real session, or automation signals are exposed.
- **Property (P)**: The browser runs only on a verified private Xvfb or headless, never on a user-visible display, and exposes no automation signals.
- **Preservation**: Per-service contexts, CDP screencast, `AGENT_BROWSER_PATH`, and `dispose()` cleanup stay as they are.
- **ensureDisplay()**: Method in `manager.ts` that picks the display. It is replaced by `selectDisplay()`.
- **ensureBrowser()**: Method in `manager.ts` that calls `chromium.launch`.
- **BrowserSandbox.open()**: Method in `browserSandbox.ts` that creates the per-service context and applies init-script patches.
- **Private Xvfb**: An Xvfb process started by the agent on its own display number.

## Bug Details

### Bug Condition

The bug appears when a sandbox browser is launched and any of these holds: the display comes from the inherited environment, Xvfb did not start but its display is still used, the browser env carries session variables, or the page exposes automation signals.

**Formal Specification:**
```
FUNCTION isBugCondition(input)
  INPUT: input of type SandboxLaunchConfig  // env vars + host session state
  OUTPUT: boolean

  RETURN usesUserVisibleDisplay(input)        // inherited DISPLAY/WAYLAND_DISPLAY, or AGENT_USE_REAL_DISPLAY=true honored
      OR xvfbStartFailedOrUnverified(input)
      OR browserEnvLeaksRealSession(input)    // WAYLAND_DISPLAY, XAUTHORITY, NIXOS_OZONE_WL, XDG_SESSION_TYPE
      OR xvfbBinaryMissingWithoutSafeFallback(input)
      OR automationSignalsExposed(input)      // webdriver, HeadlessChrome UA, SwiftShader, UA/platform/WebGL mismatch
END FUNCTION
```

### Examples

- NixOS, `DISPLAY=:0`, `WAYLAND_DISPLAY=wayland-1`, `AGENT_HEADED=true`, Xvfb installed: Chrome opens on the desktop. Expected: it runs on the private Xvfb.
- `AGENT_USE_REAL_DISPLAY=true`, `DISPLAY=:0`: Chrome opens on the desktop. Expected: the flag is ignored with a warning and Xvfb is used.
- Xvfb exits at once (display number taken): the old code still passes the dead display to Chrome. Expected: retry on another number, then fall back to headless.
- No `DISPLAY`, no Xvfb, `AGENT_HEADED=true`: the old code computes `headless=false` and launches headed Chrome with no display. Expected: headless with stealth.
- Headless fallback: UA is `HeadlessChrome/N` and WebGL reports SwiftShader. Expected: real `Chrome/N` UA and no SwiftShader string.

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- The Xvfb fingerprint (real `Chrome/N` UA, real GPU) is not altered.
- Screencast streaming and manual input work as before.
- `AGENT_BROWSER_PATH` still selects the executable.
- One BrowserContext per service id.
- `dispose()` still closes sandboxes and the browser and kills Xvfb.
- `AGENT_HEADED=false` still never shows a window on a user-visible display.

**Scope:** Everything that is not a display selection, browser env, launch args, or stealth patch is untouched: sandbox actions, form agent, checkpoints, pipeline.

## Hypothesized Root Cause

Confirmed by reading `manager.ts` and `browserSandbox.ts`:

1. **Leaky env (primary for NixOS)**: `env: { ...process.env, DISPLAY: display }` keeps `WAYLAND_DISPLAY`, `XAUTHORITY`, `NIXOS_OZONE_WL` and `XDG_SESSION_TYPE`. The NixOS Chrome wrapper and Chrome's Ozone auto-detection can pick Wayland or the user's X session over the `DISPLAY` override.
2. **Unverified Xvfb**: `spawn(..., { stdio: 'ignore' })`, a fixed 700 ms sleep, no `exit`/`error` handler, and a random display number with no collision check. `this.display` is set even if the process is dead.
3. **Fallbacks onto the real display**: `if (!xvfbBin) return process.env.DISPLAY`, and the `AGENT_USE_REAL_DISPLAY === 'true'` branch return the user's display.
4. **Broken headless logic**: `headless = !display && !headed ? true : !display ? !headed : false` yields headed with no display when `headed=true`.
5. **Stealth gaps**: `open()` hides `webdriver` with a getter on the `navigator` instance (so `'webdriver' in navigator` still holds). It never touches the `HeadlessChrome` UA or the SwiftShader renderer, so the headless path is detectable. `--disable-infobars` and `--disable-features=IsolateOrigins,site-per-process` are unnecessary and alter the profile.
6. A stale, un-restarted agent process remains possible but cannot be checked from code. The logging added here makes it visible.

## Correctness Properties

Property 1: Bug Condition - Private display, selection order, no automation signals

_For any_ launch where the bug condition holds (isBugCondition returns true), the fixed launch SHALL end in exactly one of PrivateXvfb, Headless or Error. It SHALL NOT use `DISPLAY`, `WAYLAND_DISPLAY` or any session variable from the host. It SHALL choose PrivateXvfb whenever Xvfb is verified ready, otherwise Headless, otherwise throw a clear error. It SHALL ignore `AGENT_USE_REAL_DISPLAY` with a warning, SHALL log the selected mode, display and fallback reason, and in PrivateXvfb and Headless modes the page SHALL show no automation signals and consistent UA/platform/WebGL values.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10**

Property 2: Preservation - Unrelated launch and sandbox behavior

_For any_ launch where the bug condition does NOT hold, the fixed code SHALL behave as the original: same executable from `AGENT_BROWSER_PATH`, same per-service context isolation, same screencast and input handling, same `dispose()` cleanup, and the same headed fingerprint on Xvfb.

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7**

## Fix Implementation

### Changes Required

**File**: `apps/agent/src/sandbox/manager.ts`

1. **Replace `ensureDisplay()` with `selectDisplay()`** returning `{ kind: 'xvfb', display } | { kind: 'headless', reason }`, or throwing. Order: Xvfb, then headless, then error. The result is cached for the manager lifetime.
2. **`startXvfb()` with readiness check and retry**:
   - Locate the binary (`/run/current-system/sw/bin/Xvfb`, `/usr/bin/Xvfb`, then `Xvfb` on `PATH`). If the spawn emits `error` (ENOENT), treat Xvfb as unavailable.
   - Up to 5 attempts. Each picks a random display number in 99..598 and skips it if `/tmp/.X11-unix/X<n>` or `/tmp/.X<n>-lock` exists.
   - Spawn with `stdio: ['ignore', 'ignore', 'pipe']` and keep the last stderr lines.
   - Poll every 50 ms for up to 5 s for `/tmp/.X11-unix/X<n>`. Fail the attempt if the process emits `exit` or `error` first, kill it, and retry.
   - After the final failed attempt, log the stderr tail and fall through to headless.
   - Keep an `exit` listener that clears `this.xvfb` and the cached selection, so a later launch re-selects.
3. **`buildBrowserEnv(display?)`**: start from `process.env`, delete `DISPLAY`, `WAYLAND_DISPLAY`, `XAUTHORITY`, `XAUTHLOCALHOSTNAME`, `NIXOS_OZONE_WL`, `XDG_SESSION_TYPE`, `XDG_SESSION_ID`, `XDG_SESSION_CLASS`, `DBUS_SESSION_BUS_ADDRESS`, `GDK_BACKEND`, `QT_QPA_PLATFORM`, `OZONE_PLATFORM`, then set `DISPLAY=display` for Xvfb and `XDG_SESSION_TYPE=x11`. In headless mode `DISPLAY` stays unset. Add `--ozone-platform=x11` for Xvfb. Pass the result as `env` to `chromium.launch`.
4. **Launch flags**: Xvfb mode is `headless: false`. Headless mode is `headless: true` with `--headless=new` (Playwright's new headless, so the UA reports `Chrome/N` once the stealth override below applies). Remove `--disable-infobars` and `--disable-features=IsolateOrigins,site-per-process`. Keep `--disable-blink-features=AutomationControlled`, `--no-first-run`, `--no-default-browser-check`, `--window-size=1280,800`, and `ignoreDefaultArgs: ['--enable-automation']`. In headless mode add `--use-gl=angle --use-angle=swiftshader-webgl` only if a real GPU is not available; the WebGL vendor/renderer override lives in the stealth module (item 6).
5. **Remove real-display mode**: delete the `AGENT_USE_REAL_DISPLAY` branch and the `process.env.DISPLAY` fallback. If `AGENT_USE_REAL_DISPLAY` is defined, log `console.warn('⚠️  AGENT_USE_REAL_DISPLAY is no longer supported and is ignored')` once.
6. **Logging** (`console.log`/`console.warn` with an `[sandbox]` prefix, matching the existing console style): selected mode, display, Xvfb attempts and failures with stderr tail, reason for headless fallback, ignored env vars, and the final launch summary (`executablePath`, `headless`, args).
7. **Clear error**: if Xvfb is unavailable and launching headless also fails, throw `Error('Cannot start a sandbox browser: Xvfb unavailable (<reason>) and headless launch failed (<reason>)')`.

**File**: `apps/agent/src/sandbox/stealth.ts` (new)

8. Export `STEALTH_INIT_SCRIPT` and `contextOptionsFor(mode, browserVersion)`:
   - In headless mode, build the UA from `browser.version()` as `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/<N> Safari/537.36`, and pass it as the context `userAgent` so request headers and `navigator.userAgent` agree. In Xvfb mode no UA override is applied (preserves 3.1).
   - Init script: define `webdriver` on `Navigator.prototype` as `undefined` and delete the instance property; ensure `window.chrome`; keep the permissions patch. In both modes, wrap `WebGLRenderingContext`/`WebGL2RenderingContext` `getParameter` to replace a `SwiftShader` UNMASKED vendor/renderer with a Linux-consistent `Google Inc. (Intel)` / `ANGLE (Intel, Mesa Intel(R) UHD Graphics, OpenGL 4.6)` pair (a GPU-less Xvfb host also renders through SwiftShader). In headless mode only, set `navigator.platform` to `Linux x86_64` (consistent with the UA).

**File**: `apps/agent/src/sandbox/browserSandbox.ts`

9. `open()` takes the display mode (passed from the manager through the constructor) and applies `contextOptionsFor` and the init script from `stealth.ts` instead of the inline patch.

**File**: `.env.example`

10. Replace the stale `AGENT_HEADED` comment with: "Sandbox browsers always run on a private virtual display (Xvfb) or headless, never on a visible window. `true` is the same as `false` except the browser reports a headed fingerprint when Xvfb is available." (Final wording is set during implementation.) Remove `AGENT_USE_REAL_DISPLAY` from the docs.

**Open point:** with the Xvfb-first order, `AGENT_HEADED` no longer changes the display choice. The implementation keeps the config field but only logs it. If this is not wanted, `AGENT_HEADED=false` could force headless; that contradicts 2.4 and is not planned.

## Testing Strategy

### Validation Approach

First surface the bug on the unfixed code, then verify the fix and preservation. `apps/agent` has no test runner yet (vitest and fast-check exist only in `packages/core`). The fix adds `vitest` and `fast-check` as devDependencies of `apps/agent` plus a `test` script (`vitest --run`). Display selection is written as pure functions that take injected `spawn`, `exists` and `env` so they run without X or Chrome.

### Exploratory Bug Condition Checking

**Goal**: Show the bug on unfixed code and confirm or refute the root cause.

**Test Plan**: Run the cases below against the current `manager.ts` (with injected fakes where needed) and observe the failures.

**Test Cases**:
1. **Env leak**: with `WAYLAND_DISPLAY`, `XAUTHORITY`, `NIXOS_OZONE_WL` set, the `env` passed to `chromium.launch` still contains them (will fail on unfixed code).
2. **Dead Xvfb**: a fake Xvfb that exits immediately still yields a returned display (will fail on unfixed code).
3. **No Xvfb with `DISPLAY=:0`**: the returned display is `:0` (will fail on unfixed code).
4. **Real-display flag**: `AGENT_USE_REAL_DISPLAY=true` returns `$DISPLAY` (will fail on unfixed code).
5. **Headed with no display**: `headed=true`, no display, no Xvfb gives `headless=false` (will fail on unfixed code).
6. **Headless signals**: the headless fallback shows `HeadlessChrome` and SwiftShader (will fail on unfixed code; needs Chrome).

**Expected Counterexamples**: session variables reach the browser env, a dead display is reported as usable, and the inherited `DISPLAY` is returned. These match causes 1 to 4 in the root cause analysis. If test 1 passes on the unfixed code, re-check the NixOS wrapper behavior directly.

### Fix Checking

**Pseudocode:**
```
FOR ALL input WHERE isBugCondition(input) DO
  result := launchSandboxBrowser'(input)
  ASSERT result.displayKind IN {PrivateXvfb, Headless, Error}
     AND NOT usesInheritedDisplayVars(result.env)
     AND (xvfbVerifiedReady(input) IMPLIES result.displayKind = PrivateXvfb)
     AND (NOT xvfbUsable(input) IMPLIES result.displayKind IN {Headless, Error})
     AND selectionLogged(result)
END FOR
```

### Preservation Checking

**Pseudocode:**
```
FOR ALL input WHERE NOT isBugCondition(input) DO
  ASSERT launchSandboxBrowser(input) = launchSandboxBrowser'(input)
END FOR
```

**Testing Approach**: Property-based tests over generated environments and Xvfb outcomes, because the input space (env var combinations, Xvfb outcomes) is large.

**Test Plan**: Observe the unfixed code for `AGENT_BROWSER_PATH`, context creation and `dispose()`, then assert the same after the fix.

**Test Cases**:
1. **Executable path**: `executablePath` equals `AGENT_BROWSER_PATH` when set.
2. **Context isolation**: two services get two distinct BrowserContexts.
3. **Dispose**: `dispose()` kills the Xvfb process that was started and closes the browser.
4. **Xvfb fingerprint**: no UA or platform override is applied in Xvfb mode (only the SwiftShader WebGL masking).

### Unit Tests

- `selectDisplay`: Xvfb ready, Xvfb exits then a retry succeeds, all retries fail then headless, headless launch fails then a clear error, display number collision skipped.
- `buildBrowserEnv`: every session variable is removed, `DISPLAY` equals the private display, no `DISPLAY` in headless.
- `AGENT_USE_REAL_DISPLAY` set to `true`, `false` or any value: ignored and a warning logged.
- Logging: each branch emits the mode, display and reason.

### Property-Based Tests

- For any generated host env (any mix of `DISPLAY`, `WAYLAND_DISPLAY`, `XAUTHORITY`, `NIXOS_OZONE_WL`, `AGENT_USE_REAL_DISPLAY`, `AGENT_HEADED`) and any Xvfb outcome sequence, the browser env never contains a host display value, and the result kind follows the order Xvfb, then headless, then error.
- For any generated base env, `buildBrowserEnv` keeps non-session variables (for example `PATH`, `HOME`) unchanged.

### Integration Tests

- Stealth check (`stealth.integration.test.ts`, skipped when no Chrome is found via `AGENT_BROWSER_PATH` or the Playwright install; the Xvfb case is also skipped when Xvfb is missing): launch the sandbox in Xvfb mode and in headless mode, load a local `http.createServer` page, and assert: `navigator.webdriver !== true`, UA has no `HeadlessChrome` and matches `Chrome/\d+`, WebGL renderer does not contain `SwiftShader`, `navigator.platform` matches the UA OS, and the request `User-Agent` header equals `navigator.userAgent`.
- Launch with `DISPLAY` and `WAYLAND_DISPLAY` pointing at a bogus value and assert that the browser still starts and that its process environment (read from `/proc/<pid>/environ`) contains no host values.
- `dispose()` leaves no Xvfb process or `/tmp/.X11-unix` socket behind.
