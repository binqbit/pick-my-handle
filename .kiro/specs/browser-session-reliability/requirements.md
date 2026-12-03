# Requirements Document

## Introduction

Цей spec описує, як зробити браузерний шар `apps/agent` надійним для реальних користувачів, які входять у власні акаунти (Gmail, Instagram та ін.) через віддалений браузер. Спершу діагностується причина збоїв (середовище, втрата сесії/профілю, зміна мережевого виходу, сліди автоматизації), і лише потім змінюється інструментарій. Кожна зміна вводиться окремо й вимірюється.

Поточний стан коду (`apps/agent/src/sandbox/`):

- `SandboxManager.launchProfile` вже використовує `chromium.launchPersistentContext` з `userDataDir = <dataDir>/profiles/<viewKey>`, `viewport: null`, приватний Xvfb і мінімальні аргументи (без UA, fingerprint чи init-скриптів, окрім відновлення localStorage).
- `Screencast` (CDP `Page.startScreencast` + `Input.dispatchMouseEvent/KeyEvent/insertText`) створюється на WebSocket-з'єднання і закривається на `socket.close`, тоді як `SandboxManager` живе в драйвері.
- `clearStaleProfileLocks` знімає застарілі `SingletonLock`, але повного ексклюзивного замка профілю немає.
- Не задано `channel: 'chrome'` і `chromiumSandbox: true`. Профіль прив'язаний до `viewKey` вузла пайплайну, а не до користувацького workspace.
- `storageState` зберігається в `NodeSession` і відновлюється поверх профілю (`orchestrator.ts`, `openTransient` з `forceRestore`), тож застарілий знімок може перезаписати новішу сесію.
- Мережевий вихід, версії та реальні аргументи запуску не логуються як діагностичні дані.

## Glossary

- **Agent**: сервіс `apps/agent`, що запускає й контролює браузерні сесії.
- **Workspace**: робоча область одного користувача; володіє рівно одним постійним профілем Chrome.
- **Workspace_Profile**: постійний каталог профілю Chrome (`userDataDir`), що належить Workspace.
- **Browser_Session**: живий процес Chrome, запущений Agent для Workspace_Profile.
- **Sandbox_Manager**: компонент `SandboxManager`, що володіє Browser_Session і життєвим циклом Workspace_Profile.
- **Stream_Connection**: WebSocket-з'єднання, яким UI отримує відеопотік браузера й надсилає ввід.
- **Input_Forwarder**: компонент, що передає ввід користувача в Browser_Session (зараз `Screencast.input`).
- **Profile_Lock**: ексклюзивний замок, що не дозволяє двом процесам Chrome використовувати один Workspace_Profile.
- **Reconnect**: нове Stream_Connection до Browser_Session, що все ще працює.
- **Restore**: запуск нового процесу Chrome на наявному Workspace_Profile після завершення попереднього.
- **Egress_IP**: публічна IP-адреса, яку бачить цільовий сайт для Browser_Session.
- **Egress_Policy**: правило вибору мережевого виходу для Workspace.
- **Diagnostic_Matrix**: набір сценаріїв A–F для порівняння конфігурацій браузера.
- **Diagnostic_Record**: структурований запис про один збій у Diagnostic_Matrix.
- **Driver_Candidate**: альтернативний драйвер (Patchright, Rebrowser-Playwright), що підключається замість стандартного Playwright.
- **Transport_Candidate**: альтернативний віддалений дисплей/транспорт вводу (Neko, KasmVNC).
- **Environment_Profile**: набір параметрів середовища (UA, Client Hints, OS, шрифти, WebGL, viewport, locale).
- **Control_Config**: контрольна конфігурація: офіційний Chrome, окремий постійний профіль, headed на Xvfb, мінімум аргументів, без перевизначень відбитка.
- **Launch_Args**: фактичні аргументи командного рядка процесу Chrome.
- **Redactor**: компонент, що видаляє секрети з логів і знімків екрана.

## Requirements

### Requirement 1: Один Workspace — один постійний профіль Chrome

**User Story:** As a user, I want my workspace to keep one persistent Chrome profile, so that my logins and browser state survive across connections and restarts.

#### Acceptance Criteria

