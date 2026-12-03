# Implementation Plan: Browser Login Flow and Manual Navigation

## Overview

Implementation language: TypeScript (matches the design, the existing monorepo, `vitest` and `fast-check`). Work proceeds bottom-up: shared protocol types in `packages/core`, then agent goal selection in the Orchestrator, then `BrowserSandbox` history/navigation, then Orchestrator manual control and `server.ts` wiring, then the web `NavigationBar`/`SandboxView`, and finally integration checkpoints. Each step builds on the previous ones and ends by wiring the pieces together.

## Tasks

- [x] 1. Core navigation protocol types (packages/core)
  - [x] 1.1 Add navigation protocol types to `packages/core/src/types.ts`
    - Add `NavigationCommand` (`back` | `forward` | `reload` | `goto` with `url`) and `NavigationState` (`service`, `url`, `canGoBack`, `canGoForward`, `loading`)
    - Extend `UiToAgent` with `navigate`, `takeoverNode`, `handBackNode`
    - Extend `AgentToUi` with `navigationState`, `navigationError`, `controlState`
    - Extend `parseCommand` (and any exhaustive switches) to accept the new `UiToAgent` variants
    - Export the new types from the package entry point
    - _Requirements: 5.1, 5.2_

  - [x]* 1.2 Write property tests for navigation protocol round-trips
    - File: `packages/core/src/types.prop.navigationRoundtrip.test.ts`
    - **Property 21: Navigation command round-trip**
    - **Property 22: Navigation state round-trip**
    - **Validates: Requirements 5.8, 5.9**

- [x] 2. Agent goal selection, correction loop, and create-account guard (apps/agent)
  - [x] 2.1 Implement `resolveEmailGoal` and use it to seed the Email_Node goal
    - Add exported pure `resolveEmailGoal(prep)` to `apps/agent/src/pipeline/orchestrator.ts` (`emailLogin` > `existingEmail` > signup)
    - Replace the `if (prep.emailLogin)` seeding in `start()` and `advanceNode()` with a single call to `resolveEmailGoal`, seeding `this.override` with goal and identifier
    - Ensure `urlForNode` returns the provider sign-in URL for `login` (Gmail: `https://accounts.google.com/signin/v2/identifier?service=mail`) and the sign-up/default URL for `signup`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6_

  - [x]* 2.2 Write property tests for email goal and sign-in URL resolution
    - File: `apps/agent/src/pipeline/orchestrator.prop.emailGoal.test.ts`
    - **Property 1: Email goal and identifier precedence**
    - **Property 2: Sign-in URL resolution never opens the sign-up URL**
    - **Validates: Requirements 1.1, 1.2, 1.3, 1.4, 1.5, 1.6**

  - [x] 2.3 Implement chat sign-in override scoping and sign-in failure/no-identifier handling
    - Chat "sign in" request sets the goal to `login` for the affected node only and leaves other nodes unchanged
    - If the sign-in URL cannot be opened within 30 seconds, mark the node `failed`, report a provider-named "sign-in page unreachable" error, and keep goal `login` and stored override values unchanged
    - If goal is `login` and no identifier is available, do not navigate, report a "no account identifier" error, and leave the node in its prior state
    - _Requirements: 1.7, 1.8, 1.9_

  - [x]* 2.4 Write property tests for override scoping and sign-in error handling
    - File: `apps/agent/src/pipeline/orchestrator.prop.signInOverride.test.ts`
    - **Property 3: Chat sign-in override is node-local**
    - **Property 4: Failed sign-in navigation preserves state**
    - **Property 5: No identifier blocks sign-in without side effects**
    - **Validates: Requirements 1.7, 1.8, 1.9**

  - [x] 2.5 Implement the create-account control guard
    - Add `isCreateAccountControl(label)` in `apps/agent/src/pipeline/decision/consent.ts` using an anchored regex like `isConsentLabel` (sign up, create account, register, join)
    - Consult it in `clickNext`/the planner so that no matching control is activated while the node goal is `login`
    - _Requirements: 2.2_

  - [x]* 2.6 Write property test for the create-account guard
    - File: `apps/agent/src/pipeline/decision/consent.prop.createAccount.test.ts`
    - **Property 7: Create-account controls are never clickable while logging in**
    - **Validates: Requirements 2.2**

  - [x] 2.7 Implement account-creation page detection and the correction loop
    - Add exported pure `isAccountCreationPage(url, provider)` to `orchestrator.ts`
    - Add `MAX_CORRECTION_ATTEMPTS = 2` and `correctionAttempts: Map<string, number>`
    - On each drive turn with goal `login` on an account-creation page, navigate to the provider sign-in URL within 30 seconds and increment the counter by exactly 1
    - When attempts exceed 2, pause the node as `needsHuman`, name the provider in the message, and preserve node state and Sandbox session
    - _Requirements: 2.1, 2.3_

  - [x]* 2.8 Write property tests for the correction loop
    - File: `apps/agent/src/pipeline/orchestrator.prop.correction.test.ts`
    - **Property 6: Account-creation pages trigger exactly one correction per detection**
    - **Property 8: Correction-attempt threshold pauses the node unchanged**
    - **Validates: Requirements 2.1, 2.3**

  - [x] 2.9 Implement the "account does not exist" yes/no flow
    - When sign-in fails because the provider reports the account does not exist, pause the node and ask the user whether to create a new account
    - Create an account only on an exact "yes"; "no", any other answer, or no answer within 10 minutes keeps the node paused and creates nothing
    - _Requirements: 2.4, 2.5_

  - [x]* 2.10 Write property test for the explicit-yes rule
    - File: `apps/agent/src/pipeline/orchestrator.prop.accountExistsAnswer.test.ts`
    - **Property 9: Account creation requires an explicit "yes"**
    - **Validates: Requirements 2.4, 2.5**

