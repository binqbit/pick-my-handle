# Design Document

## Overview

This rework replaces `FormAgent`'s single-pass, keyword-based hand-off logic with a five-stage **Decision Pipeline** that runs every turn: **Environment Analysis → Planner → Act → Observe → (conditionally) Verification Pass**. A **Strategy Ladder** state machine absorbs stalls (clicks that don't move the page, repeated `pageSignature`s) without escalating to the user, and a **Verifier** — a second, independent LLM call — is the only path that can turn a Planner's `blockerClaim` into an actual `Hand_Off`. The Reddit bug (hand-off triggered by the word "captcha" in the title/URL of a page with no visible CAPTCHA) is fixed structurally: blocker candidates are computed only from **Visibility Facts** of real DOM elements, never from `title`/`url` text matching.

The big `formAgent.ts` (693 lines, one class doing snapshot + plan + verify + message + loop) is split into six focused modules under `apps/agent/src/pipeline/decision/`:

```
apps/agent/src/pipeline/decision/
  analysis.ts        Environment Analysis: snapshot + screenshot + Visibility Facts + blocker candidates
  planner.ts          Planner LLM call + request/response contract + prompt
  verifier.ts          Verification Pass LLM call + request/response contract + prompt
  ladder.ts            Strategy Ladder state machine (pure)
  handoff.ts           Hand-off / credentials-request message building
  decisionLog.ts        Decision_Log writer (wraps TraceLogger)
  pipeline.ts           FormAgent replacement: wires the above into the per-turn loop
  types.ts              Shared contracts (PlannerOutput, VerifierResult, VisibilityFacts, …)
```

`formAgent.ts` is deleted; `apps/agent/src/pipeline/pipeline.ts` exports a `FormAgent`-shaped class (`DecisionPipelineAgent`) with the same public `drive()` signature consumed by `orchestrator.ts`, so the orchestrator's call site changes only in its result-mapping, not its call shape.

## Architecture

```
                 ┌─────────────────────────────────────────────────────────┐
                 │                     pipeline.ts (loop)                    │
                 │                                                           │
   turn start →  │  1. analysis.ts: snapshot() + screenshot() + visibility() │
                 │  2. ladder.ts:   currentStep(state)                       │
                 │  3. planner.ts:  plan(envResult, facts, ladderStep, fb)   │
                 │  4. apply actions via BrowserSandbox.applyFormAction      │
                 │  5. analysis.ts: re-snapshot (Req 1.7)                    │
                 │  6. ladder.ts:   advance(state, observedProgress)         │
                 │                                                           │
                 │  if planner returned blockerClaim AND ladder.exhausted(): │
                 │  7. verifier.ts: verify(claim, freshScreenshot, facts)    │
                 │       confirmed  → handoff.ts: buildHandoff(...) → PAUSE  │
                 │       !confirmed → feedback into next planner turn (4.7)  │
                 │                                                           │
                 │  if planner returned credentialsRequest:                  │
                 │       handoff.ts: buildCredentialsRequest(...) → PAUSE    │
                 │                                                           │
                 │  decisionLog.ts: record(...) at every step above          │
                 └─────────────────────────────────────────────────────────┘
```

Each module is a pure function (or a thin class wrapping one effectful boundary: the LLM `fetch` call or the `BrowserSandbox`), which keeps `ladder.ts`, `handoff.ts`, and most of `planner.ts`/`verifier.ts` (parsing, prompt building, fail-closed guard) unit- and property-testable with no network and no browser.

## Components and Interfaces

### 1. `analysis.ts` — Environment Analysis

```typescript
export interface VisibilityFacts {
  /** True if the element (or an ancestor) is display:none or visibility:hidden/collapse. */
  rendered: boolean;
  /** True if opacity > 0, rendered, and no aria-hidden="true" ancestor. */
  visible: boolean;
  /** True if the element's bounding rect intersects the current viewport. */
  inViewport: boolean;
  /** getBoundingClientRect().width/height both > 0. */
  nonZeroSize: boolean;
  /** Any ancestor (inclusive) has aria-hidden="true". */
  ariaHiddenAncestor: boolean;
  /** True only for the known invisible-reCAPTCHA-badge pattern (see below). */
  isInvisibleRecaptchaBadge: boolean;
}

/** A blocker candidate found on the VISIBLE page, with evidence to re-verify later. */
export interface BlockerCandidate {
  /** Stable ref (data-pmh-ref) or a synthetic ref for a non-interactable node (e.g. a challenge iframe). */
  evidenceRef: string;
  type: 'captcha' | 'code' | 'deviceVerification' | 'payment';
  /** Short, human-checkable description of what was matched, e.g. "visible reCAPTCHA challenge iframe". */
  evidence: string;
  facts: VisibilityFacts;
}

export interface EnvironmentSnapshot {
  url: string;
  title: string;
  interactables: InteractableSnapshot; // from browserSandbox.ts, unchanged
  visibility: Map<string, VisibilityFacts>; // keyed by ref, covers every interactable + every blocker candidate
  blockerCandidates: BlockerCandidate[];
  screenshotBase64: string | null; // null when vision is off or capture failed
  pageSignature: string; // moved here verbatim from formAgent.ts
}

export async function analyzeEnvironment(
  sandbox: BrowserSandbox,
  opts: { vision: boolean },
): Promise<EnvironmentSnapshot>;
```