1. THE Sandbox_Manager SHALL associate each Workspace with exactly one Workspace_Profile, and each Workspace_Profile with exactly one Workspace.
2. WHEN the Agent starts a Browser_Session, THE Sandbox_Manager SHALL launch it with `launchPersistentContext`, `userDataDir` set to the Workspace_Profile path, `channel` set to `chrome`, `headless` set to false and `viewport` set to null.
3. THE Sandbox_Manager SHALL keep the Workspace_Profile and its contents unchanged when any Stream_Connection opens, closes or fails.
4. THE Sandbox_Manager SHALL NOT create a new browser context through `browser.newContext()` for a Workspace that already has a Workspace_Profile.
5. WHEN the Agent starts a Browser_Session, THE Sandbox_Manager SHALL acquire the Profile_Lock on the Workspace_Profile before Chrome is launched.
6. IF the Profile_Lock for a Workspace_Profile is already held by a live Browser_Session, THEN THE Sandbox_Manager SHALL reject the second launch without launching Chrome, return an error that names the Workspace and indicates the profile is in use, and leave the existing Browser_Session and the Profile_Lock unchanged.
7. IF a Profile_Lock is held by a process that no longer exists, THEN THE Sandbox_Manager SHALL release the stale lock, write one log entry that records the Workspace and the release, and continue the launch within 5 seconds of detecting the stale lock.
8. IF the Sandbox_Manager fails to acquire the Profile_Lock or Chrome fails to launch, THEN THE Sandbox_Manager SHALL release any Profile_Lock it acquired for that launch, return an error that names the Workspace and indicates the cause, and leave the Workspace_Profile contents unchanged.
9. WHEN the Browser_Session exits, whether by normal close, crash or termination, THE Sandbox_Manager SHALL release the Profile_Lock within 5 seconds of the exit.
10. THE Sandbox_Manager SHALL derive the Workspace_Profile path from the Workspace identifier only, so that the same Workspace identifier always yields the same path and no pipeline node key is used in the derivation.

### Requirement 2: Reconnect відновлює той самий живий браузер

**User Story:** As a user, I want a dropped video stream to reattach to my running browser, so that I do not lose tabs, logins or network identity.

#### Acceptance Criteria

1. WHEN a Stream_Connection closes, THE Agent SHALL keep the Browser_Session running with its process alive and its page state unchanged.
2. WHEN a Reconnect occurs for a Workspace with a running Browser_Session, THE Sandbox_Manager SHALL attach the new Stream_Connection to the existing Browser_Session and SHALL NOT create a new Browser_Session.
3. WHEN a Reconnect occurs, THE Agent SHALL preserve all open tabs (count, order and URL of each), the active tab and the Workspace_Profile (cookies, local storage and logins) of the Browser_Session.
4. WHEN a Reconnect occurs, THE Agent SHALL keep the Egress_IP of the Browser_Session identical to the Egress_IP observed before the Stream_Connection closed.
5. WHEN a Reconnect occurs, THE Agent SHALL send the current frame to the new Stream_Connection within 2 seconds of the new Stream_Connection being established.
6. WHEN a Stream_Connection closes, THE Agent SHALL stop the screencast and input listeners of that connection within 2 seconds, and SHALL keep the Browser_Session running.
7. WHEN a Reconnect is requested and the Browser_Session has exited, THE Sandbox_Manager SHALL perform a Restore from the Workspace_Profile instead of a Reconnect.
8. WHEN a Restore is performed, THE Agent SHALL notify the UI within 2 seconds that the Browser_Session was restarted, and the notification SHALL indicate that the previous open tabs and page state may not have been retained.
9. WHEN a Reconnect occurs while an action submitted before the disconnect has an unknown outcome, THE Agent SHALL report the current page state (active tab URL and the current frame) to the UI before accepting a repeated submission.
10. IF the Agent cannot attach the new Stream_Connection to the existing Browser_Session or complete a Restore, THEN THE Sandbox_Manager SHALL close the new Stream_Connection, SHALL notify the UI with an error indicating that the reconnect failed, and SHALL keep the Workspace_Profile unmodified.

### Requirement 3: Збереження сесії та storageState

**User Story:** As a user, I want my logins to persist across reconnects and restarts without stale data overwriting them, so that I do not repeat authentication.

#### Acceptance Criteria

