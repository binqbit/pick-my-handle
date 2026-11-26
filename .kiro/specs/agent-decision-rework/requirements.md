# Requirements Document

## Introduction

The form agent in `apps/agent` registers accounts on external services. Today it decides whether to hand control to the user with `detectBlocker` in `apps/agent/src/pipeline/formAgent.ts`. That function matches CAPTCHA, OTP and payment words in the page title and URL instead of on the visible screen. On Reddit, the agent asked the user to "Solve the CAPTCHA" on a plain Sign Up page that had no visible CAPTCHA. The page showed Continue with Phone/Google/Apple, an Email field and a disabled Continue button. More broadly, the agent hands control to the user when it could act itself.

This feature replaces the agent's decision logic with one pipeline: analyze the environment (screenshot, DOM and visibility facts), decide, act, observe, and verify before any hand-off. The agent works autonomously through a ladder of strategies. It hands off only when a second, independent verification pass confirms a real, visible blocker that the agent cannot access. All legacy decision logic is removed without shims.

## Glossary

- **Form_Agent**: The agent in `apps/agent/src/pipeline/formAgent.ts` that drives a browser page to complete a registration flow.
- **Orchestrator**: The module in `apps/agent/src/pipeline/orchestrator.ts` that runs nodes and maps their outcomes to node statuses.
- **Node**: One unit of pipeline work, such as a service registration or the foundation email account.
- **Decision_Pipeline**: The loop of Environment_Analysis, Decide, Act, Observe and Verification_Pass that replaces the legacy decision logic.
- **Environment_Analysis**: A step that collects a current screenshot, a DOM snapshot and Visibility_Facts for the page.
- **Visibility_Facts**: Per-element data from the DOM: whether the element is rendered, visible, inside the viewport, has non-zero size, has no `display:none`, has no `aria-hidden="true"`, and is not an invisible reCAPTCHA badge.
- **Planner**: The LLM call that chooses the next action from the Environment_Analysis result and the feedback from earlier turns.
- **Strategy_Ladder**: The ordered set of independent attempts the Form_Agent makes before a hand-off: click, scroll, wait, try another path, and use another visible option.
- **Blocker_Claim**: A statement by the Planner that a specific visible blocker prevents progress.
- **Verification_Pass**: A separate second LLM pass that checks a Blocker_Claim just before a hand-off.
- **Verified_Blocker**: A Blocker_Claim that the Verification_Pass confirmed as real and visible.
- **Allowed_Blocker_Type**: One of CAPTCHA, SMS/phone code, device verification (QR or phone approval), or payment.
- **Hand_Off**: The Form_Agent stops acting and asks the user to act on the page or to supply credentials.
- **Credentials_Request**: A request for the user's own login credentials when a login is needed and none are available.
- **Page_Signature_Detector**: The existing anti-loop `pageSignature` detector.
- **Stop_Continue_Control**: The existing user control to stop and continue a run.
- **Resume_Mode**: One of the two ways the user resumes after a Hand_Off: "I did it" or "You decide".
- **Session_Registry**: The `SessionRegistry` that keeps durable per-node sessions.
- **Email_Code_Flow**: The existing inter-agent flow that passes email verification codes between agents.
- **DOB_Filler**: The existing deterministic date-of-birth filler.
- **LLM_Key**: The API key that the Planner and the Verification_Pass need to call the LLM.
- **Decision_Log**: The structured log that records each decision of the Decision_Pipeline.
- **Legacy_Logic**: `detectBlocker`, `sandbox.pendingVerification()` usage, `heuristicPlan`, the old `plan.needsHuman` handling and the `decisive` flag in `formAgent.ts`. In `orchestrator.ts`, it also includes `verifyAccountReady` and the old node status and reason mapping.
- **Account_Usable**: The state in which the account is active and no mandatory verification remains.

## Requirements

### Requirement 1: Environment analysis

