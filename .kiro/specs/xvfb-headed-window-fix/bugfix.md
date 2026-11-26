# Bugfix Requirements Document

## Introduction

The agent (`apps/agent`) launches Chrome for its Playwright sandboxes. The sandboxes are local and isolated, their view is streamed into the app by screencast, and the agent is meant to run on a server. Two requirements apply to every sandbox browser:

- **No visible window, ever.** A Chrome window must never open on a display a user can see (a real desktop, a Wayland or X session, or any user-session display). A server may have no display at all, so the sandbox must work with no `DISPLAY` set. Only an isolated virtual display (private Xvfb) or headless mode is allowed.
- **Not detectable as automated.** The sandbox browser must not reveal that an agent is driving it. This is why headed Chrome on a private Xvfb is preferred (real `Chrome/N` user agent, real GPU instead of SwiftShader), and why the headless fallback must apply the same stealth measures.

`SandboxManager.ensureDisplay()` is meant to start a private Xvfb display and point Chrome at it. In practice a real Chrome window still appears on the user's desktop (`DISPLAY=:0`). The user asked: "чому відкриває локальне хром-вікно, у нас же локальні sandboxи" (why does it open a local Chrome window when our sandboxes are local?).

Environment where this was observed: NixOS, only the `Xvfb` binary is installed (no `xvfb-run`), `AGENT_HEADED=true`, `AGENT_BROWSER_PATH=/run/current-system/sw/bin/google-chrome`.

Current code also contains paths that are not allowed under the new requirements: `AGENT_USE_REAL_DISPLAY=true` deliberately opens Chrome on the real desktop, and a missing Xvfb binary falls back to the inherited `DISPLAY`. The real-display mode is removed as a supported option. `AGENT_USE_REAL_DISPLAY` is ignored and a warning is logged when it is set.

The root cause of the unwanted window is not yet confirmed. Candidates:

- Xvfb fails to start, for example because the random display number is taken or the binary exits, and the failure is hidden by `stdio: 'ignore'` and a fixed 700 ms wait. The agent then reports a display that does not exist.
- The `env: { ...process.env, DISPLAY }` override passed to `chromium.launch` does not make the browser process use the private display. One possibility is that inherited variables such as `WAYLAND_DISPLAY`, `XAUTHORITY` or `NIXOS_OZONE_WL` make the NixOS Chrome wrapper pick the user's Wayland or X session.
- The running agent was not restarted, or did not pick up the environment, so it still runs older code or configuration.

Out of scope: IP reputation and the presence of CDP itself (the agent drives the browser over CDP and streams it by screencast). The stealth requirement covers only signals the browser exposes to page JavaScript and to request headers.

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN `AGENT_HEADED=true` THEN the system can open a visible Chrome window on the user's real desktop (`DISPLAY=:0`) instead of running it on a private virtual display.

1.2 WHEN the Xvfb process fails to start or exits early (for example a display number collision or a missing binary) THEN the system gives no error, because Xvfb output is discarded (`stdio: 'ignore'`) and its exit is not checked. It still treats the chosen display as usable and passes it to Chrome.

1.3 WHEN Chrome is launched with a `DISPLAY` override while the agent's environment also contains variables that select the user's session (for example `WAYLAND_DISPLAY`, `XAUTHORITY`, `NIXOS_OZONE_WL`) THEN the system lets the browser process attach to the real session, so the override has no effect.

1.4 WHEN the Xvfb binary cannot be found THEN the system silently falls back to the inherited `process.env.DISPLAY` and launches headed Chrome on the real desktop.

1.5 WHEN the sandbox display could not be set up as intended THEN the system does not log which display was selected or why, so the cause cannot be diagnosed.

1.6 WHEN `AGENT_USE_REAL_DISPLAY=true` and `DISPLAY` is set THEN the system deliberately launches Chrome on the real desktop display and does not start Xvfb.

1.7 WHEN the server has no `DISPLAY`, `WAYLAND_DISPLAY` or other session variable, and Xvfb is unavailable THEN the system has no defined outcome. It does not guarantee either a headless launch with stealth measures or a clear error.