1. THE Agent SHALL treat the Workspace_Profile as the primary source of session state.
2. THE Agent SHALL treat `storageState` as a fallback snapshot of cookies and localStorage only.
3. WHEN the Agent is about to restore a `storageState` snapshot AND the Workspace_Profile holds a session whose last-update timestamp is later than the snapshot capture timestamp, THE Agent SHALL skip restoring that snapshot, leave the Workspace_Profile session unchanged, and record the skip and both timestamps in the Diagnostic_Record log.
4. WHEN a `storageState` snapshot is restored, THE Agent SHALL record the snapshot capture timestamp (UTC, ISO 8601) and the restore reason in the Diagnostic_Record log within 1 second of the restore completing.
5. WHEN a snapshot is saved, THE Agent SHALL store the capture timestamp (UTC, ISO 8601) together with the snapshot.
6. THE Agent SHALL NOT rely on `storageState` to persist sessionStorage.
7. WHEN a Reconnect completes, THE Agent SHALL verify within 10 seconds that the target site still reports an authenticated state and SHALL log the result (preserved or lost) in the Diagnostic_Record log.
8. WHEN a Restore completes, THE Agent SHALL verify within 10 seconds that the target site still reports an authenticated state and SHALL log the result (preserved or lost) in the Diagnostic_Record log.
9. IF the authenticated state is lost after a Reconnect or Restore, THEN THE Agent SHALL log the loss with the step name, the Launch_Args and the Egress_IP in the Diagnostic_Record log, and SHALL leave the existing Workspace_Profile and stored `storageState` snapshot unmodified.
10. IF the verification in criterion 7 or 8 does not return a result within 10 seconds, THEN THE Agent SHALL log a verification-timeout entry with the step name and SHALL NOT treat the authenticated state as preserved.
11. IF restoring a `storageState` snapshot fails or the snapshot is unreadable, THEN THE Agent SHALL log a failure entry with the step name and the failure cause, and SHALL continue with the Workspace_Profile session unchanged.

### Requirement 4: Контрольна конфігурація браузера

**User Story:** As a maintainer, I want a minimal, auditable control configuration, so that failures can be compared against a clean baseline.

#### Acceptance Criteria

1. WHEN a Browser_Session is launched with the Control_Config, THE Control_Config SHALL launch official Google Chrome (not Chromium or a bundled Playwright browser build) in headed mode (headless disabled) on either a real display or Xvfb.
2. THE Control_Config SHALL use a Workspace_Profile whose user data directory is not shared with the Workspace_Profile of any other Workspace.
3. THE Control_Config SHALL pass to Chrome only Launch_Args from this closed set: window size, display backend and first-run suppression. Any other Launch_Arg SHALL NOT be passed, except the arguments that Playwright itself adds by default.
4. THE Control_Config SHALL NOT set a custom user agent, Client Hints, WebGL, canvas, fonts or `navigator` property overrides. The values observed in Chrome with the Control_Config SHALL equal the values of an unmodified official Google Chrome on the same host.
5. THE Control_Config SHALL NOT register init scripts, other than the localStorage restore script permitted by Requirement 3. The number of registered init scripts SHALL be 0, or 1 when that localStorage restore script is registered.
6. WHEN a Browser_Session is launched, THE Agent SHALL write to the log, within 5 seconds of launch, the Launch_Args actually passed to Chrome, the Chrome version and the Playwright version.
7. WHEN the Playwright version differs from the version recorded in the previous Browser_Session log, THE Agent SHALL derive the logged list of automation-related Launch_Args from the actual Chrome process arguments instead of from documented defaults.
8. IF the Agent cannot read the Chrome version, the Playwright version or the actual Chrome process arguments, THEN THE Agent SHALL log an error naming each unavailable item, SHALL keep the Browser_Session running, and SHALL mark the corresponding log field as unavailable instead of filling it with a documented default.

### Requirement 5: Справжній ввід користувача

**User Story:** As a user, I want my mouse and keyboard actions delivered as genuine input events, so that target sites treat my session as normal use.

#### Acceptance Criteria