- [x] 3. Checkpoint - Goal selection complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. BrowserSandbox history and navigation (apps/agent)
  - [x] 4.1 Add history tracking and navigation state to `BrowserSandbox`
    - In `apps/agent/src/sandbox/browserSandbox.ts` add `historyStack`/`historyCursor`, recorded from main-frame `framenavigated` (same guard as `observeNavigations`)
    - Implement `navigationState(service)` with `canGoBack = cursor > 0`, `canGoForward = cursor < length - 1`, and `loading`
    - A new navigation while `cursor < length - 1` truncates forward entries
    - _Requirements: 4.10, 4.11, 5.2, 5.7_

  - [x] 4.2 Implement `BrowserSandbox.navigate(service, cmd)`
    - Validate `goto` URLs (http/https case-insensitive, 1 to 2048 chars, parseable by `URL`) before calling `page.goto`; invalid URLs never reach Playwright
    - Check `canGoBack`/`canGoForward` before `page.goBack()`/`page.goForward()`
    - `reload` calls `page.reload()` and leaves the cursor and URL unchanged
    - Apply a 30-second timeout; return `{ ok, error?, state }`; update cursor/URL only on success; never touch cookies or storage
    - _Requirements: 3.4, 3.5, 4.2, 4.3, 4.4, 4.5, 4.8, 5.5, 5.6, 6.2, 6.5_

  - [x]* 4.3 Write property tests for history and goto validation
    - File: `apps/agent/src/sandbox/browserSandbox.prop.history.test.ts`
    - **Property 15: History navigation availability is consistent with the tracked cursor**
    - **Property 16: Reload preserves history position**
    - **Property 20: Invalid goto URLs are rejected before navigation**
    - **Validates: Requirements 4.2, 4.3, 4.4, 4.10, 4.11, 5.5, 5.6**

  - [x]* 4.4 Write property test for storage preservation
    - File: `apps/agent/src/sandbox/browserSandbox.prop.storagePreservation.test.ts`
    - **Property 23: Navigation commands preserve storage except for page-driven changes**
    - **Validates: Requirements 6.2, 6.5**

  - [x] 4.5 Publish navigation state from the screencast layer and stop it on close
    - In `apps/agent/src/sandbox/screencast.ts` / `manager.ts` emit `navigationState` within 1 second of any URL, history, or loading change for services with an open Sandbox_View
    - Expose a `shouldSendNavigationState(serviceKey)` predicate that becomes false when that view closes and stays true for other open views
    - _Requirements: 5.7, 6.3_

  - [x]* 4.6 Write property test for close-stops-state
    - File: `apps/agent/src/sandbox/screencast.prop.closeStopsState.test.ts`
    - **Property 24: Closing a Sandbox_View stops its state messages without affecting others**
    - **Validates: Requirements 6.3**

- [x] 5. Orchestrator manual control and server wiring (apps/agent)
  - [x] 5.1 Implement Manual_Control state in the Orchestrator
    - Add `manualControl: Set<string>` and `manualGoalAtTakeover: Map<string, 'login' | 'signup'>`
    - `takeoverNode(nodeId)`: add to the set, record the current goal, make `advanceNode` return early (like the `paused` gate) within 1 second, and emit `controlState`
    - `handBackNode(nodeId)`: remove from the set, restore the goal recorded at takeover, and re-evaluate the current page through the existing `reconcileNode` path before any agent action is dispatched
    - If the Sandbox is unavailable, leave all control maps untouched and return an error
    - A failed manual navigation must not change the control mode
    - _Requirements: 3.2, 3.3, 3.5, 3.6, 3.7, 3.8_

  - [x]* 5.2 Write property tests for Manual_Control
    - File: `apps/agent/src/pipeline/orchestrator.prop.manualControl.test.ts`
    - **Property 10: Manual Control silences the agent for that node**
    - **Property 11: Failed manual navigation preserves Manual Control**
    - **Property 12: Hand-back preserves the goal recorded at takeover**
    - **Property 13: No agent action precedes post-handback evaluation**
    - **Property 14: Unavailable Sandbox leaves control state untouched**
    - **Validates: Requirements 3.2, 3.3, 3.5, 3.6, 3.7, 3.8**

  - [x] 5.3 Wire navigation and takeover messages into `server.ts` and the Sandbox manager
    - Handle `navigate` in `apps/agent/src/server.ts`: look up the Sandbox via the manager; if absent, send `navigationError` naming the service and mutate nothing
    - Otherwise call `BrowserSandbox.navigate`, send `navigationState` within 2 seconds, or `navigationError` on failure (session stays open and streaming)
    - Handle `takeoverNode`/`handBackNode` by delegating to the Orchestrator
    - Keep existing input forwarding (`ScreencastManager.input`) and pause/resume behavior unchanged
    - _Requirements: 3.1, 3.4, 4.8, 5.3, 5.4, 6.1, 6.4, 6.5_

  - [x]* 5.4 Write property test for unknown-sandbox rejection
    - File: `apps/agent/src/sandbox/manager.prop.navigation.test.ts`
    - **Property 19: Unknown-sandbox navigation commands are rejected without side effects**
    - **Validates: Requirements 5.4**

