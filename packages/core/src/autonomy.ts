import type { AutomationStep, AutonomyLevel, HumanReason } from "./types.js";

/**
 * Secret-bearing human reasons. A step tied to any of these is NEVER automated:
 * the human performs it in the visible browser. (Properties 9 & 10)
 */
const SECRET_REASONS: ReadonlySet<HumanReason> = new Set<HumanReason>([
  "login", // password / passphrase entry
  "code", // OTP / 2FA / verification code
  "payment", // card details
  "phone", // phone number + SMS
  "captcha", // bot-check solving
]);

/** Reasons requiring an explicit user decision (not a secret, but user-owned). */
const DECISION_REASONS: ReadonlySet<HumanReason> = new Set<HumanReason>([
  "decision",
  "confirmAccount",
]);

/**
 * Is this a secret-bearing step the agent must never perform?
 *
 * @postcondition true iff kind === "humanHandoff" with a secret reason
 *   (login/code/payment/phone/captcha).
 */
export function isSecretStep(step: AutomationStep): boolean {
  return (
    step.kind === "humanHandoff" &&
    step.humanReason !== undefined &&
    SECRET_REASONS.has(step.humanReason)
  );
}

/**
 * Classify a step's autonomy level before execution.
 *
 * @postcondition
 *   - secret reasons (login/code/payment/phone/captcha) => "USER_REQUIRED"
 *   - decision reasons (decision/confirmAccount)        => "USER_DECISION"
 *   - any other humanHandoff (e.g. appRequired)         => "USER_DECISION"
 *   - everything else (navigate/fillNonSecret/submit)   => "AUTO"
 */
export function classifyAutonomy(step: AutomationStep): AutonomyLevel {
  if (step.kind === "humanHandoff") {
    if (isSecretStep(step)) return "USER_REQUIRED";
    if (step.humanReason !== undefined && DECISION_REASONS.has(step.humanReason)) {
      return "USER_DECISION";
    }
    // appRequired or any unclassified handoff still needs the human.
    return "USER_DECISION";
  }
  return "AUTO";
}

/**
 * Hard guard: may the agent auto-execute this step on its own?
 *
 * @postcondition true iff classifyAutonomy(step) === "AUTO". (Property 10)
 */
export function mayAutoExecute(step: AutomationStep): boolean {
  return classifyAutonomy(step) === "AUTO";
}