**Visibility Facts computation** (serialized into `page.evaluate`, same inlining constraint as today's `describeInteractables` — no nested named functions):

- `rendered`: walk from the element to `document.body` checking `getComputedStyle(el).display !== 'none'` and `visibility` not in `('hidden','collapse')` at every ancestor level (a `display:none` ancestor hides descendants even if their own computed style says `block`).
- `visible`: `rendered && getComputedStyle(el).opacity !== '0' && !ariaHiddenAncestor`.
- `inViewport`: `getBoundingClientRect()` intersects `{0,0,innerWidth,innerHeight}` with non-zero overlap.
- `nonZeroSize`: `rect.width > 0 && rect.height > 0` (matches the existing `tooSmall` check already used for interactables, reused here for blocker candidates too).
- `ariaHiddenAncestor`: walk ancestors for `aria-hidden="true"`.
- `isInvisibleRecaptchaBadge`: true when the element matches Google's badge markup — `.grecaptcha-badge` class, or an iframe whose `src` matches `recaptcha/api2/anchor` **and** `nonZeroSize` is false or the badge container has `visibility:hidden`/is positioned off-screen (`right: -9999px` pattern). The badge is reCAPTCHA v3 / invisible v2's corner widget; it is never a blocker even though its iframe `src` contains "recaptcha".

**Blocker candidate detection** (replaces `detectBlocker` + `sandbox.pendingVerification()`):

| Type | Source elements | Visible-content rule |
|---|---|---|
| `captcha` | Challenge iframes (`src` matches `recaptcha/api2/bframe`, `hcaptcha.com/captcha`, `challenges.cloudflare.com`), `.g-recaptcha`/`.h-captcha`/`[data-sitekey]` widget containers | Candidate only if `visible && inViewport && nonZeroSize && !isInvisibleRecaptchaBadge`. The anchor/badge iframe and any match found only in `title`/`url`/hidden DOM is **never** a candidate (Req 1.3, 2.2). |
| `code` (OTP) | Inputs with `autocomplete="one-time-code"` or `name`/label matching `otp\|verif\|one-time` (today's `isOtp` flag) | Candidate only if the input is `visible` and `nonZeroSize`. |
| `deviceVerification` (replaces `pendingVerification()`'s QR/phone-approval path) | Visible text blocks matching "scan the QR", "check your phone/device", "approve ... on your phone", "2-step/2FA", computed from **visible `innerText` only** (text inside `display:none`/`aria-hidden` nodes is excluded by walking only visible text nodes, not `document.body.innerText`) | Candidate only if the matched text node is `visible`. |
| `payment` | Inputs with `autocomplete="cc-number"`, `name` matching `card\|cvc\|security code` | Candidate only if `visible && nonZeroSize`. |

This table is the structural fix for Req 1.3/2.2: the old `detectBlocker` ran `` `${snap.title} ${snap.url}`.toLowerCase() `` through a regex — that code path is deleted, not reused.

### 2. `planner.ts` — the Planner contract

```typescript
export interface PlannerOutput {
  actions: FormActionCmd[];
  /** A claim that a specific visible blocker prevents progress. No "reason" enum — points at evidence instead. */
  blockerClaim?: { type: 'captcha' | 'code' | 'deviceVerification' | 'payment'; evidenceRef: string };
  /** Present when a login is needed and no credentials are available. */
  credentialsRequest?: { service: string; note?: string };
  done?: boolean;
  note?: string;
  say?: string;
}
```

There is **no `needsHuman` field**. The legacy `heuristicPlan` (offline guesser) is gone too: with no `LLM_Key`, the pipeline never calls `planner.ts` at all (see "No-key behavior" below).

**System prompt changes** from today's `SYSTEM_PROMPT` in `formAgent.ts`:
- Remove every mention of `needsHuman`/`"reason":"captcha|code|payment|login"` from the output contract.
- Add: *"You do not decide whether the user is interrupted. If you believe a CAPTCHA, verification code, device-approval step, or payment field blocks you, set `blockerClaim` with the exact element `ref` you believe is the blocker (`evidenceRef`) — a separate check will verify it before anyone is asked for help. Only claim a blocker for something you can SEE rendered on screen right now, never because of a word in the title, URL, or a hidden/offscreen element. If you are not sure, keep acting instead of claiming a blocker."*
- Add: *"If credentials are needed to sign in to an existing account and none were given to you, set `credentialsRequest` instead of guessing a password or giving up silently."*
- Keep the autonomy rules (pick sensible defaults, fill DOB only via facts, prefer progress, scroll, say).
- Add the ladder step as an explicit input field (`ladderStep: 'click' | 'scroll' | 'wait' | 'tryAnotherPath' | 'useAnotherOption'`) and an instruction: *"The system has chosen this turn's STRATEGY: when it is `useAnotherOption`, prefer an option that needs nothing external — the email field — over Google/Apple/phone sign-in options, if an email option is visible."*
- Add the verifier feedback field (`previousBlockerRejected: { type, reason } | undefined`) with the instruction: *"If present, a prior blocker claim of this type was checked and found NOT confirmed — do not repeat the same claim; keep acting."*

### 3. `verifier.ts` — the Verification Pass

```typescript
export interface VerifierRequest {
  blockerClaim: { type: BlockerType; evidenceRef: string };
  freshScreenshotBase64: string | null;
  visibilityFacts: VisibilityFacts;
  evidenceText: string; // the BlockerCandidate.evidence description
}

export interface VerifierResult {
  verdict: 'confirmed' | 'not_confirmed';
  type: BlockerType;
  whatIsVisible: string;
  reason: string;
}

export async function runVerificationPass(req: VerifierRequest, llm: LlmClient): Promise<VerifierResult>;
```

**Prompt** (new, separate system prompt from the Planner's):

> *"You are a strict, independent SECOND CHECK. You will be shown a claim that a CAPTCHA, verification code, device-approval step, or payment field is blocking an autonomous agent, plus a screenshot and the element's visibility facts (rendered, visible, inViewport, nonZeroSize, ariaHiddenAncestor, isInvisibleRecaptchaBadge). Confirm the claim ONLY if the blocking element is genuinely visible and actionable on screen right now. Treat any of these as automatic disqualifiers: not rendered, not visible, outside the viewport, zero size, hidden by aria-hidden, or an invisible reCAPTCHA badge (the small corner widget, not a challenge). If the screenshot does not show the described blocker, or you are uncertain, return not_confirmed. Reply ONLY with JSON: `{"verdict":"confirmed"|"not_confirmed","type":"captcha"|"code"|"deviceVerification"|"payment","whatIsVisible":"...","reason":"..."}`."*

**Fail-closed guard** — a pure function applied *after* parsing, regardless of what the LLM said:

```typescript
export function applyFailClosedGuard(parsed: VerifierResult, facts: VisibilityFacts): VerifierResult {
  const blockerIsReallyVisible =
    facts.rendered && facts.visible && facts.inViewport && facts.nonZeroSize && !facts.ariaHiddenAncestor && !facts.isInvisibleRecaptchaBadge;
  if (parsed.verdict === 'confirmed' && !blockerIsReallyVisible) {
    return { ...parsed, verdict: 'not_confirmed', reason: `overridden: visibility facts disqualify this element (${parsed.reason})` };
  }
  return parsed;
}
```

This directly implements Req 4.5 as code, not prompt-only trust: even a model that hallucinates "confirmed" cannot produce a hand-off when the facts disagree.

**Fail-closed on error** — `runVerificationPass` catches fetch errors, non-2xx responses, and JSON parse failures, and in every case returns `{ verdict: 'not_confirmed', type: req.blockerClaim.type, whatIsVisible: 'unknown (verification call failed)', reason: '<short error>' }` (Req 4.8); it never throws.

### 4. `ladder.ts` — the Strategy Ladder state machine

```typescript
export type LadderStep = 'click' | 'scroll' | 'wait' | 'tryAnotherPath' | 'useAnotherOption';

export interface LadderState {
  stepIndex: number; // 0..4, indexes LADDER_ORDER
  attemptedActions: FormActionCmd[]; // actions already tried at the CURRENT pageSignature, for Req 3.3
  signatureAtStepStart: string;
}

export const LADDER_ORDER: readonly LadderStep[] = ['click', 'scroll', 'wait', 'tryAnotherPath', 'useAnotherOption'];

export function initLadder(signature: string): LadderState;
export function currentStep(state: LadderState): LadderStep;
export function isExhausted(state: LadderState): boolean; // stepIndex >= LADDER_ORDER.length

/** Progress observed this turn: did the signature change, or did a fill succeed? */
export function recordAttempt(state: LadderState, action: FormActionCmd | undefined, progressed: boolean): LadderState;

/** Advance to the next ladder step (e.g. on repeated signature, or no-progress). Never produces a hand-off. */
export function advance(state: LadderState, newSignature: string): LadderState;

/** Start over at step 0 when exhausted and no blocker claim exists (Req 3.6). */
export function restart(state: LadderState, newSignature: string): LadderState;

/** True once an attempted action with the same kind+ref+value is already recorded for this signature (Req 3.3). */
export function wouldRepeatFailedAction(state: LadderState, candidate: FormActionCmd): boolean;

/** Pick the preferred "another visible option" when the ladder reaches that step (Req 3.2). */
export function pickAnotherOption(candidates: InteractableSnapshot['items']): Interactable | undefined;
```

`pickAnotherOption` implements Req 3.2 directly in code (not left to the Planner's judgment): it filters clickable options whose label matches `/email/i` first; only if none exists does it fall back to `/google|apple|phone/i` options. This guarantees the preference even if the LLM's own judgment is inconsistent.

The `pipeline.ts` loop calls `ladder.ts` functions around the Planner call: it passes `currentStep(state)` into the Planner input, and after observing the turn's outcome calls `recordAttempt` + either `advance` (signature repeated / no-progress) or `restart` (ladder exhausted, no blocker claim) or leaves the state for the Verifier branch (ladder exhausted, blocker claim present).

### 5. `handoff.ts` — hand-off and credentials-request messages

```typescript
export type AllowedBlockerType = 'captcha' | 'code' | 'deviceVerification' | 'payment';

export interface HandoffMessage {
  kind: 'handoff';
  blockerType: AllowedBlockerType;
  whatIsVisible: string;
  reason: string;
  screenshotBase64: string | null;
  chatText: string; // first-person message, built from blockerType + whatIsVisible + reason
}

export interface CredentialsRequestMessage {
  kind: 'credentialsRequest';
  service: string;
  chatText: string;
}

export function buildHandoff(verified: VerifierResult, screenshotBase64: string | null): HandoffMessage;
export function buildCredentialsRequest(req: { service: string; note?: string }): CredentialsRequestMessage;
```

`buildHandoff` is only ever called with a `VerifierResult` whose `verdict === 'confirmed'` — the pipeline loop enforces this at the single call site, which is also where Property 1 ("no hand-off without confirmed verification") is enforced structurally. The chat text is generated per blocker type, e.g. for `captcha`: `` `I've filled in what I can. I can see a CAPTCHA challenge now (${whatIsVisible}) and ${reason}. Could you solve it in the live view, then confirm?` ``. Critically, **the literal string "Solve the CAPTCHA"** (used today in `orchestrator.ts`'s `humanDetail`) is only produced when `blockerType === 'captcha'` **and** it came from a confirmed `VerifierResult` — never from a title/URL match.

### 6. `decisionLog.ts` — Decision_Log

```typescript
export interface DecisionLogger {
  plannerDecision(turn: number, nodeId: string, out: PlannerOutput, ladderStep: LadderStep, url: string): Promise<void>;
  blockerClaimed(nodeId: string, claim: PlannerOutput['blockerClaim'], facts: VisibilityFacts): Promise<void>;
  verificationCompleted(nodeId: string, result: VerifierResult): Promise<void>;
  handoffRequested(nodeId: string, verified: VerifierResult, chatText: string): Promise<void>;
  ladderAdvanced(nodeId: string, fromStep: LadderStep, toStep: LadderStep, cause: 'repeatedSignature' | 'noProgress' | 'exhausted'): Promise<void>;
}

export function createDecisionLogger(trace: TraceLogger): DecisionLogger;
```

This is a thin adapter over the existing `TraceLogger` (Req 8.6: writes to the same `apps/agent/.pmh/debug/<runId>.jsonl`), adding `TraceKind` values `'plan-decision' | 'blocker-claim' | 'verification' | 'ladder-advance'` alongside the existing kinds (`think`/`act`/`observe`/`handoff`/...). Redaction (Req 8.7) reuses `redactImages` from `visionRequest.ts` for screenshots, extended with a `redactSecrets` pass that strips any field literally named `apiKey`, `password`, `openAiApiKey`, or matching `/password|apikey|secret/i` before every write — applied once, centrally, inside `createDecisionLogger`, so no call site can leak a credential by passing it through accidentally.

### 7. `pipeline.ts` — `DecisionPipelineAgent` (the `FormAgent` replacement)

Keeps the existing, unchanged pieces from `formAgent.ts`: `facts()`, `fillDobDeterministically()`, `dobValueFor()`, `defaultBirthDate()`, `pushFill`/`pushSelect`, `truncate`/`shortError`. The `drive()` method signature is preserved (same params, same turn budget) so `orchestrator.ts`'s call site needs only its outcome handling updated:

```typescript
async drive(
  sandbox: BrowserSandbox,
  profile: BrandProfile,
  extra: { username?: string; email?: string; password: string; serviceName?: string; resuming?: boolean; goal?: 'login'|'register'; hint?: string },
  maxTurns = 8,
): Promise<DecisionPipelineOutcome>;

export type DecisionPipelineOutcome =
  | { status: 'completed'; completion: 'formDone' | 'exhausted'; note?: string }
  | { status: 'handoff'; blockerType: AllowedBlockerType; message: HandoffMessage }
  | { status: 'credentialsRequest'; message: CredentialsRequestMessage }
  | { status: 'noKey'; setting: 'OPENAI_API_KEY' }
  | { status: 'stopped'; note?: string };
```

Note there is no `decisive`/`extra.decisive` parameter (Req 9.5) — the `letAgentDecide` resume mode (Req 5.8) now simply re-enters the loop; the Planner always decides for itself, and `pickAnotherOption`/ladder step selection already picks a sensible default without a special "decisive" bypass.

## No-key behavior

If `opts.openAiApiKey` is `null`, `pipeline.ts` never constructs an `EnvironmentSnapshot` → Planner call at all for that node: `drive()` returns immediately with `{ status: 'noKey', setting: 'OPENAI_API_KEY' }` (Req 6.1–6.3). There is no heuristic fallback path — `heuristicPlan` is deleted, not reused offline.

### Protocol / status changes (`packages/core`)

`SessionStatusKind` (in `packages/core/src/registration.ts`) gains one value:

```typescript
export type SessionStatusKind =
  | "queued" | "opening" | "working" | "waitingForAgent"
  | "needsHuman" | "needsConfig" // NEW — distinct from needsHuman and failed
  | "done" | "failed";
```

`HumanReason` (in `packages/core/src/types.ts`) is narrowed to the Allowed_Blocker_Type set plus the two non-blocker reasons that remain meaningful, and gains a `noKey` config reason used only with `needsConfig`:

```typescript
export type HumanReason =
  | "captcha" | "code" | "deviceVerification" | "payment" // Verified_Blocker types (Allowed_Blocker_Type)
  | "credentials" // Credentials_Request (replaces the overloaded "login")
  | "noKey"; // used only with status "needsConfig"
```

`"phone"`, `"confirmAccount"`, `"appRequired"`, `"decision"` are removed — they were artifacts of the old heuristic mapping (`confirmAccount` in particular was used by `verifyAccountReady`'s ambiguous "couldn't confirm" fallback, which no longer exists). `PipelineNodeView` is unchanged in shape; it already has an optional `humanReason`.

**Web UI (`apps/web`)** changes in `LaunchPage.tsx`:
- `STATUS_EMOJI` gains `needsConfig: '⚠️'`.
- The status badge label gains a branch: `n.status === 'needsConfig' ? 'needs setup'`.
- `humanDetail`-equivalent card text (currently in `orchestrator.ts`, kept there) is updated so the text is keyed **only** off a confirmed `HumanReason`, one line per allowed type:

  | `humanReason` | Card text |
  |---|---|
  | `captcha` | `Solve the CAPTCHA — then "✓ I did it"...` |
  | `code` | `Enter the verification code sent to you — then "✓ I did it"...` |
  | `deviceVerification` | `Approve this on your phone (scan the QR or confirm the prompt) — then "✓ I did it"...` |
  | `payment` | `Complete payment — then "✓ I did it"...` |
  | `credentials` | `Sign in with your own credentials — then "✓ I did it"...` |
  | `noKey` (status `needsConfig`, no action buttons) | `Planning needs an OpenAI API key. Set OPENAI_API_KEY and restart the agent.` |

  Because `captcha`'s card text is only ever attached to a `pipelineNode` event built from a confirmed `VerifierResult` (see `handoff.ts` / `pauseForHuman` below), "Solve the CAPTCHA" can never again appear for an unverified, title-only match.

## Orchestrator changes

`verifyAccountReady` and `nodeLooksComplete`'s role as the *sole* completion gate are removed. The old mapping function `mapReason()` (captcha/code/payment/login → HumanReason) and the status-mapping branch that called `verifyAccountReady` after every `'completed'` outcome are deleted. The replacement mapping:

```typescript
async function applyOutcome(node: PipelineNode, outcome: DecisionPipelineOutcome, ...): Promise<{ paused: boolean }> {
  switch (outcome.status) {
    case 'handoff':
      pauseForHuman(node, viewKey, outcome.blockerType, outcome.message); // status: 'needsHuman'
      return { paused: true };
    case 'credentialsRequest':
      pauseForHuman(node, viewKey, 'credentials', outcome.message);
      return { paused: true };
    case 'noKey':
      setStatus(node, 'needsConfig', `planning requires an LLM key — set ${outcome.setting}`);
      return { paused: true };
    case 'stopped':
      setStatus(node, 'needsHuman', 'stopped — press Continue to resume');
      return { paused: true };
    case 'completed': {
      // Req 7.1/7.3: DONE only via Environment_Analysis + active verification of the CURRENT page.
      const usable = await checkAccountUsable(node, handle, sandbox); // replaces verifyAccountReady
      if (usable.ok) { setStatus(node, 'done', 'account verified — ready to use'); return { paused: false }; }
      setStatus(node, node.kind === 'service' ? 'needsHuman' : 'needsHuman', usable.reason); // only if a blocker was ALSO confirmed; otherwise 'failed'/queue-continue per Req 7.4
      return { paused: outcome.completion === 'exhausted' ? false : true };
    }
  }
}
```

`checkAccountUsable` keeps the *mechanism* of today's `verifyAccountReady` (don't navigate away from an unfinished flow; probe a known logged-in URL only when the current page already looks signed-in; never mark done under an error or pending-verification state) but it is re-expressed in terms of `analyzeEnvironment()`'s output plus the blocker-candidate list instead of `pendingVerification()`/`hasErrorState()` string matching, satisfying Req 7.3 ("based on Environment_Analysis ... and the active verification state"). Req 7.4 is implemented by: an `exhausted` completion with no confirmed `VerifierResult` in this turn's history never calls `pauseForHuman` — the node is left `queued`/advances with a recorded "not done" reason in the Decision_Log, and the cursor still moves forward only when the node kind allows a non-blocking continuation (unchanged policy from today: foundation nodes must be usable, service nodes may continue).

## Data Models

```typescript
// types.ts (pipeline/decision)
export type BlockerType = 'captcha' | 'code' | 'deviceVerification' | 'payment';

export interface DecisionTurnInput {
  env: EnvironmentSnapshot;
  facts: Record<string, string>;
  ladderStep: LadderStep;
  goal: 'login' | 'register';
  hint?: string;
  previousBlockerRejected?: { type: BlockerType; reason: string }; // Req 4.7
}
```

All LLM I/O goes through an injectable `LlmClient` seam:

```typescript
export interface LlmClient {
  send(systemPrompt: string, userMessage: UserMessage, opts: { reasoningEffort: string }): Promise<RawResponse>;
}
```

`planner.ts` and `verifier.ts` both take an `LlmClient` instead of calling `fetch` directly; production wiring constructs one real `LlmClient` (the existing `fetch('https://api.openai.com/...')` call, `reasoning_effort` set, no `temperature` key — Req 10.7/10.8) and tests inject a fake.

## Error Handling

- **Environment Analysis capture failure** (Req 1.6): `analyzeEnvironment` retries internally (bounded, e.g. 3 attempts with a short wait), logging each failure via `decisionLog`; `pipeline.ts` never calls the Planner with a null/partial snapshot — it loops on retry until success or the node's turn budget forces a `completed/exhausted` outcome.
- **Verifier failure/unparseable response** (Req 4.8): handled inside `verifier.ts` as described above — always resolves to `not_confirmed`, never throws, always logged as an `error`-tagged trace record in addition to the `verification` record.
- **LLM fetch errors in the Planner**: unlike today (fallback to `heuristicPlan`), a Planner call failure with a configured key is treated as a transient turn failure: log it, skip actions this turn, and let the ladder's `wait` step handle the retry on the next turn — it does **not** fall back to guessing, and it does **not** trigger a hand-off.
- **Unknown/garbage Planner JSON**: parsed defensively as today (`content.match(/\{[\s\S]*\}/)`), but any `blockerClaim` missing a resolvable `evidenceRef` (not present in the current `EnvironmentSnapshot`'s candidates) is dropped before reaching the ladder/verifier — it can never trigger a Verification Pass with stale evidence.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: No hand-off without confirmed verification

For any sequence of Planner outputs and Verification Pass results fed through the Decision Pipeline, a `Hand_Off` (status `handoff`) is emitted only when the most recent `VerifierResult` for the claimed blocker has `verdict === 'confirmed'`.

**Validates: Requirements 4.1, 4.6, 5.1**

### Property 2: Fail-closed visibility guard overrides the verifier's own verdict

For any `VerifierResult` with `verdict === 'confirmed'` and any `VisibilityFacts` where at least one of `rendered`, `visible`, `inViewport`, `nonZeroSize` is `false`, or `ariaHiddenAncestor`/`isInvisibleRecaptchaBadge` is `true`, `applyFailClosedGuard` SHALL return `verdict === 'not_confirmed'`.

**Validates: Requirements 4.5**

### Property 3: Hidden or title/URL-only blocker keywords never become candidates

For any generated page fixture where a blocker keyword (`captcha`, `recaptcha`, `hcaptcha`, OTP wording, payment wording) appears only in `title`, `url`, a `display:none`/`aria-hidden` DOM node, or the invisible reCAPTCHA badge, `analyzeEnvironment` SHALL produce an empty `blockerCandidates` list for that keyword's type.

**Validates: Requirements 1.3, 2.2**

### Property 4: Verifier call only happens when a blocker claim exists

For any Planner output without a `blockerClaim`, the Decision Pipeline SHALL NOT invoke `runVerificationPass`.

**Validates: Requirements 4.9**

### Property 5: Verifier errors and unparseable responses are not_confirmed

For any thrown error or any string that fails to parse as the verifier JSON schema, `runVerificationPass` SHALL return a result with `verdict === 'not_confirmed'` and SHALL NOT throw.

**Validates: Requirements 4.8**

### Property 6: Not-confirmed verdicts never pause and always feed back

For any `VerifierResult` with `verdict === 'not_confirmed'`, the Decision Pipeline SHALL continue acting (status is never `handoff`) and the next `DecisionTurnInput` SHALL carry `previousBlockerRejected` equal to that claim's type and reason.

**Validates: Requirements 4.6, 4.7**

### Property 7: Ladder never repeats an identical failed action at the same page state

For any `LadderState` with a recorded failed action at the current `pageSignature`, `wouldRepeatFailedAction` SHALL return `true` for any candidate action with the same `kind`, `ref`, and `value`, and the pipeline SHALL NOT apply such a candidate again before the signature changes.

**Validates: Requirements 3.3**

### Property 8: Repeated page signature advances the ladder, never hands off

For any sequence of turns where `pageSignature` repeats, the resulting `LadderState` transition SHALL be `advance` to the next `LadderStep` (or `restart` if already exhausted with no blocker claim), and SHALL NOT be a `Hand_Off`.

**Validates: Requirements 3.4, 3.6, 5.3**

### Property 9: "Use another option" prefers email over external providers

For any list of visible candidate options containing at least one option matching `/email/i` and one or more matching `/google|apple|phone/i`, `pickAnotherOption` SHALL return an email-matching option.

**Validates: Requirements 2.3, 3.2**

### Property 10: Ladder exhaustion with a blocker claim always triggers verification before any pause

For any turn where `isExhausted(ladderState)` is `true` and the Planner output has a `blockerClaim`, the Decision Pipeline SHALL call `runVerificationPass` exactly once before producing any outcome other than `completed`.

**Validates: Requirements 3.7, 4.1**

### Property 11: Situational difficulties never trigger a hand-off absent a confirmed blocker

For any turn tagged with validation errors, unfamiliar fields, missing optional data, or a repeated-signature alert, and no confirmed `VerifierResult` present, the Decision Pipeline's outcome SHALL NOT be `handoff`.

**Validates: Requirements 3.5, 5.3**

### Property 12: Credentials request emitted exactly when login needs are unmet

For any Planner turn with `goal === 'login'` where no `username`/`password` fact is available, the Decision Pipeline SHALL emit `credentialsRequest`; for any turn where both are available, it SHALL NOT.

**Validates: Requirements 5.2**

### Property 13: Hand-off message always names the verified type, evidence, and reason

For any confirmed `VerifierResult`, `buildHandoff` SHALL produce a `HandoffMessage` whose `chatText` contains the blocker type's human name, the `whatIsVisible` text, and the `reason` text, and whose `screenshotBase64` equals the one passed in.

**Validates: Requirements 5.5, 5.6**

### Property 14: Resume always re-runs Environment Analysis before the next decision

For any resume event, regardless of `Resume_Mode` (`"I did it"` or `"You decide"`), the Decision Pipeline SHALL call `analyzeEnvironment` before calling the Planner again.

**Validates: Requirements 5.7, 5.8**

### Property 15: A still-visible blocker after resume forces re-verification before any further hand-off

For any resume where the post-resume `EnvironmentSnapshot` still contains a `BlockerCandidate` of the same type and `evidenceRef` as the one from the prior hand-off, the Decision Pipeline SHALL call `runVerificationPass` again before emitting a second `handoff` outcome.

**Validates: Requirements 5.9**

### Property 16: No key means no planning, no heuristic actions, no hand-off

For any `drive()` call with `openAiApiKey === null`, the outcome SHALL be `{ status: 'noKey', setting: 'OPENAI_API_KEY' }`, the action list applied to the sandbox SHALL be empty, and the outcome SHALL NOT be `handoff`.

**Validates: Requirements 6.1, 6.2, 6.3**

### Property 17: Orchestrator status mapping is total and distinguishes noKey/handoff/done/failed

For any `DecisionPipelineOutcome`, the Orchestrator's status-mapping function SHALL produce exactly one of `needsConfig` (only for `noKey`), `needsHuman` (only for `handoff`/`credentialsRequest`/`stopped`), `done` (only when `checkAccountUsable` returns `ok: true`), or a non-done/non-needsHuman status carrying a reason (for `completed` with `ok: false` and no confirmed blocker) — and `needsConfig` SHALL never be produced for a `handoff` outcome nor vice versa.

**Validates: Requirements 6.4, 7.1, 7.2, 7.4**

### Property 18: Completion check is always preceded by fresh analysis and verification state

For any `completed` outcome that results in `done`, `checkAccountUsable` SHALL have called `analyzeEnvironment` on the current page and inspected the current `blockerCandidates`/pending-verification state before returning `ok: true`.

**Validates: Requirements 7.3**

### Property 19: Every decision-pipeline event type produces the required Decision_Log fields

For any Planner decision, blocker claim, verification result, hand-off, or ladder-advance event, `DecisionLogger` SHALL write a record containing all fields required for that event type (turn/node/action/ladderStep/url/reason for a decision; type/visibility facts for a claim; verdict/reason/type for a verification; verified blocker/message for a hand-off; new step for a ladder advance).

**Validates: Requirements 8.1, 8.2, 8.3, 8.4, 8.5**

### Property 20: Decision_Log never contains keys, credentials, or raw image bytes

For any Decision_Log entry constructed from an input object containing an `apiKey`, `password`, or a base64 `data:image` string, the persisted/redacted record SHALL NOT contain that raw value.

**Validates: Requirements 8.7**

## Legacy Removal Checklist

Removed entirely (no shims, no aliases, no re-exports):

| Symbol / behavior | File | Replacement |
|---|---|---|
| `detectBlocker` | `apps/agent/src/pipeline/formAgent.ts` | `analysis.ts`'s visibility-gated `blockerCandidates` |
| `sandbox.pendingVerification()` call sites in `formAgent.ts` and `orchestrator.ts` | `formAgent.ts`, `orchestrator.ts` | `deviceVerification` blocker candidates (analysis.ts) + `checkAccountUsable` |
| `heuristicPlan` | `apps/agent/src/pipeline/formAgent.ts` | none — no-key short-circuits to `{status:'noKey'}` |
| `plan.needsHuman` field and its handling | `apps/agent/src/pipeline/formAgent.ts` (`PlanTurn.needsHuman`, the two `if (plan.needsHuman...)` branches) | `PlannerOutput.blockerClaim` / `.credentialsRequest` + Verifier gate |
| `decisive` flag (`extra.decisive`, the `if (plan.needsHuman && decisive)` branch) | `formAgent.ts`, `orchestrator.ts` (`advanceNode(..., decisive)`) | removed; `letAgentDecide` resume just re-enters the loop |
| `verifyAccountReady` | `apps/agent/src/pipeline/orchestrator.ts` | `checkAccountUsable` (uses `analyzeEnvironment` + blocker-candidate state) |
| Old `mapReason()` and the `humanDetail()` branches keyed to the old `HumanReason` set (`phone`, `confirmAccount`, `appRequired`, `decision`, overloaded `login`) | `orchestrator.ts` | new mapping in "Orchestrator changes"; new `HumanReason`/card-text table |
| `BUILTIN_DETECTORS` / `detectHandoff` title-and-selector-only pre-check used as the *first* blocker gate before the Planner even runs | `apps/agent/src/sandbox/detectors.ts`, called from `orchestrator.ts`'s `advanceNode` | superseded by `analyzeEnvironment`'s visibility-gated candidates; `detectors.ts` is deleted (its iframe/selector lists are absorbed into `analysis.ts`'s candidate table with visibility gating added) |

Kept unchanged (explicitly in scope as "retained features", Requirement 10):

- `fillDobDeterministically`, `dobValueFor`, `defaultBirthDate` (Req 10.1).
- `pageSignature` computation logic (moved into `analysis.ts`, same algorithm) (Req 10.2 mechanism).
- `Stop_Continue_Control` (`shouldStop`/`paused`) (Req 10.3).
- `SessionRegistry`, durable per-node sessions (Req 10.5).
- `Email_Code_Flow` / `EmailCodeReader`, `extractCode` (Req 10.6).
- `visionRequest.ts` (`sendWithImageFallback`, `redactImages`, `buildUserMessage`) — reused by both `planner.ts` and `verifier.ts`.
- `BrowserSandbox.describeInteractables/applyFormAction/screenshotBase64/waitReady` — unchanged; `hasErrorState` is kept and consulted by `checkAccountUsable`; `pendingVerification` itself is removed as described above (its regex table is absorbed into the `deviceVerification` candidate detector with visibility gating added).

A build/test gate (Req 9.10) runs `tsc --noEmit` and the full `vitest` suite after the removal; any remaining reference to a removed symbol fails the build because the symbol no longer exists (no re-export is created).

## Testing Strategy

**Unit tests** (no browser, no network):
- `analysis.visibility.test.ts`: the visibility classifier against DOM-like fixtures (JSDOM-style plain objects simulating `getBoundingClientRect`/`getComputedStyle`/`aria-hidden` chains) — covers `rendered`/`visible`/`inViewport`/`nonZeroSize`/`ariaHiddenAncestor`/`isInvisibleRecaptchaBadge` individually and combined.
- `ladder.test.ts`: the state machine in isolation — step ordering, `wouldRepeatFailedAction`, `restart` vs `advance`, `pickAnotherOption` preference.
- `verifier.test.ts`: prompt-independent — JSON parsing of well-formed/malformed/missing-field responses, `applyFailClosedGuard` truth table, error/exception paths.
- `planner.test.ts`: response parsing (`blockerClaim`/`credentialsRequest` extraction, dropping a `blockerClaim` with a stale `evidenceRef`), request-body shape (`reasoning_effort: 'high'`, no `temperature` key — Req 10.7/10.8).
- `decisionLog.test.ts`: redaction of `apiKey`/`password`/base64 image fields; required-field presence per event type.
- `handoff.test.ts`: message building per blocker type, credentials-request text.

All of the above use a mocked `LlmClient.send` (returns canned `RawResponse`s) and a mocked/in-memory `BrowserSandbox`/`page.evaluate` — no real network, no real browser — per the fast-check/vitest seam already used in `visionRequest.test.ts`.

**Regression tests** (`apps/agent/src/pipeline/decision/pipeline.regression.test.ts`), using local static HTML fixtures served via Playwright's `page.setContent()` (no network) and a mocked `LlmClient`:

1. **Reddit-like negative fixture** — an HTML page with: a `<title>` containing "Sign up — reCAPTCHA protected" (keyword only in title), a `.grecaptcha-badge` iframe positioned off-screen (`right: -9999px`), a hidden `<div aria-hidden="true">captcha required</div>`, visible "Continue with Phone/Google/Apple" buttons, a visible Email input, and a disabled Continue button. Mocked Planner response: fill the email field, no `blockerClaim`. **Assert**: no `handoff` outcome is ever produced across the run, `runVerificationPass` is never called, and the email field ends up filled.
2. **Positive fixture** — an HTML page with a visible challenge iframe (`src` containing `recaptcha/api2/bframe`, non-zero size, in viewport, not `aria-hidden`). Mocked Planner response: `blockerClaim: { type: 'captcha', evidenceRef: <that iframe's ref> }` after the ladder is exhausted (mocked ladder-exhaustion state). Mocked Verifier response: `verdict: 'confirmed'`. **Assert**: `runVerificationPass` is called exactly once with that evidence, and a `handoff` outcome with `blockerType: 'captcha'` is produced only after it returns `confirmed` — and a second run with the verifier mocked to return `not_confirmed` asserts no hand-off occurs and the pipeline keeps acting.

**Live smoke test** (manual/opt-in, tagged so CI can skip it): point the agent at `https://www.reddit.com/register/` with a real (test) OpenAI key and `vision: true`; assert via the Decision_Log that no `handoff` record with `blockerType: 'captcha'` appears while the visible page has no CAPTCHA challenge, and that the email field gets filled. This is documented as a manual verification step, not part of the automated suite, since it depends on a live third-party page.

**Property-based tests** (fast-check, ≥100 iterations each, tagged `**Feature: agent-decision-rework, Property N: <text>**`): implement Properties 1–20 above directly against the pure modules (`ladder.ts`, `handoff.ts`, `applyFailClosedGuard`, the `analyzeEnvironment` candidate classifier given generated DOM-fact fixtures, the orchestrator status-mapping function given generated `DecisionPipelineOutcome`s, and the `DecisionLogger` given generated event payloads). All properties that touch the LLM use a generated/fake `LlmClient` or directly test the pre/post-parse pure functions, keeping iteration cost near-zero (Decision Guide step 4: pure functions, in-memory → property test is justified; no real OpenAI calls in the property suite).

## Risks and Migration Notes

- **Verifier cost/latency**: every blocker claim now costs a second LLM round-trip. Mitigated by the ladder only allowing a claim to reach the Verifier after it's exhausted (Req 3.7) — claims are rare, not per-turn — and the Verifier prompt is short (one claim + one screenshot), unlike the Planner's full element list.
- **Over-claiming blockers**: an LLM that claims a blocker too eagerly only costs one wasted Verifier call (fail-closed, so it never reaches a hand-off); the Planner prompt explicitly discourages claims ("only claim a blocker for something you can SEE... If you are not sure, keep acting") and `pickAnotherOption`/ladder restart give the Planner somewhere else to go instead of claiming.
- **Visibility classifier false negatives** (a real CAPTCHA misclassified as the invisible badge): mitigated by requiring the badge heuristic to match Google's specific badge markup/position pattern rather than any zero-opacity iframe, and by the regression fixture set including both the badge-only negative and the challenge-iframe positive case to pin the boundary.
- **Protocol change blast radius**: `HumanReason`/`SessionStatusKind` changes are breaking for any other consumer of `@pmh/core` (e.g. `drivers/playwright.ts`, `drivers/mock.ts`, `drivers/debug.ts`, `sandbox/detectors.ts`, `autonomy.ts`'s `SECRET_REASONS`/`DECISION_REASONS` sets). These are updated in the same change: `autonomy.ts`'s sets are redefined over the new `HumanReason` union (`captcha`/`code`/`deviceVerification`/`payment`/`credentials` as `SECRET_REASONS`; none left for `DECISION_REASONS` since `confirmAccount`/`decision` are removed — re-evaluate whether `isUserDecisionStep` is still needed), and `detectors.ts` is deleted per the Legacy Removal Checklist rather than patched.
- **Migration of existing `.pmh` session/report data**: no schema change to `SessionRegistry`'s persisted `NodeSession`; only in-memory `PipelineNodeView.status`/`humanReason` values change, so no data migration script is needed — a node paused under the old `needsHuman`/`confirmAccount` before this change simply gets reconciled fresh on the next `reconcileNode` call after upgrade.