1. WHEN the user presses and releases a key in the stream view, THE Input_Forwarder SHALL send a keydown event followed by a keyup event for the same key, in that order, within 100 ms of the user's corresponding physical key action.
2. WHEN the user presses and releases a mouse button in the stream view, THE Input_Forwarder SHALL send a mousePressed event followed by a mouseReleased event, in that order, with the same button identifier and with coordinates mapped to the Browser_Session page, within 100 ms of the user's corresponding physical action.
3. WHEN the user scrolls in the stream view, THE Input_Forwarder SHALL send a wheel event whose horizontal and vertical deltas equal the user's deltas, at the user's pointer coordinates, within 100 ms.
4. WHEN the user drags in the stream view, THE Input_Forwarder SHALL send one mousePressed event at the start point, one mouseMoved event for each pointer movement reported by the browser, in the order received, and one mouseReleased event at the end point, with the coordinates of each event equal to the user's pointer coordinates.
5. WHEN the user pastes text or commits text composed through an IME, THE Input_Forwarder SHALL insert the full text (up to 10,000 characters) into the focused element of the Browser_Session, with the characters in the same order and without alteration.
6. IF pasted or composed text exceeds 10,000 characters, THEN THE Input_Forwarder SHALL insert none of the text and SHALL show the user an error indicating that the text is too long.
7. WHEN the user focuses a field in the stream view, THE Input_Forwarder SHALL deliver all subsequent keyboard input to that field until the user focuses a different element or the Stream_Connection closes.
8. THE Input_Forwarder SHALL send each user input event with the timing and coordinates the user produced, with 0 ms of added delay beyond transport latency, 0 px of added coordinate offset, and no synthetic extra events.
9. IF the Stream_Connection is lost while the user is sending input, THEN THE Input_Forwarder SHALL discard input events that were not yet sent, SHALL NOT replay them after the connection is re-established, and SHALL show the user a connection-lost indication within 2 seconds.
10. WHILE the user controls the Browser_Session manually, THE Agent SHALL NOT call `element.click()` or `dispatchEvent` to simulate user actions.
11. WHEN a Stream_Connection is re-established after a submit action, THE Agent SHALL NOT re-submit the form until the result of the first submission has been checked, and the check SHALL conclude with one of the outcomes accepted, rejected, or undetermined within 30 seconds.
12. IF the result of the first submission is undetermined after 30 seconds, THEN THE Agent SHALL NOT re-submit the form and SHALL ask the user to confirm the outcome.

### Requirement 6: Цільовий сайт у власному origin і стрім зображення

**User Story:** As a user, I want target sites to run in their own origin inside real Chrome, so that logins work as they do in a normal browser.

#### Acceptance Criteria

1. WHEN the user starts a session for a target site, THE Agent SHALL load the target site's URL in its own top-level browsing context in a real Chrome instance, so that the page's origin (scheme, host, port) equals the target site's origin and differs from the origin of the application's pages.
2. WHILE a target site session is active, THE Agent SHALL deliver the browser view to the UI as a stream of video or image frames at a rate of at least 5 frames per second whenever the page content changes.
3. WHEN the target page content changes, THE Agent SHALL deliver the updated frame to the UI within 500 ms of the change under normal local-network conditions.
4. THE Agent SHALL NOT proxy, rewrite or embed target site HTML into the application's pages or iframes, so that no application page contains an iframe whose source is a target site and no target site response body is modified by the Agent.
5. IF the target site fails to load (network error, DNS failure, or no response within 30 seconds), THEN THE Agent SHALL stop the load attempt, send an error indication to the UI stating that the site could not be loaded, and keep the session available for the user to retry.
6. IF the frame stream is interrupted, THEN THE Agent SHALL notify the UI of the interruption within 5 seconds and keep the browser context open so the stream can resume without losing the page's login state.

### Requirement 7: Стабільний мережевий вихід

**User Story:** As a user, I want a stable network exit for my workspace, so that target sites do not see my location change during login.

#### Acceptance Criteria