**User Story:** As a user, I want the agent to look at the real visible page before it decides anything, so that its decisions rest on what is on screen.

#### Acceptance Criteria

1. WHEN the Decision_Pipeline starts a turn, THE Form_Agent SHALL run Environment_Analysis and produce a screenshot, a DOM snapshot and Visibility_Facts before calling the Planner.
2. THE Environment_Analysis SHALL compute Visibility_Facts for every interactive element and for every element suspected of being a blocker.
3. THE Environment_Analysis SHALL base blocker detection on visible page content and Visibility_Facts, and SHALL NOT base blocker detection on the page title or URL alone.
4. WHILE AGENT_VISION is enabled, THE Form_Agent SHALL send the screenshot to the Planner.
5. WHILE AGENT_VISION is disabled, THE Form_Agent SHALL send the DOM snapshot and Visibility_Facts to the Planner without the screenshot.
6. IF Environment_Analysis fails to capture a screenshot or a DOM snapshot, THEN THE Form_Agent SHALL log the failure, wait, and retry Environment_Analysis before taking any other action.
7. WHEN an act step changes the page, THE Form_Agent SHALL run Environment_Analysis again before the next decision.

### Requirement 2: Reddit-like regression (no visible blocker means no hand-off)

**User Story:** As a user, I want the agent to keep working on a plain sign-up page, so that it does not ask me to solve a CAPTCHA that does not exist.

#### Acceptance Criteria

1. WHEN the page shows a sign-up form with Continue with Phone, Continue with Google, Continue with Apple, an Email field and a disabled Continue button, and no visible CAPTCHA, THE Form_Agent SHALL continue acting without a Hand_Off.
2. WHEN the words "captcha", "recaptcha" or "hcaptcha" appear only in the page title, the URL, hidden DOM nodes or an invisible reCAPTCHA badge, THE Form_Agent SHALL treat the page as having no CAPTCHA blocker.
3. WHEN the Reddit-like page is shown, THE Form_Agent SHALL fill the Email field and use the email path in preference to the Phone, Google and Apple options.
4. THE Form_Agent SHALL include an automated regression test for the Reddit-like page that asserts no Hand_Off is requested.

### Requirement 3: Strategy ladder before a hand-off

**User Story:** As a user, I want the agent to try several independent approaches before it asks me for help, so that I am involved as little as possible.

#### Acceptance Criteria

1. WHEN progress stalls, THE Form_Agent SHALL work through the Strategy_Ladder in this order: click the intended control, scroll to reveal more of the page, wait for the page to settle, try another path to the goal, and use another visible option.
2. WHEN the Form_Agent uses another visible option, THE Form_Agent SHALL prefer a path that needs no unavailable external resource, such as the email field instead of Google, Apple or phone sign-in.
3. THE Form_Agent SHALL make each Strategy_Ladder attempt independent of earlier failed attempts, so that the same failed action is not repeated unchanged.
4. WHEN the Page_Signature_Detector reports a repeated page state, THE Form_Agent SHALL change strategy to the next Strategy_Ladder step instead of requesting a Hand_Off.
5. WHEN a form shows validation errors, unfamiliar fields, unclear structure or missing optional data, THE Form_Agent SHALL resolve the issue itself by correcting inputs, choosing sensible values or skipping optional fields.
6. WHEN the Strategy_Ladder is exhausted and no Blocker_Claim exists, THE Form_Agent SHALL restart the ladder with a new approach and SHALL NOT request a Hand_Off.
7. WHEN the Strategy_Ladder is exhausted and the Planner makes a Blocker_Claim of an Allowed_Blocker_Type, THE Form_Agent SHALL start the Verification_Pass.

### Requirement 4: Verification pass

**User Story:** As a user, I want a second check to confirm a blocker is real before the agent interrupts me, so that I am never asked to solve something that is not there.

#### Acceptance Criteria

