# Design Document

## Overview

This feature changes three cooperating parts of PickMyHandle:

1. **Goal selection** (apps/agent `Orchestrator`): decide `login` vs `signup` for the Email_Node from `PreparationConfig`, independent of whether `emailLogin` credentials were given — an `existingEmail` alone must also select `login`.
2. **Manual control** (apps/agent sandbox/screencast + `Orchestrator`): a user-driven mode where the Agent is fully silent on a Sandbox, and a typed navigation protocol (`packages/core`) that lets the Sandbox_View drive the Sandbox's browser history/URL directly instead of relying only on raw mouse/keyboard forwarding.
3. **Navigation_Bar** (apps/web `SandboxView`): back/forward/reload/address-bar controls that send the new navigation commands and render the new navigation state.

The existing architecture already has the right seams for this: `Orchestrator.urlForNode` already branches on a per-node `goal`/override; `ScreencastManager`/`Screencast` already proxy raw input over CDP; `UiToAgent`/`AgentToUi` in `packages/core` already carry the sandbox-view messages. This design extends those seams rather than replacing them.

## Architecture

```mermaid
flowchart LR
    subgraph Web["apps/web"]
        SV[SandboxView]
        NB[Navigation_Bar]
        NB --> SV
    end
    subgraph Core["packages/core"]
        NC[NavigationCommand]
        NS[NavigationState]
    end
    subgraph Agent["apps/agent"]
        SRV[server.ts WS handler]
        ORCH[Orchestrator]
        SC[Screencast / ScreencastManager]
        BS[BrowserSandbox]
    end

    SV -- "goto/back/forward/reload (NavigationCommand)" --> SRV
    SRV --> ORCH
    ORCH -- "Manual_Control gate" --> SC
    SC -- "Page.navigate / history ops" --> BS
    BS -- "Page.frameNavigated, canGoBack/Forward" --> SC
    SC -- "NavigationState" --> SRV
    SRV -- "navigationState" --> SV
    NC -. "typed over WebSocket" .- SRV
    NS -. "typed over WebSocket" .- SRV
```

### Goal selection flow (Requirement 1)

```mermaid
flowchart TD
    A[Pipeline_Node starts: Email_Node] --> B{emailLogin present?}
    B -- yes --> C[identifier = emailLogin, goal = login]
    B -- no --> D{existingEmail present?}
    D -- yes --> E[identifier = existingEmail, goal = login]
    D -- no --> F[goal = signup, identifier = none]
    C --> G[open provider sign-in URL]
    E --> G
    F --> H[open provider sign-up URL]
```

This is a pure function of `PreparationConfig` (`resolveEmailGoal`, see Components below) called once, up front, before `urlForNode` is ever invoked — closing the gap where `existingEmail` alone currently falls through to `signup`.

### Manual Control & correction loop (Requirements 2, 3)

```mermaid
stateDiagram-v2
    [*] --> AgentDriving
    AgentDriving --> Correcting: wrong page detected (goal mismatch)
    Correcting --> AgentDriving: corrected within 2 attempts
    Correcting --> PausedForHuman: 2 attempts exhausted
    AgentDriving --> ManualControl: user takeover
    PausedForHuman --> ManualControl: user takeover
    ManualControl --> ReEvaluating: user hands back
    ReEvaluating --> AgentDriving: evaluation complete
    PausedForHuman --> [*]: node abandoned
```

While in `ManualControl`, the Orchestrator's per-node drive loop (`advanceNode`) is gated exactly like the existing `paused` flag gates it today (`shouldStop`), so no agent action (navigation/click/fill) is dispatched to that node's Sandbox. The Navigation_Bar's commands are the *only* thing allowed to move the Sandbox during this state, alongside raw input already proxied by `ScreencastManager.input`.

## Components and Interfaces

### 1. `packages/core/src/types.ts` — navigation protocol (Requirement 5)

