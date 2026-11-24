# 🎃 How It Works

This document walks the full journey from typing a name to a per-account report, and
explains the mechanics of the browser agent that makes it happen.

---

## The user journey

```
Name  →  Availability  →  Coverage & Plan  →  Confirm  →  Email  →  Launch
                                                                      │
                                   ┌──────────────────────────────────┘
                                   ▼
          Registration  →  Brand setup  →  Security setup  →  Report / Registry
```

### 1. Choose a name

The user types a desired handle, or asks PickMyHandle to suggest variants. There's no
commitment yet — this just feeds the availability check.

### 2. See honest availability

The name is checked across the selected services. Each service returns exactly one of
four states, rendered as a distinct card:

| State | Meaning | Card style |
|-------|---------|-----------|
| 🟢 `available` | Confirmed free to claim | green |
| 🔴 `taken` | Confirmed already in use | red |
| 🟠 `invalid` | Breaks the service's naming rules (with reason) | amber |
| ⚪ `unverified` | The check couldn't be confirmed (with reason) | grey |

The cornerstone rule: **a timeout, error, or ambiguous response becomes `unverified`,
never `available`.** The user can manually re-check or assert a result, but a manual
assertion is tagged as such and never masquerades as a platform-confirmed one.

### 3. Pick a coverage mode

- **Mandatory only** — the services the brand needs now.
- **Mandatory + future** — essentials plus a few selected for later.
- **All supported** — claim the name everywhere, to protect the brand.

### 4. Review and confirm the plan

PickMyHandle builds a plan: the exact service list, each service's current availability,
and whether it will be attempted (a `taken` or `invalid` service is skipped by default).
**Nothing runs until the user confirms the plan.**

### 5. Set up email first

Many signups need an email. The user either:
- **connects an existing brand email**, or
- **opens the official provider form** to create a dedicated one, confirming it in the
  browser.

### 6. Launch — the agent takes over (visibly)

For each service in the plan, the agent opens an isolated, headed browser session and
runs the platform-allowed preparatory steps, narrating the current action in the UI.
When a human is needed, it hands over (see below). Three statuses advance independently:
**registration**, then optionally **brand setup**, then **security setup**.

### 7. Read the report / manage the registry

At any point the user sees a per-account report and can **import/export** the registry
(service, handle, URL, login, statuses, and a password-manager reference — never
secrets).

---

## The visible action queue

The queue is the single place that answers "what's happening and where am I needed?"
Every service task appears with its current action and status:

```
┌─────────────────────────────────────────────────────────────┐
│  🎃 Action Queue                                              │
├─────────────────────────────────────────────────────────────┤
│  github      ✅ registration done        (platform-confirmed) │
│  reddit      ⏳ filling display name...                        │
│  gitlab      🙋 NEEDS YOU: solve the CAPTCHA, then "I'm done"  │
│  telegram    📱 manual step: open the app and register        │
│  medium      ⚪ unverified: request timed out — retry?         │
└─────────────────────────────────────────────────────────────┘
```

A glance tells the user what's done, what's running, and exactly where a human is
required.

---

## Where the agent runs

Playwright drives a browser from a Node.js process — it **cannot run inside a browser
tab**. So PickMyHandle has two cooperating parts:

```
 ┌─────────────────────┐        loopback control channel        ┌──────────────────────┐
 │  React UI (browser) │  <── start / resume / abort ─────────  │  Local Node.js agent  │
 │  search · cards ·   │  ─── currentAction · NEEDS_HUMAN ────> │  (Playwright host)    │
 │  queue · statuses   │  ─── status · checkpointed ──────────> │                       │
 └─────────────────────┘                                        └───────────┬───────────┘
                                                                             │
                                                     ┌───────────────────────┼───────────────────────┐
                                                     ▼                       ▼                       ▼
                                             context: github         context: reddit         context: ...
                                              (headed, isolated)      (headed, isolated)      (headed, isolated)
```

The UI only renders state and relays intent; all privileged automation happens in the
local process. For the demo, a **MockAgent** implements the same control-channel
contract with no live browser, so the full path (name → report → queue) is exercisable
without any browser dependency.