1. THE Agent SHALL apply exactly one Egress_Policy per Workspace and SHALL NOT change that Egress_Policy for the lifetime of the Browser_Session.
2. WHEN a Browser_Session is launched or a Reconnect occurs, THE Agent SHALL query the external echo endpoint, determine the Egress_IP within 10 seconds, and write a log entry containing the Egress_IP and the Workspace identifier.
3. IF the external echo endpoint does not return an Egress_IP within 10 seconds or returns an invalid response, THEN THE Agent SHALL retry up to 2 more times, and if all attempts fail, SHALL log a failure entry with the Workspace identifier, notify the UI that the Egress_IP is unknown, and keep the Browser_Session running.
4. WHILE a personal authentication flow is in progress, THE Agent SHALL keep the Egress_IP unchanged and SHALL NOT rotate the Egress_IP.
5. IF the Egress_IP observed during a Browser_Session differs from the previously recorded Egress_IP, THEN THE Agent SHALL log the old and new values with the Workspace identifier and notify the UI within 5 seconds of detection.
6. WHERE a proxy is configured for a Workspace, THE Agent SHALL apply the same proxy configuration to the Browser_Session after every Restore, before the first network request of the restored Browser_Session.
7. IF the configured proxy cannot be applied after a Restore, THEN THE Agent SHALL NOT start network requests from the Browser_Session without the proxy, SHALL notify the UI of the failure, and SHALL preserve the stored Workspace data unchanged.

### Requirement 8: Узгоджене середовище браузера

**User Story:** As a maintainer, I want the browser environment to be internally consistent, so that target sites do not see contradictory signals.

#### Acceptance Criteria

1. WHEN a Browser_Session is launched, THE Agent SHALL use the user agent, Client Hints, OS, fonts, WebGL renderer, viewport and locale reported natively by the launched Chrome, without replacing any of these values.
2. THE Agent SHALL NOT copy the user's local browser user agent into the Browser_Session.
3. THE Agent SHALL NOT apply artificial overrides to any Environment_Profile value (user agent, Client Hints, OS, fonts, WebGL renderer, viewport, locale), including through launch arguments, injected scripts, or browser protocol emulation commands.
4. WHERE a locale or timezone is configured for a Workspace, THE Agent SHALL set the Browser_Session locale and timezone to the values associated with the country of the Egress_IP, so that the Browser_Session locale and timezone match that country.
5. WHEN a Browser_Session is launched, THE Agent SHALL log, within 5 seconds of the browser becoming ready, the user agent, Client Hints, OS, WebGL renderer, viewport, locale and timezone values read from the running browser.
6. IF the Egress_IP region cannot be determined, or no locale or timezone is associated with it, THEN THE Agent SHALL NOT launch the Browser_Session, SHALL report an error indicating that the Egress_IP region is unresolved, and SHALL leave the Workspace configuration unchanged.

### Requirement 9: Рідний мережевий стек і відсутність блокування ресурсів

**User Story:** As a user, I want the browser to use its own network stack with all web features working, so that sites that depend on cookies, storage, scripts and redirects behave normally.

#### Acceptance Criteria

1. THE Browser_Session SHALL perform 100% of its network requests to target sites through the browser's native network stack.
2. THE Agent SHALL NOT fetch target site resources in the backend and return them to the Browser_Session through `route.fulfill`, for any request in a Browser_Session.
3. THE Agent SHALL NOT route Browser_Session traffic through a TLS-terminating proxy that rewrites requests or responses.
4. THE Control_Config SHALL NOT enable resource blocking for any request whose resource type is image, font, stylesheet or script.
5. WHILE a Browser_Session is active, THE Control_Config SHALL keep cookies, localStorage, sessionStorage, JavaScript, service workers, popups, iframes, redirects and extensions enabled, so that a value written to cookies, localStorage or sessionStorage by a page is readable by that page on its next read within the same session, and a redirect chain of up to 20 hops is followed to its final URL.
6. WHEN a Browser_Session is launched, THE Agent SHALL write one log entry stating that 0 request interception routes are registered, before the first navigation of that Browser_Session.
7. IF a request interception route is registered in a Browser_Session after launch, THEN THE Agent SHALL write a log entry at warning level or higher that identifies the Browser_Session and states that an interception route was registered.

### Requirement 10: Безпечні налаштування запуску

**User Story:** As an operator, I want the browser to run with proper isolation, so that a compromised page cannot affect the host.

#### Acceptance Criteria