New types, added next to `SandboxInput`/`UiToAgent`/`AgentToUi`:

```typescript
/** A browser-navigation command the UI sends for a Sandbox (Requirement 5.1). */
export type NavigationCommand =
  | { kind: "back" }
  | { kind: "forward" }
  | { kind: "reload" }
  | { kind: "goto"; url: string }; // url: 1..2048 chars, validated by the Agent

/** Live navigation state the Agent reports back for a Sandbox (Requirement 5.2). */
export interface NavigationState {
  service: ServiceId;
  url: string; // 1..2048 chars
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
}
```

Added as new variants of the existing unions:

```typescript
// UiToAgent
| { type: "navigate"; service: ServiceId; command: NavigationCommand }

// AgentToUi
| { type: "navigationState"; state: NavigationState }
| { type: "navigationError"; service: ServiceId; reason: string }
```

These piggyback on the existing single JSON-message-per-line WebSocket protocol (`parseCommand` / `send` in `server.ts`), so no transport change is needed — `JSON.parse`/`JSON.stringify` round-trip is the serialization boundary tested by Requirement 5.8/5.9.

### 2. `apps/agent/src/sandbox/browserSandbox.ts` — history-aware navigation

`BrowserSandbox` gets a small navigation surface built on Playwright's `Page` history APIs and the existing `observeNavigations` plumbing:

```typescript
interface NavResult { ok: boolean; error?: string; state: NavigationState }

class BrowserSandbox {
  // existing members …
  async navigate(service: ServiceId, cmd: NavigationCommand): Promise<NavResult>;
  navigationState(service: ServiceId): NavigationState; // canGoBack/Forward via page.evaluate(() => history.length) is insufficient (SPA pushState), so it is tracked from Playwright's own back()/forward() capability flags, see below.
}
```

Implementation notes:
- Playwright's `Page` does not expose `canGoBack()`/`canGoForward()` directly. The design tracks history position itself: each successful `goto`/link-navigation increments a cursor in a local history stack recorded from `page.on('framenavigated', …)` (main frame only, same guard `observeNavigations` already uses), and `back`/`forward` move the cursor. `canGoBack = cursor > 0`, `canGoForward = cursor < stack.length - 1`. This keeps the state deterministic and testable without depending on real browser history internals.
- `goto` validates the URL (scheme `http`/`https` case-insensitively, 1–2048 chars, parseable via the `URL` constructor) **before** calling `page.goto`; an invalid URL never reaches Playwright (Requirement 5.5).
- `back`/`forward` check the tracked `canGoBack`/`canGoForward` before calling `page.goBack()`/`page.goForward()` (Requirement 5.6).
- `reload` calls `page.reload()` and leaves the history cursor untouched (Requirement 4.4).
- Failures (navigation timeout, DNS error, non-2xx/3xx final response) are caught and reported as `{ ok: false, error }`; the history cursor and current URL are only updated on success (Requirement 3.5, 4.8).

### 3. `apps/agent/src/sandbox/manager.ts` / `screencast.ts` — Manual_Control state

`ScreencastManager` already owns the per-service `Screencast` instances used for the live view. It gains a `manualControl: Set<ServiceId>` (or the Orchestrator keeps this — see below) so that `server.ts` knows whether to accept `navigate`/`sandboxInput` messages independent of what the Agent driver is doing.

Ownership decision: **Manual_Control is tracked by the Orchestrator**, not the transport layer, because it is pipeline-node state that must survive UI reconnects and gate the decision-pipeline drive loop (`advanceNode`), not just input forwarding. This reuses the existing `paused`/`waiting` fields' pattern:

```typescript
// Orchestrator (apps/agent/src/pipeline/orchestrator.ts)
private manualControl = new Set<string>(); // nodeIds currently user-controlled
private manualGoalAtTakeover = new Map<string, 'login' | 'signup'>();
```

