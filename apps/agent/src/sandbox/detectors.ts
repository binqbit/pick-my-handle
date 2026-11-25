import type { HumanReason } from '@pmh/core';
import type { BrowserSandbox } from './browserSandbox.js';

/**
 * Reactive handoff detector: recognizes at runtime that a human is needed
 * even when the step wasn't pre-declared (design §3). First match wins.
 */
export interface HandoffDetector {
  id: string;
  reason: HumanReason;
  highlightSelector?: string;
  matches(sandbox: BrowserSandbox): Promise<boolean>;
}

const CAPTCHA_FRAME = /recaptcha|hcaptcha|turnstile|captcha/i;

/** Ordered built-in detectors; the first that matches raises NEEDS_HUMAN. */
export const BUILTIN_DETECTORS: HandoffDetector[] = [
  {
    id: 'captcha-iframe',
    reason: 'captcha',
    async matches(sb) {
      const frames = await sb.frameUrls();
      return frames.some((u) => CAPTCHA_FRAME.test(u));
    },
  },
  {
    id: 'captcha-widget',
    reason: 'captcha',
    highlightSelector: '.g-recaptcha, .h-captcha, [data-sitekey]',
    async matches(sb) {
      return (
        (await sb.hasSelector('.g-recaptcha')) ||
        (await sb.hasSelector('.h-captcha')) ||
        (await sb.hasSelector('[data-sitekey]'))
      );
    },
  },
  {
    id: 'otp-field',
    reason: 'code',
    highlightSelector: "input[autocomplete='one-time-code'], input[name*='otp' i], input[name*='verif' i]",
    async matches(sb) {
      return (
        (await sb.hasSelector("input[autocomplete='one-time-code']")) ||
        (await sb.hasSelector("input[name*='otp' i]")) ||
        (await sb.hasSelector("input[name*='verif' i]"))
      );
    },
  },
  // NOTE: a phone FIELD is not a handoff on its own — the agent auto-fills it
  // from the profile when available. Only a phone *verification code* (OTP),
  // password, CAPTCHA, or payment requires the human (handled above/below).
  {
    id: 'password-field',
    reason: 'login',
    highlightSelector: "input[type='password']",
    async matches(sb) {
      return sb.hasSelector("input[type='password']");
    },
  },
];

/** Run detectors in order; return the first match (reason + highlight), if any. */
export async function detectHandoff(
  sandbox: BrowserSandbox,
  detectors: HandoffDetector[] = BUILTIN_DETECTORS,
): Promise<{ reason: HumanReason; highlightSelector?: string } | null> {
  for (const d of detectors) {
    if (await d.matches(sandbox)) {
      return d.highlightSelector
        ? { reason: d.reason, highlightSelector: d.highlightSelector }
        : { reason: d.reason };
    }
  }
  return null;
}
