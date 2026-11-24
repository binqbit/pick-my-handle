# Design Document: PickMyHandle

## Overview

PickMyHandle is a TypeScript + React application that helps a user launch a brand by securing its handle across many websites and social networks. The user enters a desired name (or requests suggestions), picks a coverage mode and a set of services, and sees a per-service availability report with four clearly separated states: **available**, **taken**, **invalid** (the name violates a service's naming rules), and **unverified** (the check could not be confirmed). A core safety invariant is that an unverified result is never presented as available.

After a confirmed plan preview, a **visible, isolated browser automation agent** performs platform-allowed preparatory registration steps, fills non-secret fields, surfaces the current action, and hands control to the human for sensitive steps (login, phone, code, CAPTCHA, payment, account-creation confirmation). Progress is persisted so a page reload resumes from the same place without creating duplicate registrations. Each account tracks three independent statuses: **registration**, **brand setup**, and **security setup**. An accounts registry supports import/export where secrets are never exported — only a reference (name or link) to an entry in the user's own password manager.

The first build target is a complete demo path from name selection to the per-account report, with live integration where supported and explicitly marked test/mock scenarios elsewhere, wrapped in a Halloween-themed UI (search, availability cards, and a visible action queue that shows at a glance what is done and where a human is needed).

## Architecture

```mermaid
graph TD
    subgraph UI[React UI - Halloween Theme]
        Search[Name Search and Suggestions]
        Cards[Availability Cards]
        Plan[Plan Preview and Confirm]
        Queue[Visible Action Queue]
        Statuses[Per-Account Status Board]
        Registry[Registry Import/Export]
    end

    subgraph Core[Application Core]
        Checker[Availability Checker]
        Planner[Coverage Planner]
        Orchestrator[Automation Orchestrator]
        StatusMgr[Status Manager]
        RegistryMgr[Registry Manager]
        Email[Email Onboarding]
    end

    subgraph Providers[Service Providers]
        API[API Adapters - live]
        Browser[Browser Scenario Adapters]
        Mock[Mock/Test Adapters]
    end

    subgraph Infra[Infrastructure]
        Agent[Browser Automation Agent - visible isolated sessions]
        Store[Persistent Progress Store]
        PwMgr[Password Manager Reference Only]
    end

    Search --> Checker
    Checker --> Providers
    Cards --> Checker
    Plan --> Planner
    Planner --> Orchestrator
    Queue --> Orchestrator
    Orchestrator --> Agent
    Orchestrator --> StatusMgr
    StatusMgr --> Statuses
    Orchestrator --> Store
    Agent --> Browser
    Agent --> Store
    RegistryMgr --> Registry
    RegistryMgr --> PwMgr
    Email --> Orchestrator
    Providers --> Agent
```

The system is organized in layers. The **UI** renders search, cards, plan, queue, status board, and registry. The **Core** holds pure domain logic (checking, planning, orchestration, status, registry, email onboarding). **Providers** abstract each service behind a uniform adapter interface with three implementation kinds (live API, browser scenario, mock/test). **Infrastructure** provides the visible isolated browser agent, a persistent progress store, and a password-manager reference boundary.

### Browser Automation Solution Comparison

The README must document this comparison and the final choice. The design evaluates candidates against four axes required by the request.

| Solution | Isolation | Visible Manual Control | Session Persistence | TypeScript Compatibility |
|----------|-----------|------------------------|---------------------|--------------------------|
| **Playwright** | Strong: browser contexts per session, isolated storage state | Headed mode; user can interact with the live page; context can be handed to the human | `storageState` export/import (cookies + localStorage) persists and resumes sessions | First-class TypeScript API |
| Puppeteer | Good: incognito contexts | Headed mode; weaker ergonomics for user handoff | Manual cookie save/restore | Official TS types |
| Selenium WebDriver | Per-session profiles | Headed, but handoff is awkward | Profile dirs; heavier | TS via bindings, less idiomatic |
| Browser extension (MV3) | Shares the user's real profile (weak isolation) | Native user interaction | Shares real session | TS supported |

**Chosen approach: Playwright** (headed, one persistent browser context per service). It best satisfies isolation (independent contexts), visible manual control (headed pages the user can act in), session persistence (`storageState` snapshot/restore for resume-after-pause), and idiomatic TypeScript. The orchestrator pauses a session, surfaces the current page to the user for sensitive steps, then resumes using the saved state. This rationale and comparison table belong in the README.

### Live vs. Test Scenarios

Each service declares a `mode: "live" | "test"`. Live adapters use official APIs or supported browser scenarios. Test adapters return deterministic, explicitly labeled mock results and are visibly badged as `TEST` in the UI so a demo never confuses a mock with a confirmed real result.

## Sequence Diagrams

### Availability Check Flow

```mermaid
sequenceDiagram
    participant U as User
    participant UI as Search UI
    participant C as Availability Checker
    participant P as Service Provider
    participant Card as Availability Card

    U->>UI: enter desired name
    UI->>C: checkAll(name, services)
    loop each service
        C->>P: checkAvailability(name)
        alt rule violation
            P-->>C: invalid(reason)
        else confirmed available
            P-->>C: available
        else confirmed taken
            P-->>C: taken
        else error/timeout
            P-->>C: unverified(reason)
        end
    end
    C-->>Card: results (never map error->available)
    Card-->>U: four-state cards
```

### Automation + Human Handoff Flow (with resume)

```mermaid
sequenceDiagram
    participant U as User
    participant O as Orchestrator
    participant A as Browser Agent (visible/isolated)
    participant S as Progress Store
    participant Q as Action Queue UI

    U->>O: confirm plan
    O->>S: persist plan + idempotency keys
    loop each service task
        O->>Q: show current action
        O->>A: run prep steps (fill non-secret fields)
        A->>S: checkpoint progress + storageState
        alt needs human (login/phone/code/captcha/payment/confirm)
            A->>Q: mark NEEDS_HUMAN + reason
            Q->>U: act in visible browser
            U-->>A: completes step
            A->>S: checkpoint (manualConfirmed=true)
        else app required (e.g. Telegram)
            A->>Q: open manual step w/ instructions
            Note over O,Q: continue other services
        end
    end
    Note over U,S: page reload -> resume from last checkpoint, no duplicates
```

## Automation Agent: Technical Feasibility and Mechanics

The browser automation agent is the most critical and highest-risk part of PickMyHandle, so its feasibility and mechanics are fully planned here before development. This section explains **where** the agent physically runs, **how** it isolates sessions, **how** it decides between acting and handing control to the human, **what** it is allowed to do on its own, **how** flows are encoded per service, **how** pause/resume stays idempotent, and **how** failures and anti-bot defenses are handled without ever fabricating success. TypeScript is used throughout; new types extend the existing data models rather than duplicating them.

### 1. Runtime Topology — Where the Agent Runs

Playwright controls a browser from a Node.js process; it **cannot run inside a browser tab** (no `require('playwright')`, no child-process launch, no Chrome DevTools Protocol socket from page JavaScript). The React UI therefore cannot drive Playwright directly. The agent runs in a **local Node.js companion process** (a local agent/daemon), and the React UI talks to it over a **local IPC/WebSocket control channel** (see §9).

```mermaid
graph LR
    subgraph BrowserTab[React UI - runs in a browser tab]
        UIApp[PickMyHandle UI]
    end
    subgraph Local[Local machine]
        Ctrl[Local Control Server - Node.js<br/>WebSocket / IPC endpoint]
        PW[Playwright driver]
        subgraph Headed[Headed, isolated browsers]
            Ctx1[BrowserContext: github]
            Ctx2[BrowserContext: reddit]
            CtxN[BrowserContext: ...]
        end
    end
    UIApp <-->|control channel: start/resume/abort,<br/>currentAction, NEEDS_HUMAN,<br/>userCompleted, status| Ctrl
    Ctrl --> PW
    PW --> Ctx1
    PW --> Ctx2
    PW --> CtxN
```

**Why this topology is required.** Isolation (one context per service), headed windows the user can physically act in, and `storageState` snapshot/restore all live on the Node side. The browser-tab UI only renders state and relays user intent; all privileged automation happens in the local process.

**Packaging implications.** The agent must ship as something that can run Node + Playwright locally:
- **Desktop shell (preferred for a real product):** an Electron or Tauri app bundles the React UI with a local Node agent (and a Playwright browser), so the control channel is a loopback connection inside one installed app.
- **Locally launched helper:** a standalone `pick-my-handle-agent` CLI/daemon the user starts; the web UI connects to `ws://127.0.0.1:<port>`.

**Demo fallback (demo-path-first).** The entire control-channel contract is satisfiable by **test/mock adapters that need no live browser**. In `mode: "test"` the control server is backed by a `MockAgent` that emits scripted `currentAction`, `NEEDS_HUMAN`, and `status` events on timers. This keeps the end-to-end demo path (name → report → visible Action Queue) runnable with zero browser dependency, while live services use the real Playwright-backed agent.

### 2. Session Isolation Model

Each service gets **one Playwright `BrowserContext`** — an isolated cookie jar + `localStorage` + `storageState`. Credentials are never shared across services; context `svc-github` cannot see context `svc-reddit`.

Two isolation strategies, chosen per service:

- **`storageState` snapshot (default, resumable):** launch a fresh `BrowserContext`, dump its `storageState` (cookies + origin localStorage) to the progress store after each step, and reload it on resume. Lightweight, serializable, and the basis for pause-and-resume (grounded by Playwright's `storageState` save/load for session persistence).
- **Persistent context (`launchPersistentContext`):** a real on-disk user-data dir. Keeps more state (service workers, IndexedDB, extensions) but is heavier and harder to snapshot into the JSON progress store. Used only when a service needs state that `storageState` does not capture.

**Attaching to the user's existing browser (`connectOverCDP`).** Playwright can attach to an **already-running Chrome/Chromium/Edge** exposed over the Chrome DevTools Protocol (the user enables remote debugging). This lets the agent reuse the user's **already-logged-in sessions** instead of asking them to log in again.

| Option | Pros | Cons |
|--------|------|------|
| Fresh isolated context (launch) | Strong isolation; clean `storageState`; per-service separation guaranteed | User must log in inside the agent's window |
| `connectOverCDP` to running Chrome | Reuses existing logins; feels native | Weak isolation (shares the user's real profile); fragile (needs debugging port); harder to snapshot cleanly |

Default is **fresh isolated context**; `connectOverCDP` is an opt-in convenience with the isolation trade-off clearly surfaced. Per the research, `connectOverCDP` connects via CDP to a browser already running with a debugging endpoint — it is attachment, not a Playwright-protocol `connect()`.

```typescript
type IsolationMode = "isolatedStorageState" | "persistentContext" | "attachOverCdp";

interface SessionPolicy {
  isolation: IsolationMode;       // default: "isolatedStorageState"
  cdpEndpoint?: string;           // only when isolation === "attachOverCdp"
  userDataDir?: string;           // only when isolation === "persistentContext"
}
```

### 3. Step Execution vs. Human Handoff

**Step execution model.** The agent only runs **platform-allowed, non-secret** steps: `navigate`, `fillNonSecret` (username, display name, bio, non-secret form fields), and `submit`/click-continue. It never types secrets and never clicks anything that commits money or finalizes an account on the user's behalf without explicit confirmation (see §4).

A handoff (raising `NEEDS_HUMAN`) happens in two ways:

**(a) Proactive handoff** — steps pre-declared `kind: "humanHandoff"` with a `humanReason` in the per-service scenario (§5): `login`, `phone`, `code`, `captcha`, `payment`, `confirmAccount`. These are known-in-advance sensitive points.

**(b) Reactive handoff** — runtime **detectors** that recognize a human is needed even when not pre-declared. A small, ordered set of DOM/URL/selector detectors runs before/after each step; the first match raises `NEEDS_HUMAN`:

```typescript
interface HandoffDetector {
  id: string;
  reason: HumanReason;
  // Returns true when a human is required right now. Pure w.r.t. page observation.
  matches(ctx: DetectorContext): Promise<boolean>;
}

interface DetectorContext {
  url: string;
  // Narrow, read-only probes over the live page (counts/visibility only).
  hasSelector(selector: string): Promise<boolean>;
  frameUrls(): Promise<string[]>;
}

// Representative built-in detectors (ordered; first match wins).
const BUILTIN_DETECTORS: HandoffDetector[] = [
  { id: "captcha-iframe", reason: "captcha",
    matches: c => c.frameUrls().then(us =>
      us.some(u => /recaptcha|hcaptcha|turnstile|captcha/i.test(u))) },
  { id: "captcha-widget", reason: "captcha",
    matches: c => Promise.any([
      c.hasSelector(".g-recaptcha"), c.hasSelector(".h-captcha"),
      c.hasSelector("[data-sitekey]")]).catch(() => false) },
  { id: "otp-field", reason: "code",
    matches: c => Promise.any([
      c.hasSelector("input[autocomplete='one-time-code']"),
      c.hasSelector("input[name*='otp' i]"),
      c.hasSelector("input[name*='verif' i]")]).catch(() => false) },
  { id: "phone-field", reason: "phone",
    matches: c => c.hasSelector("input[type='tel']") },
  { id: "password-field", reason: "login",
    matches: c => c.hasSelector("input[type='password']") },
  { id: "payment-interstitial", reason: "payment",
    matches: c => Promise.resolve(/checkout|billing|payment/i.test(c.url)) },
];
```

**The headed-mode handoff mechanic.** When either path fires, the agent:
1. **Stops acting** immediately (no further automated step runs for this task).
2. **Brings the relevant browser window/tab to the foreground** (`page.bringToFront()`), so the correct page is visible.
3. **Highlights the pending field/region** (a scoped overlay / outline on the target selector) so the user sees exactly what to do.
4. **Posts a `NEEDS_HUMAN` item** to the visible Action Queue with a human-readable `reason` + `instructions` (e.g. "Solve the CAPTCHA, then click I'm done").
5. **Checkpoints and WAITS** (persists before awaiting the human — same ordering as `runTask`).

The agent learns the user finished in two ways:
- **(a) Explicit confirmation (safe default):** the user clicks **"I'm done"** in the Action Queue → `handleUserCompleted(taskId)`. This is always available and is the authoritative signal.
- **(b) Optional auto-continuation detectors (enhancement):** a `ContinuationDetector` watches for an expected post-step signal (URL changed to a success page, expected post-login element appeared) and continues automatically. Auto-continuation never *overrides* a still-pending secret step; explicit confirmation remains the default and is always offered even when auto-detection is enabled.

```typescript
interface ContinuationDetector {
  id: string;
  // Resolves when the human step appears complete (e.g. success URL / element).
  satisfied(ctx: DetectorContext): Promise<boolean>;
  timeoutMs: number; // on timeout, stay in needsHuman and keep waiting for explicit confirm
}
```

### 4. Autonomy Boundary — What the Agent May Do Alone

Every step is classified by an **autonomy level** before it runs. The agent consults an `AutonomyPolicy` and refuses to self-execute anything above `AUTO`.

| Action category | Autonomy | Who performs it |
|-----------------|----------|-----------------|
| Navigate to allowed URL | `AUTO` | Agent |
| Fill **non-secret** fields (username, display name, bio) | `AUTO` | Agent |
| Click neutral "continue"/"next" (no commit) | `AUTO` | Agent |
| Accept Terms of Service / privacy consent | `USER_DECISION` | User confirms in UI |
| Choose which suggested handle to pick | `USER_DECISION` | User |
| Accept/replace a generated avatar | `USER_DECISION` | User |
| Final "Create account" / submit that creates the account | `USER_DECISION` | User confirms, then agent/user clicks |
| Password / passphrase entry | `USER_REQUIRED` (secret) | **User only**, in visible browser |
| OTP / 2FA / verification code | `USER_REQUIRED` (secret) | **User only** |
| Phone number entry + SMS | `USER_REQUIRED` | **User only** |
| Payment / card details | `USER_REQUIRED` (secret) | **User only** |
| Solve CAPTCHA | `USER_REQUIRED` | **User only** |

Rule: **secrets are ALWAYS performed by the human in the visible browser and are never typed, stored, or transmitted by the agent.**

```typescript
type AutonomyLevel = "AUTO" | "USER_DECISION" | "USER_REQUIRED";

interface AutonomyPolicy {
  // Classify a step before execution. Secret-bearing kinds always map to USER_REQUIRED.
  classify(step: AutomationStep): AutonomyLevel;
  // Hard guard: is this step allowed to be auto-executed by the agent?
  mayAutoExecute(step: AutomationStep): boolean; // === classify(step) === "AUTO"
  isSecretStep(step: AutomationStep): boolean;    // password|code|payment|phone|captcha
}

// Consulted inside runStep before any page action:
async function guardedRun(step: AutomationStep, policy: AutonomyPolicy, agent: BrowserAgent, session: SessionHandle) {
  if (policy.isSecretStep(step)) {
    // Never automate secrets — escalate to human, no page interaction by the agent.
    return agent.handToUser(session, step.humanReason ?? "login");
  }
  if (!policy.mayAutoExecute(step)) {
    // USER_DECISION: surface to the UI and wait for an explicit decision.
    return agent.handToUser(session, "decision" as HumanReason);
  }
  return agent.runStep(session, step); // AUTO only
}
```

### 5. Per-Service Scenario Scripts

Each service's registration flow is encoded as a **declarative, versioned scenario**: ordered steps with kinds, selectors, `humanHandoff` markers, attached detectors, and success/continuation conditions. Scenarios are selected by `capability` (`"api" | "browser" | "manual-app"`) and `mode` (`"live" | "test"`).

```typescript
interface ScenarioScript {
  service: ServiceId;
  version: number;                 // bump on any site-flow change
  capability: "api" | "browser" | "manual-app";
  mode: "live" | "test";
  session: SessionPolicy;          // §2 isolation choice
  steps: ScenarioStep[];
  successWhen: ContinuationDetector[]; // confirmed-registration signals
}

interface ScenarioStep {
  id: string;
  kind: AutomationStep["kind"];        // reuse existing step kinds
  humanReason?: HumanReason;           // present when kind === "humanHandoff"
  selector?: string;                   // target element (non-secret fills / clicks)
  valueFrom?: "handle" | "displayName" | "bio" | "none"; // never a secret source
  detectors?: HandoffDetector[];       // reactive handoff checks for this step
  continueWhen?: ContinuationDetector; // optional auto-continuation after handoff
  createsRegistration?: boolean;       // guarded by idempotency (§6)
}
```

**Selection.** `capability = "api"` → run the API adapter (no browser). `capability = "browser"` → load the matching `ScenarioScript` and run it in a headed context. `capability = "manual-app"` → emit a manual-step card (§7). `mode = "test"` → load the deterministic test scenario, badged `TEST`.

**Graceful degradation (never guess).** Site changes and selector drift are expected. If a required `selector` is missing or a step's pre/post detectors disagree with the scenario version, the agent does **not** guess an alternative and does **not** fabricate progress. It escalates to a **full manual handoff** for that service (`humanReason: "login"`/"decision" with an explanation that the automated flow no longer matches) and records the step as unresolved — the user can finish by hand. A scenario `version` mismatch against the observed page is itself a degrade trigger.

### 6. Pause/Resume and Idempotency at the Mechanic Level

**What is checkpointed** (persisted to the progress store after every step, and before awaiting any human):
- `cursor` — index of the next step to run.
- `storageState` snapshot — cookies + localStorage for the service context.
- `idempotencyKey` — stable per `(name, service)`.
- `NEEDS_HUMAN` state — pending `humanReason` + `instructions`, if waiting.
- captured **non-secret** form values (handle, display name, bio) — never secrets.

```typescript
interface AutomationCheckpoint {
  taskId: TaskId;
  service: ServiceId;
  idempotencyKey: string;
  cursor: number;
  sessionState: SessionState;               // includes storageState snapshot
  pendingHuman?: { reason: HumanReason; instructions: string };
  capturedNonSecret?: Record<string, string>; // handle/displayName/bio only
  createdMarker?: boolean;                   // §idempotency guard: registration already created
}
```

**Resume after reload or app restart:**
1. **Reconnect to or relaunch the local agent** (the UI re-opens the control channel; if the daemon is down, it is relaunched).
2. **Rehydrate the context**: load the saved `storageState` into a fresh (or reused) `BrowserContext` — no new account attempt is implied by reconnecting.
3. **Continue at `cursor`**: steps with `completed === true` are skipped (existing `runTask` loop invariant).

**Idempotency guard (concrete).** Before (re)attempting any step with `createsRegistration === true`, the agent checks a persisted **"already-created" marker** (`checkpoint.createdMarker`) and/or **probes current state** (re-run the availability/account-existence check, or look for a logged-in/"account exists" signal on the page). If either says the account already exists, the creating step is marked complete and skipped. This guarantees a reload during or after the submit never double-submits a registration. This directly upholds **Property 3 (Idempotent resume)**: `∀ step. executions(step) ≤ 1`.

```typescript
async function guardedCreate(step: ScenarioStep, cp: AutomationCheckpoint, agent: BrowserAgent, session: SessionHandle): Promise<"skip" | "run"> {
  if (step.createsRegistration) {
    if (cp.createdMarker) return "skip";                 // marker says done
    if (await agent.probeAlreadyExists(session)) return "skip"; // live probe says done
  }
  return "run";
}
```

### 7. Telegram-Style App-Required Services

Services with `capability = "manual-app"` (e.g. Telegram, which requires the phone app/desktop client) are **never auto-driven**. The agent emits a **manual-step card** with instructions and a user-confirmation control; it does not open or drive a headed browser for these. Because the step is user-owned and non-blocking, the orchestrator **continues other services in parallel** and only records the Telegram result when the user confirms completion. This reuses the existing `capability = "manual-app"` handling and the app-required error path.

### 8. Failure, Timeout, and Anti-Bot Nuances

Real registration flows fight automation. Each nuance resolves to either a `NEEDS_HUMAN` handoff or an `unverified`/`failed` status with a reason — **never a fabricated success**.

- **Anti-automation defenses (bot detection, rate limits, ToS):** if a page shows a bot-check/CAPTCHA/"unusual activity" interstitial, a reactive detector raises `NEEDS_HUMAN (captcha)`. Rate-limit responses become `unverified` ("rate-limited, retry later"). The agent only performs **platform-allowed** steps and respects each platform's ToS/automation policy; disallowed automation is downgraded to a manual handoff.
- **Selector drift / site changes:** missing selector or version mismatch → graceful degradation to full manual handoff (§5); never guess, never fabricate progress.
- **Network timeouts:** a step that times out does not advance `cursor`; it becomes `unverified` with a reason and the user can retry or finish manually.
- **Partial submissions:** if a submit's outcome is unknown (navigation interrupted), the idempotency guard (§6) probes existence on resume; unknown outcome stays `unverified`, and the creating step is only skipped when existence is positively confirmed.
- **Overriding safety rule:** an **unconfirmed outcome is NEVER reported as success/available**. This ties to the existing unverified invariant (**Property 1**) and extends to registration (new **Property 8**).

**ToS note.** The agent performs only platform-allowed, non-secret preparatory steps; it honors each platform's automation policy and robots/ToS constraints, and defers anything sensitive or disallowed to the human.

### 9. Control-Channel API (React UI ↔ Node Agent)

The UI and the local Node agent communicate over a typed, bidirectional channel (WebSocket/IPC). Messages are tagged unions so both directions are exhaustively handled.

```typescript
// UI -> Agent (commands)
type UiToAgent =
  | { type: "start";  taskId: TaskId; service: ServiceId; plan: LaunchPlan }
  | { type: "resume"; sessionId: SessionId }
  | { type: "abort";  taskId: TaskId }
  | { type: "userCompleted"; taskId: TaskId }                          // explicit "I'm done"
  | { type: "userDecision"; taskId: TaskId; decision: UserDecision };  // ToS/handle/avatar choice

type UserDecision =
  | { kind: "pickHandle"; handle: Handle }
  | { kind: "acceptTos"; accepted: boolean }
  | { kind: "acceptAvatar"; accepted: boolean }
  | { kind: "confirmCreate"; confirmed: boolean };

// Agent -> UI (events / streams)
type AgentToUi =
  | { type: "currentAction"; taskId: TaskId; service: ServiceId; description: string }
  | { type: "needsHuman"; taskId: TaskId; reason: HumanReason; instructions: string }
  | { type: "status"; service: ServiceId; kind: StatusKind; value: StatusValue; source: ResultSource }
  | { type: "checkpointed"; taskId: TaskId; cursor: number }
  | { type: "error"; taskId: TaskId; reason: string }                  // becomes unverified/failed
  | { type: "agentReady"; version: string };

interface AgentControlChannel {
  send(msg: UiToAgent): void;
  on<T extends AgentToUi["type"]>(
    type: T,
    handler: (msg: Extract<AgentToUi, { type: T }>) => void
  ): void;
  close(): void;
}
```

The `MockAgent` demo adapter (§1) implements exactly this interface, emitting scripted `currentAction` / `needsHuman` / `status` events so the UI and Action Queue are fully exercisable without a live browser.

### 10. Reactive-Detector Handoff Sequence

Complements the existing proactive flow by showing a mid-flow detector firing (CAPTCHA appears unexpectedly), the foreground+queue handoff, and either explicit confirmation or auto-continuation, followed by checkpoint and resume.

```mermaid
sequenceDiagram
    participant U as User
    participant UI as Action Queue (React)
    participant Ctrl as Control Channel
    participant A as Agent (Node/Playwright)
    participant P as Headed Page
    participant S as Progress Store

    A->>P: runStep (fill non-secret) 
    A->>P: run reactive detectors
    P-->>A: captcha-iframe matches -> NEEDS_HUMAN(captcha)
    A->>A: stop acting
    A->>P: bringToFront() + highlight region
    A->>S: checkpoint (pendingHuman=captcha) BEFORE waiting
    A->>Ctrl: needsHuman(reason=captcha, instructions)
    Ctrl->>UI: show NEEDS_HUMAN card
    UI->>U: "Solve the CAPTCHA, then click I'm done"
    U->>P: solves CAPTCHA in visible browser
    alt explicit confirmation (safe default)
        U->>UI: click "I'm done"
        UI->>Ctrl: userCompleted(taskId)
        Ctrl->>A: userCompleted
    else auto-continuation detector (enhancement)
        A->>P: continueWhen.satisfied? (success URL / element)
        P-->>A: satisfied = true
    end
    A->>S: checkpoint (step completed, cursor++)
    A->>Ctrl: status(registration=inProgress, source=platform)
    A->>P: resume at cursor
    Note over A,S: reload now -> rehydrate storageState, continue at cursor, no double-submit
```

## Components and Interfaces

### Component 1: Availability Checker

**Purpose**: Resolve the four-state availability of a name across selected services without ever mapping an error to "available".

**Interface**:
```typescript
interface AvailabilityChecker {
  check(name: Handle, service: ServiceId): Promise<AvailabilityResult>;
  checkAll(name: Handle, services: ServiceId[]): Promise<AvailabilityResult[]>;
}
```

**Responsibilities**:
- Call the service provider and normalize its outcome into a four-state result.
- Guarantee that timeouts, exceptions, and ambiguous responses become `unverified`, never `available`.

### Component 2: Coverage Planner

**Purpose**: Build the service list for the chosen coverage mode and produce a confirmable plan.

**Interface**:
```typescript
interface CoveragePlanner {
  resolveServices(mode: CoverageMode, selection: ServiceSelection): ServiceId[];
  buildPlan(name: Handle, services: ServiceId[], results: AvailabilityResult[]): LaunchPlan;
}
```

**Responsibilities**:
- Expand `mandatoryOnly`, `mandatoryPlusFuture`, or `all` into concrete services.
- Produce a plan the user explicitly confirms before any automation starts.

### Component 3: Automation Orchestrator

**Purpose**: Drive per-service tasks through the browser agent, manage human handoff, and persist/resume progress idempotently.

**Interface**:
```typescript
interface AutomationOrchestrator {
  launch(plan: LaunchPlan): Promise<void>;
  resume(sessionId: SessionId): Promise<void>;
  handleUserCompleted(taskId: TaskId): Promise<void>;
}
```

**Responsibilities**:
- Execute platform-allowed prep steps and fill non-secret fields.
- Pause and hand the visible browser to the user for sensitive steps.
- Checkpoint after every step; on resume, skip already-completed steps using idempotency keys.

### Component 4: Browser Automation Agent

**Purpose**: Run visible, isolated browser sessions (Playwright headed contexts) and expose the current action.

**Interface**:
```typescript
interface BrowserAgent {
  openSession(service: ServiceId): Promise<SessionHandle>;
  runStep(session: SessionHandle, step: AutomationStep): Promise<StepOutcome>;
  snapshot(session: SessionHandle): Promise<SessionState>;   // storageState for resume
  restore(state: SessionState): Promise<SessionHandle>;
  handToUser(session: SessionHandle, reason: HumanReason): Promise<void>;
}
```

**Responsibilities**:
- One isolated context per service; never share credentials across services.
- Save and restore `storageState` so a pause can resume from the same place.

### Component 5: Status Manager

**Purpose**: Track three independent statuses per account.

**Interface**:
```typescript
interface StatusManager {
  get(service: ServiceId): AccountStatus;
  set(service: ServiceId, kind: StatusKind, value: StatusValue, source: ResultSource): void;
}
```

**Responsibilities**:
- Keep `registration`, `brandSetup`, and `securitySetup` independent.
- Record whether a status came from a platform-confirmed result or a manual confirmation.

### Component 6: Registry Manager

**Purpose**: Import/export the accounts registry with no secrets.

**Interface**:
```typescript
interface RegistryManager {
  export(entries: AccountEntry[]): RegistryExport;   // password field is a reference only
  import(data: unknown): AccountEntry[];
}
```

**Responsibilities**:
- Export `service, handle, url, login, statuses` plus a password-manager reference (entry name or link).
- Never serialize passwords, codes, or secrets; validate imports.

### Component 7: Email Onboarding

**Purpose**: Connect an existing brand email or open the official provider form to create a dedicated one.

**Interface**:
```typescript
interface EmailOnboarding {
  connectExisting(email: EmailAddress): Promise<EmailBinding>;
  openProviderForm(provider: EmailProvider): Promise<SessionHandle>; // user confirms in browser
}
```

## Data Models

### Model: Handle and Service

```typescript
type Handle = string;        // the desired brand name/handle
type ServiceId = string;     // stable id, e.g. "github", "telegram"

interface ServiceDescriptor {
  id: ServiceId;
  displayName: string;
  tier: "mandatory" | "future" | "optional";
  capability: "api" | "browser" | "manual-app"; // manual-app => e.g. Telegram
  mode: "live" | "test";
  namingRules?: NamingRule[];
}
```

**Validation Rules**:
- `id` is unique and stable.
- `capability = "manual-app"` services are never auto-driven; they open a manual step.

### Model: AvailabilityResult (four states)

```typescript
type AvailabilityState = "available" | "taken" | "invalid" | "unverified";

interface AvailabilityResult {
  service: ServiceId;
  name: Handle;
  state: AvailabilityState;
  reason?: string;           // required for "invalid" and "unverified"
  source: ResultSource;      // how we learned this
  checkedAt: number;
}

type ResultSource =
  | { kind: "platform"; via: "api" | "browser" }
  | { kind: "manual" }       // user asserted
  | { kind: "test" };        // mock scenario, UI badges as TEST
```

**Validation Rules**:
- `invalid` and `unverified` MUST carry a `reason`.
- No code path may produce `available` from a thrown error, timeout, or ambiguous response.

### Model: Coverage and Plan

```typescript
type CoverageMode = "mandatoryOnly" | "mandatoryPlusFuture" | "all";

interface ServiceSelection {
  mandatory: ServiceId[];
  future: ServiceId[];
}

interface LaunchPlan {
  name: Handle;
  services: PlannedService[];
  confirmed: boolean;        // must be true before launch
}

interface PlannedService {
  service: ServiceId;
  availability: AvailabilityState;
  willAttempt: boolean;      // e.g. skip when "taken"/"invalid"
}
```

**Validation Rules**:
- Automation cannot start unless `LaunchPlan.confirmed === true`.
- Services with `state = "taken"` or `"invalid"` default to `willAttempt = false`.

### Model: AccountEntry and three statuses

```typescript
type StatusKind = "registration" | "brandSetup" | "securitySetup";
type StatusValue = "notStarted" | "inProgress" | "needsHuman" | "done" | "failed";

interface StatusDetail {
  value: StatusValue;
  source: ResultSource;      // platform-confirmed vs manual must be distinguishable
  updatedAt: number;
}

interface AccountStatus {
  registration: StatusDetail;
  brandSetup: StatusDetail;
  securitySetup: StatusDetail;
}

interface AccountEntry {
  service: ServiceId;
  handle: Handle;
  url: string;
  login: string;
  statuses: AccountStatus;
  passwordRef?: string;      // name or link in the user's password manager ONLY
}
```

**Validation Rules**:
- The three statuses evolve independently.
- `passwordRef` never contains a secret; no field stores passwords/codes.

### Model: Automation task, checkpoint, idempotency

```typescript
type TaskId = string;
type SessionId = string;

interface AutomationTask {
  id: TaskId;
  service: ServiceId;
  idempotencyKey: string;    // stable per (name, service) to prevent duplicates
  steps: AutomationStep[];
  cursor: number;            // index of next step to run
}

interface AutomationStep {
  id: string;
  kind: "fillNonSecret" | "navigate" | "submit" | "humanHandoff";
  humanReason?: HumanReason; // login | phone | code | captcha | payment | confirmAccount
  completed: boolean;
  manualConfirmed?: boolean;
}

interface SessionState {
  sessionId: SessionId;
  service: ServiceId;
  storageState: unknown;     // Playwright storageState snapshot
  taskCursor: number;
}

type HumanReason = "login" | "phone" | "code" | "captcha" | "payment" | "confirmAccount" | "appRequired" | "decision";
// "decision" extends HumanReason for USER_DECISION handoffs (ToS, pick handle, accept avatar,
// confirm create) surfaced by the autonomy policy (see Automation Agent §4).
```

**Validation Rules**:
- `idempotencyKey` is derived deterministically and persisted before the first step.
- On resume, steps with `completed = true` are skipped.

## Algorithmic Pseudocode

### Availability resolution (safety-critical)

```typescript
// Resolve a single service to a four-state result; errors never become "available".
async function resolveAvailability(
  name: Handle,
  svc: ServiceDescriptor,
  provider: ServiceProvider
): Promise<AvailabilityResult> {
  // Precondition: name is non-empty; provider corresponds to svc.
  // Postcondition: state in {available,taken,invalid,unverified}; errors -> unverified.

  const ruleError = firstFailingRule(name, svc.namingRules ?? []);
  if (ruleError) {
    return mk(svc, name, "invalid", ruleError, svc.mode === "test" ? testSrc() : platformSrc(svc));
  }

  try {
    const raw = await withTimeout(provider.checkAvailability(name), DEFAULT_TIMEOUT);
    switch (raw.kind) {
      case "available": return mk(svc, name, "available", undefined, srcFor(svc, raw));
      case "taken":     return mk(svc, name, "taken", undefined, srcFor(svc, raw));
      case "invalid":   return mk(svc, name, "invalid", raw.reason, srcFor(svc, raw));
      default:          return mk(svc, name, "unverified", "ambiguous response", srcFor(svc, raw));
    }
  } catch (e) {
    // Timeout or thrown error => unverified, NEVER available.
    return mk(svc, name, "unverified", describe(e), srcFor(svc));
  }
}
```

**Preconditions:** `name` is non-empty; `provider` matches `svc`.
**Postconditions:** state is one of the four; any error/timeout yields `unverified` with a reason.
**Loop Invariants:** N/A (single service).

### Launch with resume and idempotency

```typescript
async function runTask(
  task: AutomationTask,
  agent: BrowserAgent,
  store: ProgressStore,
  queue: ActionQueue
): Promise<void> {
  // Precondition: task.idempotencyKey persisted; plan confirmed.
  // Postcondition: each step runs at most once across reloads; no duplicate registration.

  let session = await resumeOrOpen(task, agent, store);

  for (let i = task.cursor; i < task.steps.length; i++) {
    const step = task.steps[i];

    // Loop invariant: all steps with index < i are completed and checkpointed.
    if (step.completed) { task.cursor = i + 1; continue; }

    queue.showCurrent(task.service, step);

    if (step.kind === "humanHandoff") {
      await agent.handToUser(session, step.humanReason!);
      queue.markNeedsHuman(task.id, step.humanReason!);
      await store.checkpoint(task, session);   // persist BEFORE awaiting human
      return;                                  // resume() continues after user acts
    }

    if (step.kind === "fillNonSecret") {
      await agent.runStep(session, step);
    }

    step.completed = true;
    task.cursor = i + 1;
    await store.checkpoint(task, session);     // checkpoint after every step
  }
}

async function resumeOrOpen(task, agent, store) {
  const saved = await store.loadSession(task.service, task.idempotencyKey);
  if (saved) return agent.restore(saved);       // no new registration attempt
  const s = await agent.openSession(task.service);
  await store.checkpoint(task, await agent.snapshot(s));
  return s;
}
```

**Preconditions:** `task.idempotencyKey` persisted; `LaunchPlan.confirmed`.
**Postconditions:** every step executes at most once even across reloads; human-required steps pause with state saved.
**Loop Invariants:** all steps before `cursor` are completed and checkpointed; a reload rebuilds `task` from the store and continues at `cursor`.

### Registry export (secret-free)

```typescript
function exportRegistry(entries: AccountEntry[]): RegistryExport {
  // Postcondition: output contains no passwords/codes/secrets.
  return {
    version: 1,
    accounts: entries.map(e => ({
      service: e.service,
      handle: e.handle,
      url: e.url,
      login: e.login,
      statuses: e.statuses,
      passwordRef: e.passwordRef ?? null  // reference only; never a secret
    }))
  };
}
```

**Preconditions:** entries are validated `AccountEntry` values.
**Postconditions:** no field in the result contains a secret; `passwordRef` is a name/link only.

## Key Functions with Formal Specifications

### `resolveAvailability(name, svc, provider): Promise<AvailabilityResult>`
- **Preconditions:** non-empty `name`; provider matches service.
- **Postconditions:** returns one of four states; errors/timeouts → `unverified`; `invalid`/`unverified` include `reason`.

### `runTask(task, agent, store, queue): Promise<void>`
- **Preconditions:** idempotency key persisted; plan confirmed.
- **Postconditions:** at-most-once step execution across reloads; human steps pause with checkpoint saved.

### `setStatus(service, kind, value, source): void`
- **Preconditions:** `service` exists in registry.
- **Postconditions:** only the targeted `kind` changes; `source` distinguishes platform-confirmed from manual.

## Example Usage

```typescript
// 1) Check availability for the chosen coverage mode
const services = planner.resolveServices("mandatoryPlusFuture", selection);
const results = await checker.checkAll("nightjar", services);
// results: [{service:"github", state:"available", source:{kind:"platform",via:"api"}}, ...]

// 2) Build and confirm a plan (automation cannot start until confirmed)
const plan = planner.buildPlan("nightjar", services, results);
plan.confirmed = true; // set by explicit user action in the Plan Preview UI

// 3) Launch; the visible agent runs prep and hands off for sensitive steps
await orchestrator.launch(plan);

// 4) After user completes a handoff (e.g. CAPTCHA) in the visible browser
await orchestrator.handleUserCompleted(taskId);

// 5) Page reload -> resume from the same place, no duplicate registration
await orchestrator.resume(sessionId);

// 6) Export registry (secret-free)
const data = registry.export(entries); // passwordRef is a name/link only
```

## Correctness Properties

### Property 1: No unverified-as-available
For every `AvailabilityResult`, if the underlying check errored, timed out, or was ambiguous, then `state !== "available"` (it is `unverified`).
`∀ r. errored(r.rawCheck) ⟹ r.state = "unverified"`

### Property 2: Confirmation gate
Automation starts only when the plan is confirmed.
`launch(plan) runs ⟹ plan.confirmed = true`

### Property 3: Idempotent resume
Across any number of reloads, each automation step executes at most once and no duplicate registration is created.
`∀ step. executions(step) ≤ 1`

### Property 4: Status independence
Updating one status kind leaves the other two unchanged.
`set(s, k, v) ⟹ ∀ k' ≠ k. status(s, k') unchanged`

### Property 5: Source distinction
A manually confirmed status is distinguishable from a platform-confirmed one.
`status.source.kind = "manual" ≠ status.source.kind = "platform"`

### Property 6: Secret-free export
No exported field contains a password, code, or secret.
`∀ field ∈ export. ¬isSecret(field)`

### Property 7: Four-state totality
Every result is exactly one of available/taken/invalid/unverified.
`∀ r. r.state ∈ {available, taken, invalid, unverified}`

### Property 8: No fabricated success
No registration is reported as `done` unless its outcome was positively confirmed (platform success signal or explicit user confirmation). Any unconfirmed outcome (timeout, interrupted navigation, bot-check, selector drift) is `unverified` or `failed`, never `done`.
`∀ s. status(s, "registration").value = "done" ⟹ confirmed(s)`

### Property 9: Agent never types a secret
The automation agent never types, stores, or transmits a secret (password, OTP/2FA code, payment details); every secret-bearing step is performed by the human in the visible browser.
`∀ step. isSecretStep(step) ⟹ performedBy(step) = "human" ∧ ¬agentTyped(step)`

### Property 10: Autonomy guard
The agent auto-executes a step only when the autonomy policy classifies it `AUTO`; `USER_DECISION` and `USER_REQUIRED` steps are always handed to the user.
`∀ step. agentAutoExecuted(step) ⟹ classify(step) = "AUTO"`

## Error Handling

### Check failure or timeout
**Condition**: provider throws, times out, or returns an ambiguous response.
**Response**: result becomes `unverified` with a `reason`; card shows an "unverified" style, never "available".
**Recovery**: offer manual re-check; a manual assertion is recorded with `source.kind = "manual"`.

### Human-required step
**Condition**: login, phone, code, CAPTCHA, payment, or account-creation confirmation.
**Response**: agent pauses, checkpoints state, surfaces the visible browser, and marks the queue item `needsHuman` with the reason.
**Recovery**: user acts in the browser; orchestrator resumes after `handleUserCompleted`.

### App-required service (e.g. Telegram)
**Condition**: service `capability = "manual-app"`.
**Response**: open a separate manual step with instructions; do not block other services.
**Recovery**: user completes in the app, then marks the step done; other tasks continue in parallel.

### Reload mid-flow
**Condition**: page reloads while a task is running.
**Response**: rebuild tasks from the persistent store and restore session `storageState`.
**Recovery**: resume at `cursor`; idempotency key prevents a duplicate registration.

## Testing Strategy

### Unit Testing Approach
Cover the four-state mapping (especially error/timeout → `unverified`), coverage-mode expansion, plan confirmation gating, status independence, idempotency-key derivation, and secret-free export. Target full coverage of the safety-critical `resolveAvailability` and `runTask`.

### Property-Based Testing Approach
- No error maps to `available` (generate arbitrary provider outcomes including throws/timeouts).
- Replaying a task after arbitrary interruption points never exceeds one execution per step and never duplicates a registration.
- Export output contains no secret-shaped fields for arbitrary registries.

**Property Test Library**: fast-check (TypeScript).

### Integration Testing Approach
Drive the full demo path (name → report) against test adapters; run at least one live adapter (API-based, e.g. a code-hosting service) end to end. Verify UI badges `TEST` scenarios distinctly and that a simulated reload resumes correctly.

## Performance Considerations
Availability checks run concurrently with a bounded pool and per-service timeouts so one slow provider cannot stall the report. Browser sessions are opened lazily per attempted service and reused via restored `storageState`.

## Security Considerations
Passwords, codes, and secrets never enter application storage or exports; only a password-manager reference (name/link) is stored. Each service runs in an isolated browser context so credentials cannot leak across services. Sensitive steps are always performed by the human in the visible browser, never automated. The security-setup stage surfaces 2FA and account-recovery recommendations per account.

**Never-type-secrets rule (enforced by the agent).** The browser automation agent runs in the **local Node.js companion process** and is hard-gated by the `AutonomyPolicy` (Automation Agent §4): any secret-bearing step (`password`, `code`/OTP, `payment`, plus `phone` and `captcha`) is escalated to the human in the visible browser and is **never** typed, captured, or transmitted by the agent. Non-secret captured values (handle, display name, bio) are the only form data checkpointed. When `connectOverCDP` is used to attach to the user's own running browser, the agent still never enters secrets; it only reuses the existing authenticated session. The control channel between the browser-tab UI and the local agent is a loopback-only connection (`127.0.0.1` / in-process IPC) and carries no secret payloads.

## Dependencies
- React + TypeScript (frontend)
- Playwright (visible, isolated browser automation with `storageState` persistence; `connectOverCDP` for optional attach-to-running-browser)
- **A local Node.js agent process** that hosts Playwright and exposes the control channel to the UI — packaged either as a **desktop shell (Electron or Tauri)** bundling UI + agent + browser, or as a **locally launched helper daemon** the web UI connects to over `ws://127.0.0.1:<port>` (see Automation Agent §1). The demo path is satisfiable by a `MockAgent` implementing the same control-channel interface with no live browser.
- fast-check (property-based testing)
- A persistent progress store (e.g. local filesystem/DB for checkpoints and session state)
- The user's own password manager (referenced only; never read secrets into the app)
