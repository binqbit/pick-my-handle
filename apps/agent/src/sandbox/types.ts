import type { HumanReason, ServiceId, SessionId } from '@pmh/core';

/**
 * A non-secret field the agent may fill on behalf of the user. Secrets
 * (passwords, codes, payment) are NEVER represented here — they are performed
 * by the human in the visible browser (design §4, Property 9).
 */
export interface NonSecretField {
  selector: string;
  value: string;
  /** Human-readable label for the Action Queue ("display name", "bio", …). */
  label: string;
}

/** A single automatable action the sandbox can perform. */
export type SandboxAction =
  | { kind: 'navigate'; url: string }
  | { kind: 'fillNonSecret'; field: NonSecretField }
  | { kind: 'click'; selector: string; label: string }
  | { kind: 'waitFor'; selector: string; timeoutMs?: number };

export interface SandboxActionResult {
  ok: boolean;
  /** Present when ok === false. */
  error?: string;
  /** Current page URL after the action. */
  url: string;
}

/** Snapshot of an isolated session, serializable for resume-after-pause. */
export interface SandboxSnapshot {
  sessionId: SessionId;
  service: ServiceId;
  /** Playwright storageState (cookies + origin localStorage). */
  storageState: unknown;
  /** Last known page URL, so resume can re-navigate. */
  lastUrl: string;
}

/** Last main-frame navigation response, recorded passively by the sandbox. */
export interface NavInfo {
  /** HTTP status of the main-frame document, or null before any navigation. */
  status: number | null;
  /** Raw Retry-After header value, when present. */
  retryAfter?: string;
}

/** A pending human handoff the sandbox is waiting on. */
export interface PendingHandoff {
  reason: HumanReason;
  instructions: string;
  /** Selector the UI/overlay should highlight, if any. */
  highlightSelector?: string;
}
