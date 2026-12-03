# Implementation Plan: Agent Decision Rework

## Overview

The plan replaces `formAgent.ts` with the Decision Pipeline in `apps/agent/src/pipeline/decision/`. The implementation language is TypeScript (pnpm monorepo, vitest, fast-check). The order is: shared types and the core protocol change, then the pure modules (analysis, ladder, verifier, planner, handoff, decisionLog), then the pipeline loop and regression tests, then orchestrator integration, then legacy removal, then full verification.

All property-based tests are required (not optional), because the design does not mark them optional and the goal is strong verification. Each property test lives in its own file so tasks can run in parallel. Property tests use fast-check with at least 100 runs and are tagged `**Feature: agent-decision-rework, Property N: <text>**`.

## Tasks

- [x] 1. Shared types, LlmClient seam, core protocol and consumers
  - [x] 1.1 Create `apps/agent/src/pipeline/decision/types.ts` and the LLM client seam
    - Define `BlockerType`, `AllowedBlockerType`, `VisibilityFacts`, `BlockerCandidate`, `EnvironmentSnapshot`, `PlannerOutput`, `VerifierRequest`, `VerifierResult`, `LadderStep`, `DecisionTurnInput` and `DecisionPipelineOutcome` (with `completed`, `handoff`, `credentialsRequest`, `noKey`, `stopped`)
    - Define `LlmClient { send(systemPrompt, userMessage, opts: { reasoningEffort }) }` and `RawResponse`
    - Add `llmClient.ts` with `createOpenAiLlmClient(apiKey)`: reuses `sendWithImageFallback`, sets `reasoning_effort: "high"`, and omits `temperature`
    - _Requirements: 10.7, 10.8, 4.4, 6.1_

  - [x] 1.2 Change the core protocol in `packages/core` and rebuild
    - `registration.ts`: add `needsConfig` to `SessionStatusKind`
    - `types.ts`: narrow `HumanReason` to `captcha | code | deviceVerification | payment | credentials | noKey` (remove `phone`, `confirmAccount`, `appRequired`, `decision`, `login`)
    - Rebuild core (`pnpm --filter @pmh/core build`) so dependents see the new types
    - _Requirements: 6.4, 5.1, 9.7_

  - [x] 1.3 Update the `autonomy.ts` and web UI consumers of the new protocol types
    - `apps/agent/src/pipeline/autonomy.ts`: redefine `SECRET_REASONS` over the new `HumanReason` union, and remove or re-evaluate `DECISION_REASONS` and `isUserDecisionStep`
    - Fix other core-type consumers that fail to compile (`drivers/playwright.ts`, `drivers/mock.ts`, `drivers/debug.ts`)
    - `apps/web/src/.../LaunchPage.tsx`: add `needsConfig: '⚠️'` to `STATUS_EMOJI` and the badge label "needs setup", with no action buttons for `needsConfig`
    - _Requirements: 6.4, 5.1_

- [x] 2. Environment analysis (`analysis.ts`)
  - [x] 2.1 Implement `analysis.ts`
    - `analyzeEnvironment(sandbox, { vision })` returns an `EnvironmentSnapshot` with screenshot, interactables, `visibility` map and `blockerCandidates`
    - Compute `VisibilityFacts` inside `page.evaluate` (inlined, no nested named functions): ancestor-walking `rendered`, `visible`, `inViewport`, `nonZeroSize`, `ariaHiddenAncestor`, `isInvisibleRecaptchaBadge`
    - Visibility-gated candidates for `captcha`, `code`, `deviceVerification` (visible text nodes only) and `payment`, per the design table. Title and URL are never used.
    - Absorb the iframe and selector lists from `sandbox/detectors.ts` and the regex table from `pendingVerification` into this module
    - Move `pageSignature` here unchanged in algorithm
    - Bounded internal retry (about 3 attempts, short wait) when screenshot or DOM capture fails, logging each failure
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 2.2, 10.2_

  - [x] 2.2 Write unit tests in `analysis.visibility.test.ts`
    - Cover each visibility fact alone and combined, using DOM-like fixtures with an ancestor `display:none`, `aria-hidden` chain, zero size, off-viewport and the `.grecaptcha-badge` at `right:-9999px`
    - Cover vision on and off (screenshot sent or `null`) and the capture-retry path
    - _Requirements: 1.2, 1.4, 1.5, 1.6, 2.2_

  - [x] 2.3 Write property test for hidden or title/URL-only keywords in `analysis.prop.candidates.test.ts`
    - **Property 3: Hidden or title/URL-only blocker keywords never become candidates**
    - **Validates: Requirements 1.3, 2.2**