- **Takeover** (`pipelineControl` extended with `action: 'takeover'`, or a new `UiToAgent` message `{ type: 'takeoverNode'; nodeId: string }` — see Data Models): adds `nodeId` to `manualControl`, records the node's current goal into `manualGoalAtTakeover`, and `advanceNode` returns immediately (paused-style early-return) whenever `manualControl.has(node.id)`.
- **Hand-back** (`{ type: 'handBackNode'; nodeId: string }`): removes `nodeId` from `manualControl`; the next `advanceNode` call re-evaluates the current page (reusing the existing `reconcileNode`/page-classification path already used for `pipelineUserCompleted`) before issuing any action, and restores the goal from `manualGoalAtTakeover` (Requirement 3.6, 3.7).
- If the Sandbox is missing (`manager.get(service)` returns `undefined`) at takeover/hand-back time, the control-state maps are left untouched and an error is sent (Requirement 3.8).

### 4. `apps/agent/src/pipeline/orchestrator.ts` — goal selection & correction loop

```typescript
/** Pure: Requirement 1.1, 1.4, 1.5, 1.6. */
export function resolveEmailGoal(prep: PreparationConfig): {
  goal: 'login' | 'signup';
  identifier?: string;
} {
  const identifier = prep.emailLogin ?? prep.existingEmail;
  return identifier ? { goal: 'login', identifier } : { goal: 'signup' };
}
```

This replaces the current `if (prep.emailLogin) { … }` seeding in `start()`/`advanceNode()` (orchestrator.ts lines ~391-401, ~642-658): both call sites call `resolveEmailGoal(prep)` once and seed `this.override` from its result, so `existingEmail`-only configs now also get `goal: 'login'`.

```typescript
/** Pure: Requirement 2.1, 2.2. Classifies a page as the provider's signup page. */
export function isAccountCreationPage(url: string, provider: string): boolean;

/** Pure: Requirement 2.2. A control that must never be clicked while goal=login. */
export function isCreateAccountControl(label: string): boolean; // reuses CONSENT_LABEL-style anchored regex
```

`isCreateAccountControl` follows the same anchored-regex pattern as `isConsentLabel` in `decision/consent.ts` (`/^\s*(create (an |my |your )?account|sign ?up|register|join( now)?)\s*[.!]?\s*$/i`), and is consulted by `clickNext`/the planner alongside the existing consent check whenever a node's goal is `login`.

The correction loop reuses the existing per-node override map, adding an attempt counter:

```typescript
private correctionAttempts = new Map<string, number>(); // nodeId -> attempts
```

On each drive turn, if `goal === 'login'` and `isAccountCreationPage(currentUrl, provider)`, the Orchestrator issues a `navigate` to the provider's sign-in URL, increments `correctionAttempts.get(nodeId)`, and if the resulting count exceeds `MAX_CORRECTION_ATTEMPTS = 2`, pauses the node (`needsHuman`, naming the provider) instead of correcting again (Requirement 2.3).

### 5. `apps/web/src/components/SandboxView.tsx` — Navigation_Bar

A new child component `NavigationBar` is rendered above the existing `pmh-sv-scroll` canvas area:

```typescript
function NavigationBar({
  state,          // NavigationState | null (null until first message)
  onCommand,      // (cmd: NavigationCommand) => void
  error,          // string | null — last navigation error, if any
}: { state: NavigationState | null; onCommand: (c: NavigationCommand) => void; error: string | null });
```

- `Back_Button`/`Forward_Button` are `disabled={!state?.canGoBack}` / `disabled={!state?.canGoForward}` (Requirement 4.10, 4.11).
- `Reload_Button` sends `{ kind: 'reload' }`.
- `Address_Field` is a controlled input with local `draftValue` + `editing` boolean; it mirrors `state.url` only while `editing === false` (Requirement 4.9). On submit it runs `normalizeAndValidateUrl(draftValue)` (pure function, shared with/mirrored by the Agent-side validator):

