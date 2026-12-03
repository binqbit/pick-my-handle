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
  /** UTC ISO 8601: when storageState was captured (Req 3.5). */
  capturedAt: string;
}

/** Identifier of one Workspace (one person = one persistent profile). */
export type WorkspaceId = string;

/** Persistent profile metadata, stored next to userDataDir. */
export interface ProfileMeta {
  workspaceId: WorkspaceId;
  /** UTC ISO 8601: last confirmed session update in the profile (Req 3.3). */
  lastSessionUpdateAt: string;
}

/** Shared shape for Diagnostic_Matrix (Req 11.8) and Browser_Session logging (Req 14.1). */
export interface DiagnosticRecord {
  workspaceId: WorkspaceId;
  browserVersion: string | 'unavailable';
  driverName: string;
  driverVersion: string | 'unknown';
  /** Redacted values, original argument names. */
  launchArgs: string[];
  profileId: string;
  pid: number | null;
  egressIp: string | null;
  step: string;
  errorText?: string;
  /** Redacted or omitted. */
  screenshot?: Buffer | null;
  createdAt: string;
}

export interface EgressCheck {
  ip: string | null;
  checkedAt: string;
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