- [ ] 3. Strategy ladder (`ladder.ts`)
  - [x] 3.1 Implement `ladder.ts`
    - `LADDER_ORDER`, `initLadder`, `currentStep`, `isExhausted`, `recordAttempt`, `advance`, `restart`, `wouldRepeatFailedAction` (same kind, ref and value at the same signature), `pickAnotherOption` (email first, then google/apple/phone)
    - All functions are pure
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.6_

  - [x] 3.2 Write unit tests in `ladder.test.ts`
    - Step ordering, advance vs restart, repeat-detection reset when the signature changes, `pickAnotherOption` fallbacks
    - _Requirements: 3.1, 3.2, 3.3, 3.6_

  - [x] 3.3 Write property test in `ladder.prop.repeat.test.ts`
    - **Property 7: Ladder never repeats an identical failed action at the same page state**
    - **Validates: Requirements 3.3**

  - [x] 3.4 Write property test in `ladder.prop.signature.test.ts`
    - **Property 8: Repeated page signature advances the ladder, never hands off**
    - **Validates: Requirements 3.4, 3.6, 5.3**

  - [x] 3.5 Write property test in `ladder.prop.option.test.ts`
    - **Property 9: "Use another option" prefers email over external providers**
    - **Validates: Requirements 2.3, 3.2**

- [ ] 4. Verification pass (`verifier.ts`)
  - [x] 4.1 Implement `verifier.ts`
    - Separate strict system prompt, JSON parsing into `VerifierResult`, and `applyFailClosedGuard(parsed, facts)`
    - `runVerificationPass(req, llm)` takes a fresh screenshot and the suspect's facts, never throws, and returns `not_confirmed` on any error, non-2xx or unparseable response, with an error trace record
    - Uses `reasoning_effort: "high"` and no `temperature` through `LlmClient`
    - _Requirements: 4.2, 4.3, 4.4, 4.5, 4.8, 10.7, 10.8_

  - [x] 4.2 Write unit tests in `verifier.test.ts`
    - Well-formed, malformed and missing-field JSON, the guard truth table, the thrown-error path, and the request shape (fresh screenshot, facts, claim)
    - _Requirements: 4.3, 4.4, 4.5, 4.8, 10.7, 10.8_

  - [x] 4.3 Write property test in `verifier.prop.guard.test.ts`
    - **Property 2: Fail-closed visibility guard overrides the verifier's own verdict**
    - **Validates: Requirements 4.5**

  - [-] 4.4 Write property test in `verifier.prop.errors.test.ts`
    - **Property 5: Verifier errors and unparseable responses are not_confirmed**
    - **Validates: Requirements 4.8**

- [x] 5. Planner (`planner.ts`)
  - [x] 5.1 Implement `planner.ts`
    - New `PlannerOutput` contract (`actions`, `blockerClaim { type, evidenceRef }`, `credentialsRequest`, `done`, `note`, `say`) and no `needsHuman`
    - New system prompt (blocker-claim rules, credentials-request rule, ladder-step input with the email-preference instruction, `previousBlockerRejected` feedback)
    - Defensive JSON parsing. Drop any `blockerClaim` whose `evidenceRef` is not in the current snapshot's candidates.
    - Vision on sends the screenshot, vision off sends DOM and facts only. Uses `LlmClient` with `reasoning_effort: "high"` and no `temperature`.
    - _Requirements: 1.4, 1.5, 4.7, 5.4, 10.7, 10.8_

  - [x] 5.2 Write unit tests in `planner.test.ts`
    - Parsing of `blockerClaim` and `credentialsRequest`, stale `evidenceRef` dropped, no `needsHuman` field, request body shape (`reasoning_effort: 'high'`, no `temperature`), screenshot present or absent by vision flag
    - _Requirements: 1.4, 1.5, 5.4, 10.7, 10.8_