1. WHEN the Planner makes a Blocker_Claim and the Strategy_Ladder is exhausted, THE Form_Agent SHALL run the Verification_Pass before any Hand_Off.
2. THE Verification_Pass SHALL run as a separate LLM call from the Planner call.
3. THE Verification_Pass SHALL receive a fresh screenshot taken at verification time, the Visibility_Facts of the suspected element, and the Blocker_Claim.
4. THE Verification_Pass SHALL return a result with a verdict (confirmed or not confirmed), the Allowed_Blocker_Type, a description of what is visible, and the reason for the verdict.
5. THE Verification_Pass SHALL return "confirmed" only if the suspected element is rendered, visible, inside the viewport, of non-zero size, without `display:none`, without `aria-hidden="true"`, and is not an invisible reCAPTCHA badge.
6. WHEN the Verification_Pass returns "not confirmed", THE Form_Agent SHALL continue acting on its own and SHALL NOT request a Hand_Off.
7. WHEN the Verification_Pass returns "not confirmed", THE Form_Agent SHALL add the failed Blocker_Claim and the verdict reason to the input of the next Planner turn.
8. IF the Verification_Pass call fails or returns an unparseable result, THEN THE Form_Agent SHALL treat the result as "not confirmed", log the error, and continue acting on its own.
9. THE Form_Agent SHALL NOT run the Verification_Pass when no Blocker_Claim exists.

### Requirement 5: Allowed hand-off reasons

**User Story:** As a user, I want the agent to ask for my help only when the task truly needs something only I can provide, so that I am not interrupted by problems the agent can solve.

#### Acceptance Criteria

1. THE Form_Agent SHALL request a Hand_Off only for a Verified_Blocker of an Allowed_Blocker_Type, or for a Credentials_Request.
2. WHEN a login is required and no credentials are available, THE Form_Agent SHALL issue a Credentials_Request.
3. IF the Form_Agent meets unclear forms, validation errors, unfamiliar fields, missing optional data, a Page_Signature_Detector alert or exhausted retries, THEN THE Form_Agent SHALL handle the situation itself and SHALL NOT request a Hand_Off.
4. THE Form_Agent SHALL NOT use the legacy `plan.needsHuman` field as a trigger for a Hand_Off.
5. WHEN a Hand_Off is requested, THE Form_Agent SHALL tell the user which Allowed_Blocker_Type was verified, what the Verification_Pass saw on the screen, and why the agent cannot continue without the user.
6. THE Form_Agent SHALL include the verified screenshot with the Hand_Off message.
7. WHEN the user resumes with "I did it", THE Form_Agent SHALL run Environment_Analysis and continue from the resulting page state.
8. WHEN the user resumes with "You decide", THE Form_Agent SHALL run Environment_Analysis and continue autonomously.
9. WHEN the user resumes and the same blocker is still visible, THE Form_Agent SHALL re-run the Verification_Pass before a further Hand_Off.

### Requirement 6: Offline and no-key behavior

**User Story:** As a user, I want a clear message when the agent cannot plan because no LLM key is configured, so that I know what to fix instead of watching the agent guess.

#### Acceptance Criteria

1. IF no LLM_Key is configured when a Node needs the Planner, THEN THE Form_Agent SHALL stop planning for that Node and report that planning requires an LLM key.
2. THE Form_Agent SHALL name the missing configuration setting in the no-key message.
3. IF no LLM_Key is configured, THEN THE Form_Agent SHALL NOT perform any heuristic or guessed form actions and SHALL NOT request a Hand_Off.
4. THE Orchestrator SHALL mark a Node that stopped for a missing LLM_Key with a status that is distinct from Hand_Off and from failure on the page, together with the no-key reason.
5. THE Form_Agent SHALL NOT include the offline planner `heuristicPlan` in any code path.

### Requirement 7: Completion criteria

**User Story:** As a user, I want a node marked done only when the account really works, so that I can trust the results.

#### Acceptance Criteria

