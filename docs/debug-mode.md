# 🐞 Debug Mode (development only)

A development-only agent mode for testing how registration proceeds through its
stages, with full evidence so failures can be reproduced and fixed one at a time.

> **Not for production.** Debug mode is for running the system against a test
> account while we build out per-service registration flows.

## Enable it

```dotenv
AGENT_MODE=debug
```

Then start the agent (`pnpm dev:agent`). The startup banner shows `mode: debug`.

## What it does differently

| Behavior | Debug mode |
|----------|------------|
| Execution | **Strictly sequential** — one task at a time; the next starts only after the current finishes (or is aborted) |
| Logging | A full **reproducible trace** (think / act / observe / handoff / user-action / state-change / reconcile / checkpoint / error) |
| Account state | **Reconciles the true state** before acting — detects an already-existing account even if a save was missed, and resumes at the right stage |
| Resume | Per-site, via the same checkpoint store as the real driver |
| Browser | Real isolated Playwright sessions (same sandbox mechanics) |

## The trace

Every run writes an append-only JSONL file:

```
<PMH_DATA_DIR>/debug/run_<timestamp>.jsonl
```

Each line is one `TraceRecord`:

```jsonc
{ "seq": 8, "at": 1700000000000, "runId": "run_…",
  "kind": "reconcile", "service": "github",
  "message": "public probe says handle is taken -> account already exists",
  "detail": { "accountExists": true, "probeState": "taken", "resumeStage": "brandSetup" } }
```

Record kinds:

- `run-start` / `run-end` — run boundaries
- `task-start` / `task-end` — per-service task boundaries
- `think` — what the agent intended / reasoned
- `act` — an action it performed (navigate, fill non-secret, click…)
- `observe` — what it saw as a result
- `handoff` — control handed to the user (with `humanReason`)
- `user-action` — the user did something ("I'm done", a decision)
- `state-change` — an account/stage status changed
- `reconcile` — the result of account-state reconciliation
- `checkpoint` — progress persisted (storageState + cursor)
- `error` — something failed

Records are also mirrored to the console (prefixed `🐞`) during the run.

## Account-state reconciliation

Before (re)doing work, the agent reconciles the TRUE state of the account using
two independent signals:

1. **Public availability probe** — if the handle now reads `taken`, an account
   already exists, so registration is NOT re-attempted (no duplicates).
2. **Live session marker** — a logout/profile element on the current page is
   treated as "logged in / account exists".

If an account exists, `registration` is marked done and the agent resumes at the
first unfinished stage (`brandSetup`, then `securitySetup`). This is what lets it
recover when an account was created but the checkpoint save was missed.

The three stages, in order: **registration → brandSetup → securitySetup**.

## Inspecting a run

- `listRuns(dataDir)` — ids of saved runs (most recent first)
- `loadTrace(dataDir, runId)` — the full ordered record list for replay

## Example (two tasks, run sequentially)

```
🐞 TASK-START    [github] queued github for "torvalds"
🐞 TASK-START    [crates] queued crates for "kiroween"
🐞 THINK         [github] Start task for GitHub. Plan: reconcile -> …
🐞 ACT           [github] navigate to https://api.github.com/users/
🐞 OBSERVE       [github] navigation ok
🐞 RECONCILE     [github] public probe says handle is taken -> account already exists
🐞 STATE-CHANGE  [github] registration => done (account already exists)
🐞 THINK         [github] resume at stage "brandSetup" (index 1 of 3)
🐞 CHECKPOINT    [github] progress persisted
🐞 TASK-END      [github] task complete for github
🐞 THINK         [crates] Start task for crates.io …   ← only AFTER github finished
```