- [x] 6. Web Navigation_Bar and SandboxView (apps/web)
  - [x] 6.1 Implement `normalizeAndValidateUrl` and the address-field editing gate
    - Add exported pure `normalizeAndValidateUrl(raw)` in `apps/web/src/components/SandboxView.tsx`: prefix `https://` when no scheme, accept only http/https, 1 to 2048 chars
    - Add a pure helper that returns the next Address_Field value from `(incomingUrl, editing, draft)`
    - _Requirements: 4.5, 4.6, 4.7, 4.9_

  - [x]* 6.2 Write property tests for URL normalization and the editing gate
    - File: `apps/web/src/components/SandboxView.prop.urlNormalize.test.tsx`
    - **Property 17: Address_Field normalize-and-validate is total and correct**
    - **Property 18: Address_Field reflects live URL only while not editing**
    - **Validates: Requirements 4.5, 4.6, 4.7, 4.9**

  - [x] 6.3 Build the `NavigationBar` component
    - Back/Forward buttons disabled from `canGoBack`/`canGoForward`, Reload button, controlled Address_Field with `draftValue` and `editing`
    - On submit: valid URL sends a `goto` command and clears the error; invalid URL shows an inline error, sends nothing, and keeps the user's text
    - Show navigation errors while keeping the bar usable
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.7, 4.8, 4.10, 4.11_

  - [x] 6.4 Wire `NavigationBar` into `SandboxView`
    - Render the bar above the `pmh-sv-scroll` canvas area
    - Subscribe to `navigationState`/`navigationError`/`controlState` filtered by `service` and keep the latest state and error
    - Send `{ type: 'navigate', service, command }` through the existing send path
    - Add Alt+Left/Alt+Right shortcuts (same commands as the buttons, no-op when no history) and Ctrl+L/Cmd+L to focus and select the Address_Field
    - Show a "Sandbox unavailable" error when takeover/hand-back fails
    - _Requirements: 3.1, 3.5, 3.8, 4.1, 4.9, 4.12, 4.13_

  - [x]* 6.5 Write unit tests for the Navigation_Bar UI
    - Renders all four controls above the screencast
    - Alt+Left/Alt+Right map to back/forward commands; Ctrl+L/Cmd+L focuses and selects the Address_Field
    - Invalid input shows an error and sends no command
    - _Requirements: 4.1, 4.7, 4.12, 4.13_

- [x] 7. Integration and wiring
  - [x]* 7.1 Write integration tests for end-to-end flows and non-regression
    - `urlForNode` returns the exact Gmail sign-in URL for `gmail` + `login` (Req 1.3)
    - Mocked 30-second sign-in navigation timeout leaves the Email_Node `failed` with the right message (Req 1.8)
    - Navigation state is emitted within 2 seconds of a command and within 1 second of a history/URL/loading change (Req 5.3, 5.7)
    - A failing navigation surfaces a Navigation_Bar error and keeps the bar usable (Req 4.8, 6.5)
    - Opening a Sandbox_View still shows the first frame and forwards input as before (Req 3.1, 6.1)
    - Pause/resume yields the same status with and without an open Sandbox_View (Req 6.4)
    - _Requirements: 1.3, 1.8, 3.1, 4.8, 5.3, 5.7, 6.1, 6.4, 6.5_

- [x] 8. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties (fast-check, at least 100 runs each, tagged `**Feature: browser-login-flow-and-manual-navigation, Property N: ...**`)
- Unit and integration tests validate examples, timing bounds, and non-regression

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "2.1", "2.5", "4.1", "6.1"] },
    { "id": 2, "tasks": ["2.2", "2.3", "2.6", "4.2", "6.2", "6.3"] },
    { "id": 3, "tasks": ["2.4", "2.7", "4.3", "4.4", "4.5", "6.4"] },
    { "id": 4, "tasks": ["2.8", "2.9", "4.6", "6.5"] },
    { "id": 5, "tasks": ["2.10", "5.1"] },
    { "id": 6, "tasks": ["5.2", "5.3"] },
    { "id": 7, "tasks": ["5.4", "7.1"] }
  ]
}
```