- [x] 6. Hand-off messages and Decision_Log (`handoff.ts`, `decisionLog.ts`)
  - [x] 6.1 Implement `handoff.ts`
    - `buildHandoff(verified, screenshotBase64)` (chat text per blocker type, includes type, whatIsVisible, reason, and the screenshot) and `buildCredentialsRequest`
    - "Solve the CAPTCHA" text is produced only for `captcha` from a confirmed result
    - _Requirements: 5.1, 5.2, 5.5, 5.6_

  - [x] 6.2 Implement `decisionLog.ts`
    - `createDecisionLogger(trace)` with `plannerDecision`, `blockerClaimed`, `verificationCompleted`, `handoffRequested`, `ladderAdvanced`, writing to the existing debug JSONL via `TraceLogger`
    - Add `TraceKind` values `plan-decision | blocker-claim | verification | ladder-advance`
    - Central `redactSecrets` pass (`apiKey`, `password`, `openAiApiKey`, `/password|apikey|secret/i`) plus `redactImages` for screenshots, applied before every write
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7_

  - [x] 6.3 Write unit tests in `handoff.test.ts` and `decisionLog.test.ts`
    - Message text per blocker type and for the credentials request. Required fields per event type. Redaction of keys, passwords and base64 images. Writes land in the JSONL run file.
    - _Requirements: 5.5, 5.6, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7_

  - [x] 6.4 Write property test in `handoff.prop.message.test.ts`
    - **Property 13: Hand-off message always names the verified type, evidence, and reason**
    - **Validates: Requirements 5.5, 5.6**

  - [x] 6.5 Write property test in `decisionLog.prop.fields.test.ts`
    - **Property 19: Every decision-pipeline event type produces the required Decision_Log fields**
    - **Validates: Requirements 8.1, 8.2, 8.3, 8.4, 8.5**

  - [x] 6.6 Write property test in `decisionLog.prop.redaction.test.ts`
    - **Property 20: Decision_Log never contains keys, credentials, or raw image bytes**
    - **Validates: Requirements 8.7**