1.8 WHEN the sandbox browser runs (headed on Xvfb or headless) THEN the system does not guarantee that automation signals are hidden. Nothing checks `navigator.webdriver`, the user agent (`HeadlessChrome`), the WebGL renderer (`SwiftShader`), or consistency between user agent, platform and WebGL. The headless fallback in particular exposes a `HeadlessChrome` user agent and a SwiftShader renderer.

1.9 WHEN the browser is launched THEN the system passes switches that can reveal or alter the automation profile (for example `--disable-infobars`, `--disable-features=IsolateOrigins,site-per-process`), and the set of removed default automation switches is not defined or verified.

1.10 WHEN a developer reads `.env.example` THEN the comment on `AGENT_HEADED=false` ("no separate OS window") is stale and misleading, and `AGENT_USE_REAL_DISPLAY` is still documented as a supported option.

### Expected Behavior (Correct)

2.1 WHEN a sandbox browser is launched in any mode THEN the system SHALL NOT open any window on a display a user can see. Running on a real desktop or user session is never an allowed outcome.

2.2 WHEN Xvfb is spawned THEN the system SHALL verify that it is ready (for example the X socket exists or the process is still alive), and SHALL retry with another display number if it exited. If it cannot be started, the system SHALL NOT report the display as usable and SHALL continue with the next option in the selection order (see 2.4).

2.3 WHEN Chrome is launched on the private Xvfb display THEN the system SHALL build the browser process environment explicitly. It SHALL set only the private `DISPLAY` and SHALL remove or override every variable that could select the user's real session (including `WAYLAND_DISPLAY`, `XAUTHORITY`, `NIXOS_OZONE_WL`, `XDG_SESSION_TYPE`), and SHALL pass an explicit X11 platform flag where needed.

2.4 WHEN the sandbox display is chosen THEN the system SHALL select in this order: (1) a private Xvfb display, which is preferred because it keeps the headed fingerprint; (2) otherwise headless mode with the stealth measures from 2.8; (3) otherwise a clear error. The system SHALL NOT use the inherited `DISPLAY`, `WAYLAND_DISPLAY` or any user-session variable at any step.

2.5 WHEN the agent runs with no `DISPLAY` set at all THEN the system SHALL still start the sandbox browser (private Xvfb, or headless if Xvfb is unavailable) without depending on any inherited display variable.

2.6 WHEN `AGENT_USE_REAL_DISPLAY` is set to any value (including `'true'`) THEN the system SHALL ignore it, SHALL log a warning that the real-display mode is no longer supported, and SHALL follow the selection order in 2.4. The real-display mode SHALL be removed from the code and documentation.

2.7 WHEN the sandbox display is chosen THEN the system SHALL log the selected mode (private Xvfb or headless), the display value if any, the reason for any fallback, and any Xvfb startup failure, so that an unexpected window or a fallback can be diagnosed.

2.8 WHEN the sandbox browser runs (headed on Xvfb or headless fallback) THEN the system SHALL NOT expose automation signals to pages, and SHALL keep them consistent in both modes. At minimum:
- `navigator.webdriver` is not `true` (hidden or absent);
- the user agent does not contain `HeadlessChrome` and reports a real `Chrome/N` version;
- the WebGL renderer does not report `SwiftShader`;
- the user agent, `navigator.platform` and the WebGL vendor/renderer are consistent with each other;
- no automation infobar is shown and default automation switches (for example `--enable-automation`) are removed where possible.

2.9 WHEN the stealth measures are applied THEN the system SHALL make them testable, for example through a check that launches the sandbox in each mode and evaluates the signals in 2.8 in a page and in the request headers, and fails if any signal is exposed.

2.10 WHEN the documentation is updated THEN `.env.example` SHALL be corrected: the stale `AGENT_HEADED=false` comment ("no separate OS window") SHALL describe the real behavior (private Xvfb or headless, never a user-visible window), and `AGENT_USE_REAL_DISPLAY` SHALL be removed or marked as ignored.

