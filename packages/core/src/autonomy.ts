import type { AutomationStep, AutonomyLevel, HumanReason } from './types.js';

/**
 * Secret-bearing human reasons. A step tied to any of these is NEVER automated:
 * the human performs it in the visible browser. (Properties 9 & 10)
 */
const SECRET_REASONS: ReadonlySet<HumanReason> = new Set<HumanReason>([
  'credentials', // username / password entry
  'code', // OTP / 2FA / verification code
  'payment', // card details
  'captcha', // bot-check solving
]);

/**
 * Is this a secret-bearing step the agent must never perform?
 *
 * @postcondition true iff kind === "humanHandoff" with a secret reason
 *   (credentials/code/payment/captcha).
 */
export function isSecretStep(step: AutomationStep): boolean {
  return (
    step.kind === 'humanHandoff' &&
    step.humanReason !== undefined &&
    SECRET_REASONS.has(step.humanReason)
  );
}

/**
 * Classify a step's autonomy level before execution.
 *
 * @postcondition
 *   - secret reasons (credentials/code/payment/captcha) => "USER_REQUIRED"
 *   - any other humanHandoff (e.g. deviceVerification)  => "USER_DECISION"
 *   - everything else (navigate/fillNonSecret/submit)   => "AUTO"
 */
export function classifyAutonomy(step: AutomationStep): AutonomyLevel {
  if (step.kind === 'humanHandoff') {
    if (isSecretStep(step)) return 'USER_REQUIRED';
    // Any non-secret handoff (e.g. deviceVerification, noKey) still needs the human.
    return 'USER_DECISION';
  }
  return 'AUTO';
}

/**
 * Hard guard: may the agent auto-execute this step on its own?
 *
 * @postcondition true iff classifyAutonomy(step) === "AUTO". (Property 10)
 */
export function mayAutoExecute(step: AutomationStep): boolean {
  return classifyAutonomy(step) === 'AUTO';
}