1. THE Orchestrator SHALL mark a Node as DONE only when the Account_Usable state is reached.
2. IF a mandatory verification remains, THEN THE Orchestrator SHALL NOT mark the Node as DONE.
3. WHEN the Decision_Pipeline concludes that the account is usable, THE Form_Agent SHALL base that conclusion on Environment_Analysis of the current page and on the active verification state.
4. WHEN the Form_Agent cannot reach Account_Usable within its run limits and no Verified_Blocker exists, THE Orchestrator SHALL record the Node as not done with a reason and SHALL NOT convert the outcome into a Hand_Off.

### Requirement 8: Decision logging and observability

**User Story:** As a developer, I want every decision recorded with its inputs and outcome, so that I can diagnose wrong decisions such as the Reddit CAPTCHA case.

#### Acceptance Criteria

1. WHEN the Planner returns a decision, THE Form_Agent SHALL write a Decision_Log entry with the turn number, the Node, the chosen action, the Strategy_Ladder step, the page URL and the Planner's stated reason.
2. WHEN a Blocker_Claim is made, THE Form_Agent SHALL write a Decision_Log entry with the claimed Allowed_Blocker_Type and the Visibility_Facts of the suspected element.
3. WHEN the Verification_Pass completes, THE Form_Agent SHALL write a Decision_Log entry with the verdict, the reason and the Allowed_Blocker_Type.
4. WHEN a Hand_Off is requested, THE Form_Agent SHALL write a Decision_Log entry with the Verified_Blocker and the message sent to the user.
5. WHEN the Page_Signature_Detector triggers a strategy change, THE Form_Agent SHALL write a Decision_Log entry with the new Strategy_Ladder step.
6. THE Decision_Log SHALL write to the existing debug JSONL run files under `apps/agent/.pmh/debug`.
7. THE Decision_Log SHALL NOT contain LLM keys or user credentials.

### Requirement 9: Legacy removal

**User Story:** As a maintainer, I want the old decision logic gone, so that the codebase has one clear pipeline.

#### Acceptance Criteria

1. THE Form_Agent SHALL NOT contain the function `detectBlocker`.
2. THE Form_Agent SHALL NOT contain any call to `sandbox.pendingVerification()`.
3. THE Form_Agent SHALL NOT contain `heuristicPlan`.
4. THE Form_Agent SHALL NOT contain the old `plan.needsHuman` handling.
5. THE Form_Agent SHALL NOT contain the `decisive` flag.
6. THE Orchestrator SHALL NOT contain `verifyAccountReady`.
7. THE Orchestrator SHALL NOT contain the old node status and reason mapping that depended on Legacy_Logic.
8. THE Orchestrator SHALL map Decision_Pipeline outcomes to node statuses and reasons through the new pipeline interface.
9. THE codebase SHALL NOT contain compatibility shims, wrappers or aliases for any Legacy_Logic item.
10. WHEN the repository is built and its tests run, THE codebase SHALL compile without references to any Legacy_Logic item.

### Requirement 10: Preservation of retained features

**User Story:** As a user, I want existing capabilities to keep working after the rework, so that the rework causes no regressions.

#### Acceptance Criteria

1. THE Form_Agent SHALL fill date-of-birth fields with the DOB_Filler without calling the Planner for that action.
2. THE Page_Signature_Detector SHALL continue to detect repeated page states and SHALL trigger a strategy change only.
3. WHEN the user activates the Stop_Continue_Control, THE Form_Agent SHALL stop at the next safe point, and SHALL continue from the same state when the user continues.
4. THE Form_Agent SHALL support the "I did it" and "You decide" Resume_Modes.
5. THE Session_Registry SHALL keep a durable session for each Node across Hand_Offs and restarts.
6. THE Form_Agent SHALL continue to use the Email_Code_Flow to obtain email verification codes from the other agent.
7. THE Planner and the Verification_Pass SHALL set `reasoning_effort` to "high".
8. THE Planner and the Verification_Pass SHALL omit the `temperature` parameter from requests to OpenAI.