- [x] 7. Decision pipeline loop (`pipeline.ts`) and regression tests
  - [x] 7.1 Implement `DecisionPipelineAgent` in `apps/agent/src/pipeline/decision/pipeline.ts`
    - Keep `drive()`'s signature and turn budget (no `decisive` parameter). Move over `facts()`, `fillDobDeterministically`, `dobValueFor`, `defaultBirthDate`, `pushFill`, `pushSelect`, `truncate` and `shortError` from `formAgent.ts` unchanged.
    - Per-turn loop: analyze, `currentStep`, plan, apply actions, re-analyze, `recordAttempt` and `advance` or `restart`. The ladder switches strategy on a repeated `pageSignature` and never hands off.
    - Run the verifier only when a `blockerClaim` exists and the ladder is exhausted. `confirmed` leads to `buildHandoff` (the single call site). `not_confirmed` feeds `previousBlockerRejected` into the next turn.
    - Emit `credentialsRequest` when `goal === 'login'` and no username or password is available
    - If the key is `null`, return `{ status: 'noKey', setting: 'OPENAI_API_KEY' }` immediately, with no actions applied and no hand-off
    - A Planner call failure skips the turn's actions and is logged, with no hand-off and no heuristic fallback
    - Keep the DOB filler (it does not call the Planner), the Stop/Continue control, the "I did it" and "You decide" resume modes (re-run analysis first, and re-verify if the same blocker is still visible), the Email_Code_Flow and session registry integration
    - Record every step through `DecisionLogger`
    - _Requirements: 1.1, 1.7, 2.1, 2.3, 3.1, 3.3, 3.4, 3.5, 3.6, 3.7, 4.1, 4.6, 4.7, 4.9, 5.1, 5.2, 5.3, 5.4, 5.7, 5.8, 5.9, 6.1, 6.2, 6.3, 6.5, 8.1, 8.2, 8.3, 8.4, 8.5, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6_

  - [x] 7.2 Write regression tests in `pipeline.regression.test.ts` (mocked `LlmClient`, `page.setContent()` fixtures)
    - Reddit-like negative fixture: title contains "reCAPTCHA", off-screen `.grecaptcha-badge`, hidden `aria-hidden` "captcha required" div, visible Phone/Google/Apple buttons, visible Email input, disabled Continue. The mocked Planner fills the email with no claim. Assert no `handoff` outcome, `runVerificationPass` never called, and the email field filled.
    - Visible-captcha positive fixture: visible `recaptcha/api2/bframe` iframe with non-zero size in the viewport. Mocked Planner claims `captcha` once the ladder is exhausted. With the verifier mocked `confirmed`, assert exactly one verification call and a `handoff` of `blockerType: 'captcha'` that includes the screenshot. With the verifier mocked `not_confirmed`, assert no hand-off and that the next planner input carries `previousBlockerRejected`.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 4.1, 4.6, 4.7, 5.5, 5.6_

  - [x] 7.3 Write property test in `pipeline.prop.noHandoffWithoutConfirm.test.ts`
    - **Property 1: No hand-off without confirmed verification**
    - **Validates: Requirements 4.1, 4.6, 5.1**

  - [x] 7.4 Write property test in `pipeline.prop.noClaimNoVerify.test.ts`
    - **Property 4: Verifier call only happens when a blocker claim exists**
    - **Validates: Requirements 4.9**

  - [x] 7.5 Write property test in `pipeline.prop.notConfirmed.test.ts`
    - **Property 6: Not-confirmed verdicts never pause and always feed back**
    - **Validates: Requirements 4.6, 4.7**

  - [x] 7.6 Write property test in `pipeline.prop.exhaustionVerifies.test.ts`
    - **Property 10: Ladder exhaustion with a blocker claim always triggers verification before any pause**
    - **Validates: Requirements 3.7, 4.1**

  - [x] 7.7 Write property test in `pipeline.prop.situational.test.ts`
    - **Property 11: Situational difficulties never trigger a hand-off absent a confirmed blocker**
    - **Validates: Requirements 3.5, 5.3**

  - [x] 7.8 Write property test in `pipeline.prop.credentials.test.ts`
    - **Property 12: Credentials request emitted exactly when login needs are unmet**
    - **Validates: Requirements 5.2**

  - [x] 7.9 Write property test in `pipeline.prop.resumeAnalysis.test.ts`
    - **Property 14: Resume always re-runs Environment Analysis before the next decision**
    - **Validates: Requirements 5.7, 5.8**

  - [x] 7.10 Write property test in `pipeline.prop.reverify.test.ts`
    - **Property 15: A still-visible blocker after resume forces re-verification before any further hand-off**
    - **Validates: Requirements 5.9**

  - [x] 7.11 Write property test in `pipeline.prop.noKey.test.ts`
    - **Property 16: No key means no planning, no heuristic actions, no hand-off**
    - **Validates: Requirements 6.1, 6.2, 6.3**

- [x] 8. Orchestrator integration and web card texts
  - [x] 8.1 Add `applyOutcome` to `orchestrator.ts` and switch it to `DecisionPipelineAgent`
    - Export a pure status-mapping function used by `applyOutcome`: `handoff` and `credentialsRequest` give `needsHuman` via `pauseForHuman`. `noKey` gives `needsConfig` with the reason "planning requires an LLM key — set OPENAI_API_KEY". `stopped` gives `needsHuman`. `completed` goes through `checkAccountUsable`.
    - Remove the `decisive` flag (`advanceNode(..., decisive)`), `mapReason()`, the old `humanDetail` mapping, and the `detectHandoff` / `BUILTIN_DETECTORS` pre-check in `advanceNode`
    - An `exhausted` completion with no confirmed blocker records "not done" with a reason and never calls `pauseForHuman`
    - _Requirements: 6.4, 7.1, 7.2, 7.4, 9.5, 9.7, 9.8_

  - [x] 8.2 Replace `verifyAccountReady` with `checkAccountUsable` in `orchestrator.ts`
    - Based on a fresh `analyzeEnvironment` and the current `blockerCandidates`. Keep `hasErrorState`. Do not navigate away from an unfinished flow. Never return `ok: true` under an error state or a visible verification blocker. Remove all `pendingVerification()` usage.
    - _Requirements: 7.1, 7.2, 7.3, 9.2, 9.6_

  - [x] 8.3 Update the card texts in `orchestrator.ts` for the new `HumanReason` set
    - Texts keyed only off a confirmed reason: `captcha`, `code`, `deviceVerification`, `payment`, `credentials`, and `noKey` ("Planning needs an OpenAI API key. Set OPENAI_API_KEY and restart the agent.", no action buttons)
    - _Requirements: 5.5, 6.2, 6.4_

  - [x] 8.4 Write property test in `orchestrator.prop.statusMapping.test.ts`
    - **Property 17: Orchestrator status mapping is total and distinguishes noKey/handoff/done/failed**
    - **Validates: Requirements 6.4, 7.1, 7.2, 7.4**

  - [x] 8.5 Write property test in `orchestrator.prop.usable.test.ts`
    - **Property 18: Completion check is always preceded by fresh analysis and verification state**
    - **Validates: Requirements 7.3**