```typescript
/** Requirement 4.5, 4.6, 4.7 — pure normalize+validate for the Address_Field. */
export function normalizeAndValidateUrl(
  raw: string,
): { ok: true; url: string } | { ok: false; reason: string };
```

- On `{ ok: true, url }`, sends `{ type: 'navigate', service, command: { kind: 'goto', url } }` and clears the error.
- On `{ ok: false, reason }`, shows the error inline, does **not** send a command, and leaves `draftValue` (the user's original text) in the field (Requirement 4.7).
- Keyboard shortcuts are added at the `SandboxView` wrapper level (`onKeyDown` already exists for the canvas): `Alt+Left`/`Alt+Right` dispatch the same `onCommand({ kind: 'back' | 'forward' })` used by the buttons (Requirement 4.12); `Ctrl+L`/`Cmd+L` call `addressFieldRef.current?.focus(); addressFieldRef.current?.select();` (Requirement 4.13).
- `SandboxView` subscribes to `navigationState`/`navigationError` events (filtered by `service`, same pattern as the existing `screencastFrame`/`sandboxViewOpened` filter in `onEvent`) and stores the latest `NavigationState` plus a transient error string in local state.

## Data Models

### Extended `UiToAgent` (packages/core/src/types.ts)

```typescript
| { type: "navigate"; service: ServiceId; command: NavigationCommand }
| { type: "takeoverNode"; nodeId: string }
| { type: "handBackNode"; nodeId: string }
```

### Extended `AgentToUi`

```typescript
| { type: "navigationState"; state: NavigationState }
| { type: "navigationError"; service: ServiceId; reason: string }
| { type: "controlState"; nodeId: string; mode: "agent" | "manual" }
```

### `PreparationConfig` (unchanged shape, new derived value)

No field changes are needed — `existingEmail` and `emailLogin` already exist on `PreparationConfig` (`packages/core/src/registration.ts`). `resolveEmailGoal` is new *logic*, not a new field.

### Orchestrator-internal state (not serialized)

| Field | Type | Purpose |
|---|---|---|
| `manualControl` | `Set<string>` (nodeId) | Gates `advanceNode` (Requirement 3.2, 3.3) |
| `manualGoalAtTakeover` | `Map<string, 'login' \| 'signup'>` | Restores goal on hand-back (Requirement 3.6) |
| `correctionAttempts` | `Map<string, number>` | Counts correction attempts (Requirement 2.1, 2.3) |

### `BrowserSandbox`-internal history model

| Field | Type | Purpose |
|---|---|---|
| `historyStack` | `string[]` | URLs visited via tracked navigation |
| `historyCursor` | `number` | Current index into `historyStack` |

`canGoBack = historyCursor > 0`; `canGoForward = historyCursor < historyStack.length - 1`. A `goto` to a new URL while `historyCursor < historyStack.length - 1` truncates the forward entries, matching standard browser history semantics.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system—essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Email goal and identifier precedence

For any `PreparationConfig` with any combination of `emailLogin` present/absent and `existingEmail` present/absent, `resolveEmailGoal` SHALL return `goal: 'login'` with `identifier` equal to `emailLogin` when `emailLogin` is present, else equal to `existingEmail` when `existingEmail` is present, and SHALL return `goal: 'signup'` with no identifier when neither is present.

**Validates: Requirements 1.1, 1.4, 1.5, 1.6**

### Property 2: Sign-in URL resolution never opens the sign-up URL

For any supported email provider and any node whose goal is `login`, `urlForNode` SHALL return that provider's sign-in URL (never its sign-up URL), and for any node whose goal is `signup`, it SHALL return the sign-up/default URL.

**Validates: Requirements 1.2, 1.3**

### Property 3: Chat sign-in override is node-local

For any list of pipeline nodes each with an arbitrary initial goal, applying the chat sign-in override to one chosen node SHALL set that node's goal to `login` and SHALL leave every other node's goal exactly as it was before the override.

**Validates: Requirements 1.7**

### Property 4: Failed sign-in navigation preserves state

For any node/override state and any simulated sign-in-page navigation failure, the resulting node status SHALL be `failed`, the node's goal SHALL remain `login`, and the override's stored login/password values SHALL be unchanged from before the failed navigation.

**Validates: Requirements 1.8**

### Property 5: No identifier blocks sign-in without side effects

For any node whose goal is `login` and whose resolved identifier is absent, the Orchestrator SHALL NOT issue a navigation to the provider's sign-in URL, and the node's prior state SHALL be unchanged.

**Validates: Requirements 1.9**

### Property 6: Account-creation pages trigger exactly one correction per detection

For any URL/provider pair and any goal, `isAccountCreationPage` combined with the correction step SHALL issue a sign-in navigation and increment the attempt counter by exactly 1 if and only if the goal is `login` and the URL is classified as that provider's account-creation page.

**Validates: Requirements 2.1**

### Property 7: Create-account controls are never clickable while logging in

For any control label (including randomly generated noise strings and known account-creation synonyms such as "Sign up", "Create account", "Register", "Join now"), the agent's click-allowed predicate SHALL return false for that label whenever the active goal is `login` if and only if the label matches the create-account pattern.

**Validates: Requirements 2.2**

### Property 8: Correction-attempt threshold pauses the node unchanged

For any sequence of correction attempts, the Orchestrator SHALL pause the node for human action if and only if the attempt count exceeds 2, and the node's Sandbox session reference and persisted state immediately before the pause SHALL be identical immediately after the pause.

**Validates: Requirements 2.3**

### Property 9: Account creation requires an explicit "yes"

For any sequence of user answers to the "no such account — create one?" question (including "yes", "no", or no answer within the timeout), the Orchestrator SHALL create a new account if and only if the answer is exactly "yes"; every other answer (including timeout) SHALL leave the node paused with no account created.

**Validates: Requirements 2.4, 2.5**

### Property 10: Manual Control silences the agent for that node

For any pipeline node in any state and any sequence of actions the agent would otherwise issue, once that node is in Manual_Control the agent-action-dispatch function SHALL produce no navigation, click, typing, or scroll action for that node for as long as Manual_Control remains active.

**Validates: Requirements 3.2, 3.3**

### Property 11: Failed manual navigation preserves Manual Control

For any Manual_Control session state and any simulated navigation failure (unreachable host, DNS failure, or timeout), the control mode SHALL remain `manual` after the failure, and a subsequent navigation command for that session SHALL still be accepted.

**Validates: Requirements 3.5**

### Property 12: Hand-back preserves the goal recorded at takeover

For any goal value recorded at takeover time and any sequence of page changes made during Manual_Control, when the user hands control back the node's goal SHALL equal the goal recorded at takeover, and the control mode SHALL no longer be `manual`.

**Validates: Requirements 3.6**

### Property 13: No agent action precedes post-handback evaluation

For any post-handback evaluation duration and any sequence of actions the agent would attempt to issue, zero actions SHALL be dispatched before the evaluation-complete signal fires; actions may be dispatched only after it fires.

**Validates: Requirements 3.7**

### Property 14: Unavailable Sandbox leaves control state untouched

For any prior control state and any takeover or hand-back request made while the target Sandbox is unavailable, the resulting control state SHALL equal the prior control state exactly, and the request SHALL produce an error result.

**Validates: Requirements 3.8**

### Property 15: History navigation availability is consistent with the tracked cursor

For any history stack and cursor position, a `back` command SHALL succeed if and only if `canGoBack` (cursor > 0) is true, a `forward` command SHALL succeed if and only if `canGoForward` (cursor < length - 1) is true, and the Back_Button/Forward_Button disabled state SHALL equal the negation of `canGoBack`/`canGoForward` respectively.

**Validates: Requirements 4.2, 4.3, 4.10, 4.11, 5.6**

### Property 16: Reload preserves history position

For any navigation state, applying `reload` SHALL leave `canGoBack`, `canGoForward`, and the current URL unchanged (only `loading` may change during the operation).

**Validates: Requirements 4.4**

### Property 17: Address_Field normalize-and-validate is total and correct

For any input string submitted to the Address_Field, `normalizeAndValidateUrl` SHALL either (a) return `{ ok: true, url }` where `url` has an `http`/`https` scheme, is 1–2048 characters, and equals the input prefixed with `https://` when the input had no recognizable scheme, or (b) return `{ ok: false, reason }` when the input is empty, exceeds 2048 characters, or does not normalize to a parseable `http`/`https` URL; in case (b) no navigation command SHALL be sent and the field SHALL retain the user's original text.

**Validates: Requirements 4.5, 4.6, 4.7**

### Property 18: Address_Field reflects live URL only while not editing

For any incoming Sandbox URL update and any current editing state, the Address_Field's displayed value SHALL update to the incoming URL if and only if the field is not currently being edited by the user; otherwise it SHALL retain its current draft value.

**Validates: Requirements 4.9**

### Property 19: Unknown-sandbox navigation commands are rejected without side effects

For any set of currently open Sandboxes and any navigation command addressed to a service id outside that set, the Agent SHALL reply with an error naming that service, and the full map of existing Sandboxes' states SHALL be unchanged.

**Validates: Requirements 5.4**

### Property 20: Invalid goto URLs are rejected before navigation

For any string used as a `goto` URL (valid `http`/`https` URLs, URLs with other schemes compared case-insensitively, the empty string, strings longer than 2048 characters, and unparseable strings), the Agent SHALL navigate if and only if the string parses as an absolute URL with scheme `http` or `https` (case-insensitive) and length between 1 and 2048 characters; on rejection the Sandbox's current URL SHALL be unchanged.

**Validates: Requirements 5.5**

### Property 21: Navigation command round-trip

For any valid `NavigationCommand` (any of `back`, `forward`, `reload`, or `goto` with a URL of 1–2048 characters), serializing the command to JSON and parsing it back SHALL produce a value deeply equal to the original command.

**Validates: Requirements 5.8**

### Property 22: Navigation state round-trip

For any valid `NavigationState` (a service id, a URL of 1–2048 characters, and arbitrary `canGoBack`/`canGoForward`/`loading` booleans), serializing the state to JSON and parsing it back SHALL produce a value deeply equal to the original state.

**Validates: Requirements 5.9**

### Property 23: Navigation commands preserve storage except for page-driven changes

For any storage snapshot (cookies, local storage, session storage) and any navigation command applied against a mock page that makes no storage changes of its own, the storage snapshot immediately after the command (whether the command succeeds or is simulated to fail) SHALL be identical to the snapshot immediately before, and on failure the Sandbox_View's session SHALL remain open and streaming.

**Validates: Requirements 6.2, 6.5**

### Property 24: Closing a Sandbox_View stops its state messages without affecting others

For any set of open Sandbox_View service keys, closing one of them SHALL make the "should send navigation state" predicate false for that service's key from then on, while leaving it true for every other key that was open.

**Validates: Requirements 6.3**

## Error Handling

| Condition | Detection | Response |
|---|---|---|
| Sign-in URL unreachable within 30s (Req 1.8) | Navigation promise rejects/times out in `BrowserSandbox.navigate`/initial `sandbox.run` | Node marked `failed`; error reported naming the provider; goal (`login`) and override values kept |
| Login goal but no identifier (Req 1.9) | `resolveEmailGoal` returns no identifier while an override forces `login` | No navigation attempted; error reported; node left in prior state |
| >2 correction attempts (Req 2.3) | `correctionAttempts.get(nodeId) > 2` | Node paused (`needsHuman`); message names the provider; session/state preserved |
| Provider reports account does not exist (Req 2.4) | Page-content/consent-style classification of the sign-in failure | Node paused; chat asks yes/no; no account action without "yes" |
| No answer within 10 minutes (Req 2.5) | Timer on the pending question | Treated as "no"; node stays paused; no account created |
| Manual navigation fails (Req 3.5) | `BrowserSandbox.navigate` returns `{ ok: false }` | `navigationError` sent; Sandbox_View shows inline error; node stays in `ManualControl`; further commands accepted |
| Sandbox unavailable at takeover/hand-back (Req 3.8) | `manager.get(service)` is `undefined` | Control-state maps untouched; `navigationError`/error reply sent; Sandbox_View shows "Sandbox unavailable" |
| Address_Field invalid input (Req 4.7) | `normalizeAndValidateUrl` returns `{ ok: false }` | Inline error shown; no command sent; current page and field text unchanged |
| Navigation command times out / fails to load (Req 4.8, 5.3) | `BrowserSandbox.navigate` timeout/rejection | `navigationError` sent; Navigation_Bar stays enabled for retry |
| Command for a service with no open Sandbox (Req 5.4) | `manager.get(service)` is `undefined` in the `navigate` handler | `navigationError` naming the service; no state mutation |
| Invalid `goto` URL (Req 5.5) | Scheme/length/parse check in `BrowserSandbox.navigate` before `page.goto` | Command rejected; `navigationError`; current URL unchanged |
| `back`/`forward` with no history (Req 5.6) | `canGoBack`/`canGoForward` check before `page.goBack()`/`goForward()` | Command rejected; `navigationError`; current URL unchanged |
| Navigation command fails generally (Req 6.5) | Any `{ ok: false }` from `BrowserSandbox.navigate` | Storage untouched; Sandbox_View stays open/streaming; error reported to chat/UI |

All error responses reuse the existing `AgentToUi` `error`-style reporting conventions (`{ type: 'error', ... }` / the new `navigationError`), so the UI's existing error-surfacing patterns (e.g. the `SandboxView` retry button, `ChatSidebar` status lines) extend naturally rather than requiring new UI error plumbing.

## Testing Strategy

**Dual approach**: property-based tests validate the universal rules above (goal/identifier resolution, URL normalization/validation, history-navigation availability, round-trips, Manual_Control invariants); unit/integration tests cover concrete scenarios, UI rendering, and real timing/infra behavior that PBT is not suited for (the 30s/1s/2s/5s/200ms/500ms timing requirements, CDP wiring, real Playwright navigation, and non-regression of existing pause/resume/live-view behavior).

- **Library**: `fast-check` (already used throughout `apps/agent`, e.g. `handoff.prop.message.test.ts`, `orchestrator.prop.statusMapping.test.ts`) with `vitest`, matching existing repo conventions. UI-side property tests (`normalizeAndValidateUrl`, Address_Field editing-gate logic) also use `fast-check` + `vitest` from `apps/web`.
- **Iterations**: every property test runs `{ numRuns: 100 }` or more, matching the existing `*.prop.*.test.ts` files (some already use 200).
- **Tagging**: each property test is annotated in its `it(...)` description and a doc comment using the required format:
  `**Feature: browser-login-flow-and-manual-navigation, Property N: <property text>**` plus `**Validates: Requirements X.Y**`, mirroring `handoff.prop.message.test.ts`.
- **File naming**: follows the existing convention, e.g. `orchestrator.prop.emailGoal.test.ts`, `orchestrator.prop.correction.test.ts`, `orchestrator.prop.manualControl.test.ts`, `browserSandbox.prop.history.test.ts`, `types.prop.navigationRoundtrip.test.ts` (packages/core), `SandboxView.prop.urlNormalize.test.tsx` (apps/web).

### Property tests (one per Correctness Property, ≥100 iterations each)

| # | Property | Location |
|---|---|---|
| 1 | Email goal and identifier precedence | `apps/agent/src/pipeline/orchestrator.prop.emailGoal.test.ts` |
| 2 | Sign-in URL resolution never opens sign-up URL | same file |
| 3 | Chat sign-in override is node-local | `apps/agent/src/pipeline/orchestrator.prop.signInOverride.test.ts` |
| 4 | Failed sign-in navigation preserves state | same file |
| 5 | No identifier blocks sign-in without side effects | same file |
| 6 | Account-creation pages trigger exactly one correction | `apps/agent/src/pipeline/orchestrator.prop.correction.test.ts` |
| 7 | Create-account controls never clickable while logging in | `apps/agent/src/pipeline/decision/consent.prop.createAccount.test.ts` |
| 8 | Correction-attempt threshold pauses node unchanged | `apps/agent/src/pipeline/orchestrator.prop.correction.test.ts` |
| 9 | Account creation requires explicit "yes" | `apps/agent/src/pipeline/orchestrator.prop.accountExistsAnswer.test.ts` |
| 10 | Manual Control silences the agent | `apps/agent/src/pipeline/orchestrator.prop.manualControl.test.ts` |
| 11 | Failed manual navigation preserves Manual Control | same file |
| 12 | Hand-back preserves goal recorded at takeover | same file |
| 13 | No agent action precedes post-handback evaluation | same file |
| 14 | Unavailable Sandbox leaves control state untouched | same file |
| 15 | History navigation availability consistent with cursor | `apps/agent/src/sandbox/browserSandbox.prop.history.test.ts` |
| 16 | Reload preserves history position | same file |
| 17 | Address_Field normalize-and-validate is total and correct | `apps/web/src/components/SandboxView.prop.urlNormalize.test.tsx` |
| 18 | Address_Field reflects live URL only while not editing | same file |
| 19 | Unknown-sandbox navigation commands rejected without side effects | `apps/agent/src/sandbox/manager.prop.navigation.test.ts` |
| 20 | Invalid goto URLs rejected before navigation | `apps/agent/src/sandbox/browserSandbox.prop.history.test.ts` |
| 21 | Navigation command round-trip | `packages/core/src/types.prop.navigationRoundtrip.test.ts` |
| 22 | Navigation state round-trip | same file |
| 23 | Navigation commands preserve storage except page-driven changes | `apps/agent/src/sandbox/browserSandbox.prop.storagePreservation.test.ts` |
| 24 | Closing a Sandbox_View stops its state messages | `apps/agent/src/sandbox/screencast.prop.closeStopsState.test.ts` |

### Unit / integration tests (examples, edge cases, infra, non-regression)

- `urlForNode` returns the exact Gmail sign-in URL (`https://accounts.google.com/signin/v2/identifier?service=mail`) for `gmail` + `login` (Req 1.3).
- Alt+Left/Alt+Right key-to-command mapping in `SandboxView` (Req 4.12).
- Ctrl+L/Cmd+L focuses and selects the Address_Field (Req 4.13).
- Navigation_Bar renders all four controls above the screencast (Req 4.1 — smoke/snapshot).
- Integration test: a mocked 30s-timeout navigation leaves the node `failed` with the right message (Req 1.8 timing).
- Integration test: forwarded input latency stays well under 200ms against a mocked CDP session (Req 3.1).
- Integration test: simulated failing navigation surfaces a Navigation_Bar error while keeping the bar usable, within the 30s bound (Req 4.8).
- Integration test: a navigation state message is emitted within 1s of a simulated history/URL/loading change, and within 2s of a command being applied (Req 5.3, 5.7).
- Integration test: opening a Sandbox_View still shows the first frame within 5s and forwards mouse/keyboard identically to the pre-feature behavior (Req 6.1 — non-regression).
- Integration test: pause/resume of a service produces the same status/indication as before this feature, both with and without an open Sandbox_View (Req 6.4 — non-regression).
