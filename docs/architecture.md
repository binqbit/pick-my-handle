# 🎃 Architecture

This document describes the system structure: the runtime topology, the layered
components, the core data models, and the invariants the implementation must uphold. It
summarizes and cross-references the full design in
[`.kiro/specs/pick-my-handle/design.md`](../.kiro/specs/pick-my-handle/design.md).

---

## Layered overview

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

- **UI** renders search, cards, plan, queue, status board, and registry. It holds no
  automation privileges.
- **Core** is pure domain logic: checking, planning, orchestration, status, registry,
  email onboarding.
- **Providers** wrap each service behind a uniform adapter interface, with three kinds:
  live API, live browser scenario, and mock/test.
- **Infrastructure** provides the visible isolated browser agent, the persistent progress
  store, and the password-manager reference boundary.

---

## Runtime topology (why there are two processes)

Playwright controls a browser from Node.js and **cannot run inside a browser tab**. The
React UI therefore cannot drive it directly. The system splits into a UI process and a
local agent process that talk over a loopback control channel.

```mermaid
graph LR
    subgraph BrowserTab[React UI - browser tab]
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
    UIApp <-->|start / resume / abort,<br/>currentAction, NEEDS_HUMAN,<br/>userCompleted, status| Ctrl
    Ctrl --> PW
    PW --> Ctx1
    PW --> Ctx2
    PW --> CtxN
```

**Sandbox layer (implemented):** the agent hosts a `SandboxManager` that owns a
Xvfb display and creates at most one `BrowserSandbox`
(= one persistent Chrome profile under `<dataDir>/profiles/<key>`, driven by Patchright) per service. Each sandbox can navigate, fill
non-secret fields, run reactive handoff detectors, snapshot/restore
`storageState`, and bring its window to the foreground for a human handoff. A
`CheckpointStore` persists each session (cursor + storageState + idempotency key
+ pending-human state) under `<PMH_DATA_DIR>/sessions/`, so a reload resumes the
same session rather than starting a duplicate. The `PlaywrightAgentDriver` wires
these together behind the same control-channel contract as the `MockAgent`.
Set `AGENT_BROWSER_PATH` to use a system browser when the bundled Chromium can't
load (e.g. NixOS).

**Packaging options:**
- **Desktop shell (preferred for a product):** Electron or Tauri bundles the UI, the Node
  agent, and a Playwright browser; the control channel is a loopback connection inside one
  installed app.
- **Local helper daemon:** a standalone `pick-my-handle-agent` the user starts; the web UI
  connects to `ws://127.0.0.1:<port>`.

**Demo fallback:** a `MockAgent` implements the same control-channel interface with no live
browser, keeping the full demo path runnable with zero browser dependency.

---

## Session isolation

Each service gets **one Playwright `BrowserContext`** — an isolated cookie jar +
localStorage + `storageState`. Credentials never cross service boundaries.

| Isolation mode | Use | Trade-off |
|----------------|-----|-----------|
| `isolatedStorageState` (default) | Fresh context, snapshot `storageState` per step | Lightweight, serializable, resumable; user must log in in-agent |
| `persistentContext` | On-disk user-data dir | Keeps service workers/IndexedDB; heavier, harder to snapshot |
| `attachOverCdp` (opt-in) | Attach to the user's running Chrome via CDP | Reuses existing logins; weak isolation, more fragile |

The default is a fresh isolated context with `storageState` snapshot/restore, which is the
basis for pause-and-resume. `connectOverCDP` is an opt-in convenience with the isolation
trade-off surfaced to the user.

---

## Component responsibilities

| Component | Responsibility |
|-----------|----------------|
| **Availability Checker** | Resolve a name to one of four states per service; errors/timeouts → `unverified`, never `available` |
| **Coverage Planner** | Expand a coverage mode into concrete services; build a confirmable plan |
| **Automation Orchestrator** | Drive per-service tasks, manage handoff, checkpoint and resume idempotently |
| **Browser Automation Agent** | Run visible isolated sessions; snapshot/restore `storageState`; hand the browser to the user |
| **Status Manager** | Track three independent statuses; record platform-confirmed vs. manual |
| **Registry Manager** | Import/export with no secrets — only a password-manager reference |
| **Email Onboarding** | Connect an existing brand email or open the official creation form |

---

## Core data models

The authoritative definitions live in the design doc; the load-bearing shapes are:

### Four-state availability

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

### Coverage and plan

```typescript
type CoverageMode = "mandatoryOnly" | "mandatoryPlusFuture" | "all";

interface LaunchPlan {
  name: Handle;
  services: PlannedService[];
  confirmed: boolean;        // must be true before launch
}
```