- [x] 9. Legacy removal (no shims)
  - [x] 9.1 Delete `apps/agent/src/pipeline/formAgent.ts`
    - This removes `detectBlocker`, `heuristicPlan`, `plan.needsHuman` handling, the `decisive` flag, and the `sandbox.pendingVerification()` calls in it. Move any remaining consumer (imports, tests such as `formAgent.test.ts`) to the new modules or delete it. Add no re-exports.
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.9_

  - [x] 9.2 Delete `apps/agent/src/sandbox/detectors.ts` and `pendingVerification` from `browserSandbox.ts`
    - Remove dead references and tests for them. Keep `hasErrorState`, `describeInteractables`, `applyFormAction`, `screenshotBase64` and `waitReady`.
    - _Requirements: 9.2, 9.7, 9.9, 9.10_

  - [x] 9.3 Verify removal with a repo-wide grep
    - Grep `apps` and `packages` (excluding `node_modules`, `dist` and `.kiro`) for `detectBlocker`, `heuristicPlan`, `pendingVerification`, `verifyAccountReady`, `needsHuman` (as a plan field), `decisive`, `mapReason`, `BUILTIN_DETECTORS`, `detectHandoff`, `formAgent`, `confirmAccount` and `appRequired`. Expect no matches. Fix any that remain, with no shims or aliases.
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.9, 9.10_

- [x] 10. Full verification, commit and agent restart
  - [x] 10.1 Run the full typecheck and test suites
    - Run `pnpm -r typecheck`, then the agent and core tests (`pnpm --filter @pmh/core test --run`, `pnpm --filter agent test --run`). Fix any failures. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 9.10, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6_

  - [x] 10.2 Live smoke on a local Reddit-like page with the real model
    - Only if an OpenAI key is present in `.env`. Serve the Reddit-like fixture locally, run the agent with the real model, and check the Decision_Log JSONL in `apps/agent/.pmh/debug`: no `handoff` of type `captcha`, and the email field is filled. If no key is present, record that the smoke test was skipped.
    - _Requirements: 2.1, 2.3, 8.6_

  - [x] 10.3 Commit and restart the agent
    - Commit the changes. Kill any orphan on port 6767 first: `pid=$(ss -ltnp | grep 6767 | grep -o 'pid=[0-9]*' | cut -d= -f2); kill -9 $pid`. Then start the agent again.
    - _Requirements: 9.10_

## Notes

- All tests, including property tests, are required. No sub-task is marked optional.
- Each property test is in its own file so tasks in the same wave never write to the same file.
- Each task references granular requirement clauses for traceability.
- `orchestrator.ts` is edited by 8.1, 8.2 and 8.3, which are placed in separate waves to avoid conflicts.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["1.3", "2.1", "3.1", "4.1", "5.1", "6.1", "6.2"] },
    { "id": 3, "tasks": ["2.2", "2.3", "3.2", "3.3", "3.4", "3.5", "4.2", "4.3", "4.4", "5.2", "6.3", "6.4", "6.5", "6.6", "7.1"] },
    { "id": 4, "tasks": ["7.2", "7.3", "7.4", "7.5", "7.6", "7.7", "7.8", "7.9", "7.10", "7.11", "8.1"] },
    { "id": 5, "tasks": ["8.2", "8.4", "9.1"] },
    { "id": 6, "tasks": ["8.3", "8.5", "9.2"] },
    { "id": 7, "tasks": ["9.3"] },
    { "id": 8, "tasks": ["10.1"] },
    { "id": 9, "tasks": ["10.2"] },
    { "id": 10, "tasks": ["10.3"] }
  ]
}
```