1. WHEN a Browser_Session is launched, THE Sandbox_Manager SHALL launch Chrome with `chromiumSandbox` set to true.
2. THE Sandbox_Manager SHALL NOT include `--no-sandbox` in the Launch_Args of any Browser_Session, including when Launch_Args are supplied or overridden through configuration or environment variables.
3. WHEN a Browser_Session is launched, THE Agent SHALL run the Chrome process under a user with a non-zero effective UID.
4. IF the Agent is started with an effective UID of 0, THEN THE Sandbox_Manager SHALL NOT start Chrome, SHALL fail the launch with an error indicating that running as root is not permitted, and SHALL create no Browser_Session.
5. IF the Chrome sandbox cannot start, THEN THE Sandbox_Manager SHALL NOT retry the launch with the sandbox disabled, SHALL fail the launch within 30 seconds with an error indicating that the sandbox failed to start, and SHALL create no Browser_Session.
6. WHEN a Browser_Session is launched, THE Agent SHALL write one log entry containing the Browser_Session identifier, the Chrome sandbox status (enabled or disabled), and the effective user name and UID of the Chrome process.
7. IF a launch fails under criterion 4 or 5, THEN THE Agent SHALL write one log entry containing the failure reason and the effective user name and UID.

### Requirement 11: Діагностична матриця

**User Story:** As a maintainer, I want to compare browser configurations in a fixed matrix, so that I find the cause of Gmail and Instagram failures before changing tools.

#### Acceptance Criteria

1. THE Diagnostic_Matrix SHALL define scenario A as local Chrome on the user's machine.
2. THE Diagnostic_Matrix SHALL define scenario B as plain Chrome on the server accessed through remote desktop without Playwright.
3. THE Diagnostic_Matrix SHALL define scenario C as the same Chrome as B with Playwright attached.
4. THE Diagnostic_Matrix SHALL define scenario D as the current production configuration.
5. THE Diagnostic_Matrix SHALL define scenario E as D with Patchright as the driver.
6. THE Diagnostic_Matrix SHALL define scenario F as D with Rebrowser-Playwright as the driver.
7. THE Diagnostic_Matrix SHALL include for each of scenarios A to F a reconnect-without-restart test and a restart-with-persisted-profile test, and SHALL record each test result as pass or fail for both Gmail and Instagram login.
8. IF a login failure occurs in a scenario, THEN THE Agent SHALL create a Diagnostic_Record containing the versions of the browser and driver, the Launch_Args, the profile identifier, the process identifier, the Egress_IP, the exact step at which the failure occurred, the error text and a redacted screenshot, and SHALL keep the Diagnostic_Record after the run ends.
9. THE Redactor SHALL remove all cookies, passwords and authorization headers from every Diagnostic_Record before the Diagnostic_Record is stored, and SHALL replace each removed value with a fixed placeholder.
10. IF the Redactor fails to redact a Diagnostic_Record, THEN THE Agent SHALL discard the unredacted Diagnostic_Record, SHALL NOT store it, and SHALL report an error indicating that redaction failed.
11. WHEN two scenarios are compared, THE Agent SHALL ensure that exactly one of driver, engine, fingerprint injector, Egress_IP, profile or input method differs between them, and the other five are identical.
12. IF a requested comparison between two scenarios differs in more than one of driver, engine, fingerprint injector, Egress_IP, profile or input method, THEN THE Agent SHALL reject the comparison and report an error naming the differing factors.
13. WHERE CreepJS or Rebrowser Bot Detector is used, THE Diagnostic_Matrix SHALL record their results as diagnostic data only, and a pass on either tool SHALL NOT count as a pass of the Gmail or Instagram login test.

### Requirement 12: Оцінка альтернативних драйверів і транспортів

**User Story:** As a maintainer, I want candidate drivers and transports evaluated under the same matrix, so that tool changes are justified by measurements.

#### Acceptance Criteria