---

## Acting vs. handing over control

The agent only ever runs **platform-allowed, non-secret** steps: navigate, fill
non-secret fields (username, display name, bio), click a neutral continue. A handoff to
the human happens two ways:

### Proactive handoff
Steps known in advance to need a human are pre-marked in the service's scenario script:
`login`, `phone`, `code`, `captcha`, `payment`, `confirmAccount`.

### Reactive handoff
Runtime detectors catch a human-required moment even when it wasn't pre-declared — a
CAPTCHA iframe appears, an OTP field shows up, a payment interstitial loads. The first
matching detector raises `NEEDS_HUMAN`.

### The handoff mechanic
When either path fires, the agent:
1. **stops acting** immediately,
2. **brings the right browser window to the foreground**,
3. **highlights** the pending field or region,
4. posts a **`NEEDS_HUMAN`** card to the queue with a plain-language reason and
   instructions,
5. **checkpoints and waits.**

The user finishes in one of two ways:
- **Explicit "I'm done" (the safe default)** — the authoritative signal.
- **Optional auto-continuation** — a detector notices the expected success (URL changed,
  post-login element appeared) and continues. Auto-continuation never overrides a
  still-pending secret step; the explicit button is always available.

---

## What the agent may do on its own

Every step is classified before it runs:

| Action | Autonomy | Performed by |
|--------|----------|--------------|
| Navigate to an allowed URL | **AUTO** | Agent |
| Fill non-secret fields (username, bio) | **AUTO** | Agent |
| Click neutral continue/next | **AUTO** | Agent |
| Accept Terms of Service | **USER_DECISION** | User confirms |
| Pick which suggested handle to use | **USER_DECISION** | User |
| Accept/replace a generated avatar | **USER_DECISION** | User |
| Final "Create account" | **USER_DECISION** | User confirms |
| Password entry | **USER_REQUIRED** (secret) | **User only** |
| OTP / 2FA code | **USER_REQUIRED** (secret) | **User only** |
| Phone number + SMS | **USER_REQUIRED** | **User only** |
| Payment / card details | **USER_REQUIRED** (secret) | **User only** |
| Solve CAPTCHA | **USER_REQUIRED** | **User only** |

**The agent never types, stores, or transmits a secret.** Secret-bearing steps are
always escalated to the human in the visible browser.

---

## Pause, resume, and no duplicates

Progress is checkpointed after every step and before awaiting any human. A checkpoint
records the step cursor, the `storageState` snapshot, the idempotency key, any pending
human state, and the captured **non-secret** field values.

On a reload or restart:
1. the UI reconnects to (or relaunches) the local agent,
2. the saved `storageState` is loaded into a fresh or reused context,
3. execution continues at the cursor; already-completed steps are skipped.

**Idempotency guard:** before any step that *creates* a registration, the agent checks a
persisted "already-created" marker and/or probes whether the account already exists. If
it does, the step is skipped. A reload during or after a submit therefore never
double-submits.

---

## App-required services (e.g. Telegram)

Some services require their own app and can't be driven in a browser. These are **never
auto-driven**: the agent emits a manual-step card with instructions, and the orchestrator
continues working on other services in parallel. The result is recorded only when the
user confirms completion.

---

## When things go wrong (and why that's fine)

Real signup flows fight automation. Every nuance resolves to either a human handoff or an
`unverified`/`failed` status with a reason — **never a fabricated success**:

| Situation | Outcome |
|-----------|---------|
| Bot-check / CAPTCHA / "unusual activity" | reactive handoff → `NEEDS_HUMAN (captcha)` |
| Rate limited | `unverified` — "rate-limited, retry later" |
| Selector drift / site redesign | graceful degradation → full manual handoff (never guess) |
| Network timeout | `unverified` with a reason; cursor doesn't advance |
| Interrupted submit (unknown result) | idempotency probe on resume; stays `unverified` until existence is confirmed |

Only platform-allowed steps are performed, and each platform's Terms of Service and
automation policy are respected. Anything sensitive or disallowed defers to the human.