### Account with three independent statuses

```typescript
type StatusKind  = "registration" | "brandSetup" | "securitySetup";
type StatusValue = "notStarted" | "inProgress" | "needsHuman" | "done" | "failed";

interface AccountEntry {
  service: ServiceId;
  handle: Handle;
  url: string;
  login: string;
  statuses: AccountStatus;   // registration / brandSetup / securitySetup
  passwordRef?: string;      // name or link in the user's password manager ONLY
}
```

### Automation, autonomy, and checkpoint

```typescript
type HumanReason =
  | "login" | "phone" | "code" | "captcha"
  | "payment" | "confirmAccount" | "appRequired" | "decision";

type AutonomyLevel = "AUTO" | "USER_DECISION" | "USER_REQUIRED";

interface AutomationCheckpoint {
  taskId: TaskId;
  service: ServiceId;
  idempotencyKey: string;                      // stable per (name, service)
  cursor: number;                              // next step to run
  sessionState: SessionState;                  // includes storageState snapshot
  pendingHuman?: { reason: HumanReason; instructions: string };
  capturedNonSecret?: Record<string, string>; // handle/displayName/bio only — never secrets
  createdMarker?: boolean;                     // idempotency: registration already created
}
```

---

## Control channel (UI ↔ agent)

A typed, bidirectional, loopback-only channel. Messages are tagged unions so both
directions are exhaustively handled.

```typescript
// UI -> Agent
type UiToAgent =
  | { type: "start";  taskId: TaskId; service: ServiceId; plan: LaunchPlan }
  | { type: "resume"; sessionId: SessionId }
  | { type: "abort";  taskId: TaskId }
  | { type: "userCompleted"; taskId: TaskId }                         // explicit "I'm done"
  | { type: "userDecision"; taskId: TaskId; decision: UserDecision }; // ToS/handle/avatar/create

// Agent -> UI
type AgentToUi =
  | { type: "currentAction"; taskId: TaskId; service: ServiceId; description: string }
  | { type: "needsHuman"; taskId: TaskId; reason: HumanReason; instructions: string }
  | { type: "status"; service: ServiceId; kind: StatusKind; value: StatusValue; source: ResultSource }
  | { type: "checkpointed"; taskId: TaskId; cursor: number }
  | { type: "error"; taskId: TaskId; reason: string }                 // becomes unverified/failed
  | { type: "agentReady"; version: string };
```

The channel is loopback-only (`127.0.0.1` / in-process IPC) and carries **no secret
payloads**.

---

## Data flow (launch)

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

---

## Invariants the implementation must uphold

These are enforced in code and verified with property-based tests (fast-check):

1. **No unverified-as-available** — any errored/timed-out/ambiguous check yields
   `unverified`, never `available`.
2. **Confirmation gate** — automation runs only when `LaunchPlan.confirmed === true`.
3. **Idempotent resume** — each step executes at most once across reloads; no duplicate
   registration.
4. **Status independence** — updating one status kind leaves the other two unchanged.
5. **Source distinction** — a manually confirmed status is distinguishable from a
   platform-confirmed one.
6. **Secret-free export** — no exported field contains a password, code, or secret.
7. **Four-state totality** — every result is exactly one of the four states.
8. **No fabricated success** — a registration is `done` only when positively confirmed;
   otherwise `unverified`/`failed`.
9. **Agent never types a secret** — every secret-bearing step is performed by the human.
10. **Autonomy guard** — the agent auto-executes only steps classified `AUTO`.

---

## Testing strategy

- **Unit** — four-state mapping (especially error/timeout → `unverified`), coverage-mode
  expansion, plan confirmation gating, status independence, idempotency-key derivation,
  secret-free export.
- **Property-based (fast-check)** — no error maps to `available`; replaying a task after
  arbitrary interruption never exceeds one execution per step and never duplicates a
  registration; export output never contains secret-shaped fields.
- **Integration** — the full demo path against test adapters, plus at least one live
  API-based adapter end to end; verify `TEST` badging and that a simulated reload resumes
  correctly.

---

## Security posture

- Passwords, codes, and secrets never enter app storage or exports; only a
  password-manager reference (name/link) is kept.
- Each service runs in an isolated context, so credentials cannot leak across services.
- Sensitive steps are always performed by the human in the visible browser.
- The agent is hard-gated by the autonomy policy: secret-bearing steps are escalated,
  never automated.
- The UI↔agent control channel is loopback-only and secret-free.