1. WHEN a Driver_Candidate is selected through configuration, THE Agent SHALL use that driver for the run, and the selection SHALL require changes only to configuration and the driver module, with 0 changes to files outside the driver module.
2. IF the configured Driver_Candidate name is not one of the supported candidates, THEN THE Agent SHALL refuse to start the run, report an error indicating the unsupported driver name, and leave the previously configured driver unchanged.
3. WHERE Patchright (Apache-2.0) is selected, THE Agent SHALL run Diagnostic_Matrix scenario E and record in the evaluation report, for each of console events, error events and tracing, whether the behavior matches the baseline driver and a description of each difference observed.
4. WHERE Rebrowser-Playwright (MIT) is selected, THE Agent SHALL run Diagnostic_Matrix scenario F and record in the evaluation report whether `page.pause()` works (opens the inspector and resumes) and a description of the observed limitation.
5. WHERE a Driver_Candidate is selected, THE Agent SHALL load 0 JavaScript stealth plugins on top of that driver.
6. WHERE a Transport_Candidate (Neko, Apache-2.0, or KasmVNC, GPL-2.0) is evaluated, THE Agent SHALL run it as a remote display and input transport and record a pass or fail result with measured values for each criterion of Requirements 2, 5 and 6.
7. WHERE KasmVNC is evaluated, THE evaluation report SHALL state the GPL-2.0 licensing implications, including whether the KasmVNC code is distributed with the product and which GPL-2.0 obligations then apply.
8. WHERE Camoufox is evaluated, THE evaluation SHALL be a separate pilot started only after scenarios A–F have each been recorded as complete (pass or fail) in the evaluation report.
9. THE evaluation report SHALL list puppeteer-extra stealth, SeleniumBase, Nodriver, undetected-chromedriver, BotBrowser, CloakBrowser, BrowserBox and Browserless premium features as "not recommended for the first iteration", each with a stated reason.
10. WHEN a Driver_Candidate is adopted, THE Agent SHALL write the driver name and driver version as non-empty values into 100% of Diagnostic_Records created after adoption.
11. IF the driver version cannot be determined when a Diagnostic_Record is written, THEN THE Agent SHALL record the version as "unknown" in that Diagnostic_Record, keep the record, and continue the run.

### Requirement 13: Підтримувана автентифікація для поштових функцій

**User Story:** As a product owner, I want mail features to use supported authentication where possible, so that Gmail login blocks do not break them.

#### Acceptance Criteria

1. WHERE a feature reads or sends mail on behalf of the user, THE Agent SHALL support obtaining access through the Gmail API with OAuth, using only the OAuth scopes needed for reading and sending mail for that feature.
2. WHERE the Gmail API is configured for a Workspace, THE Agent SHALL use the Gmail API instead of browser automation of the Gmail interface for every mail read and send operation of that feature, and SHALL open no Gmail web interface page for these operations.
3. THE Agent SHALL store Gmail API tokens (access tokens and refresh tokens) outside logs and Diagnostic_Records, so that no log entry or Diagnostic_Record contains the token value in full or in part.
4. IF the Gmail API rejects a request because the access token is expired, THEN THE Agent SHALL refresh the token once using the stored refresh token and retry the request once.
5. IF the Gmail API access cannot be obtained or refreshed (OAuth consent is denied, the token is revoked, or the refresh fails), THEN THE Agent SHALL fail the mail operation within 30 seconds, report an error indicating that Gmail API authorization failed, and SHALL NOT fall back to browser automation of the Gmail interface.

### Requirement 14: Діагностичне логування без секретів

**User Story:** As a maintainer, I want session diagnostics that never leak credentials, so that logs are safe to share.

#### Acceptance Criteria

1. WHEN a Browser_Session starts, THE Agent SHALL write one log entry containing the Workspace identifier, the process identifier, the Workspace_Profile path, the Chrome version, the driver name and version, the Launch_Args and the Egress_IP.
2. IF the Egress_IP cannot be determined within 10 seconds, THEN THE Agent SHALL write the log entry from criterion 1 with the Egress_IP field marked as unavailable and SHALL continue the Browser_Session.
3. WHEN the Agent or any component passes text to a log or a screenshot to storage, THE Redactor SHALL remove from it every cookie value, password, authorization header value and one-time code before it is written, and SHALL replace each removed value with a fixed placeholder marker.
4. THE Redactor SHALL remove secret values from the Launch_Args field of the log entry from criterion 1 under the same rules as criterion 3, and SHALL keep the argument names.
5. IF the Redactor fails to process a screenshot within 5 seconds or returns an error, THEN THE Agent SHALL discard the unredacted screenshot without writing it to storage, SHALL write a log entry stating that redaction failed and identifying the Browser_Session, and SHALL continue the Browser_Session.
6. IF the Redactor fails to process a log entry, THEN THE Agent SHALL drop that entry without writing it, and SHALL write a log entry stating that redaction failed and identifying the Browser_Session and containing no content of the dropped entry.