### Unchanged Behavior (Regression Prevention)

3.1 WHEN the private Xvfb mode is used THEN the system SHALL CONTINUE TO present a headed browser fingerprint (real `Chrome/N` user agent with no UA or platform override, non-SwiftShader WebGL renderer via SwiftShader masking that applies in both modes) rather than a headless one.

3.2 WHEN a sandbox is open THEN the system SHALL CONTINUE TO stream its live view to the app via CDP screencast and accept manual control input.

3.3 WHEN `AGENT_USE_REAL_DISPLAY` is unset or `'false'` THEN the system SHALL CONTINUE TO select the display by the order in 2.4, with no change in behavior. (The previous behavior of launching on the real desktop when the flag is `'true'` is intentionally removed; see 2.6.)

3.4 WHEN `AGENT_BROWSER_PATH` is set THEN the system SHALL CONTINUE TO launch that system browser executable (for example `/run/current-system/sw/bin/google-chrome` on NixOS).

3.5 WHEN multiple services use sandboxes THEN the system SHALL CONTINUE TO use one isolated BrowserContext per service id, with no shared cookies or credentials.

3.6 WHEN the agent shuts down (`dispose()`) THEN the system SHALL CONTINUE TO close all sandboxes and the browser and terminate the Xvfb process it started.

3.7 WHEN `AGENT_HEADED=false` THEN the system SHALL CONTINUE TO run without opening any window on a user-visible display.

## Bug Condition

```pascal
FUNCTION isBugCondition(X)
  INPUT: X of type SandboxLaunchConfig  // env vars + host session state
  OUTPUT: boolean

  RETURN usesUserVisibleDisplay(X)            // inherited DISPLAY, WAYLAND_DISPLAY, or AGENT_USE_REAL_DISPLAY=true honored
      OR xvfbStartFailedOrUnverified(X)
      OR browserEnvLeaksRealSession(X)        // WAYLAND_DISPLAY / XAUTHORITY / NIXOS_OZONE_WL etc.
      OR xvfbBinaryMissingWithoutSafeFallback(X)
      OR automationSignalsExposed(X)          // webdriver, HeadlessChrome UA, SwiftShader, UA/platform/WebGL mismatch
END FUNCTION
```

```pascal
// Property: Fix Checking - No user-visible window, selection order, stealth
FOR ALL X WHERE isBugCondition(X) DO
  result ← launchSandboxBrowser'(X)
  ASSERT result.displayKind IN {PrivateXvfb, Headless, Error}
     AND no_window_on_user_visible_display(result)
     AND NOT usesInheritedDisplayVars(result)                      // DISPLAY, WAYLAND_DISPLAY, session vars
     AND (X.xvfbAvailable AND xvfbVerifiedReady(X) IMPLIES result.displayKind = PrivateXvfb)
     AND (NOT xvfbUsable(X) IMPLIES result.displayKind IN {Headless, Error})
     AND (result.displayKind = Error IMPLIES clearErrorReported(result))
     AND (X.AGENT_USE_REAL_DISPLAY set IMPLIES warningLogged(result) AND realDisplayNotUsed(result))
     AND (result.displayKind IN {PrivateXvfb, Headless} IMPLIES
            no_automation_signals(result.page) AND signalsConsistent(result.page))
     AND selectionLogged(result)
END FOR
```

```pascal
// Property: Preservation Checking
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT launchSandboxBrowser(X) = launchSandboxBrowser'(X)
END FOR
```

Counterexamples:
- On NixOS with `DISPLAY=:0`, `AGENT_HEADED=true` and only `Xvfb` installed, a sandbox launch opens a visible Chrome window on the desktop.
- With `AGENT_USE_REAL_DISPLAY=true` and `DISPLAY=:0`, the sandbox opens Chrome on the real desktop.
- On a server with no `DISPLAY` and no Xvfb, the headless fallback reports a `HeadlessChrome` user agent and a SwiftShader WebGL renderer.

Out of scope: IP reputation and the presence of CDP.
