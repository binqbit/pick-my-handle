import {
  resolveAvailability,
  getService,
  type AvailabilityResult,
  type Handle,
  type ServiceId,
  type StatusKind,
} from '@pmh/core';
import { HttpCheckProvider } from '../checker/httpProvider.js';
import type { BrowserSandbox } from '../sandbox/browserSandbox.js';

/**
 * The ordered registration stages for an account. The agent advances through
 * them; reconciliation can jump the cursor forward when it detects work is
 * already done (e.g. the account exists even though a save was missed).
 */
export const STAGES: readonly StatusKind[] = ['registration', 'brandSetup', 'securitySetup'];

export interface ReconcileResult {
  /** True when a real account already exists for this (handle, service). */
  accountExists: boolean;
  /** The availability probe that informed the decision (if one was run). */
  probe?: AvailabilityResult;
  /** Logged-in signal observed in the live session (if a sandbox was given). */
  loggedInSignal?: boolean;
  /** First stage that still needs work, given what we found. */
  resumeStage: StatusKind;
  reason: string;
}

/**
 * Reconcile the TRUE state of an account before (re)doing work.
 *
 * Two independent signals:
 *  1) Public availability probe — if the handle now reads "taken", an account
 *     very likely already exists (so registration should NOT be re-attempted).
 *  2) Live session probe — if a logged-in / "account exists" marker is present
 *     on the current page, treat registration as done.
 *
 * This lets the agent recover when it created an account but missed saving the
 * checkpoint: on the next run it SEES the account exists and continues with
 * brand/security setup instead of trying to register again (no duplicates).
 */
export async function reconcileAccount(
  name: Handle,
  service: ServiceId,
  opts: { sandbox?: BrowserSandbox; knownStageDone?: Partial<Record<StatusKind, boolean>> } = {},
): Promise<ReconcileResult> {
  const descriptor = getService(service);
  let probe: AvailabilityResult | undefined;
  let accountExists = false;
  let reason = 'no definitive signal; assume fresh registration';

  // Signal 1: public availability probe (only when publicly checkable).
  if (
    descriptor?.checkProbe &&
    (descriptor.checkMethod === 'public-http' || descriptor.checkMethod === 'public-api')
  ) {
    const provider = new HttpCheckProvider(descriptor.checkProbe);
    probe = await resolveAvailability(name, descriptor, provider);
    if (probe.state === 'taken') {
      accountExists = true;
      reason = 'public probe says handle is taken -> account already exists';
    } else if (probe.state === 'available') {
      reason = 'public probe says handle is available -> no account yet';
    } else {
      reason = `public probe inconclusive (${probe.state}: ${probe.reason ?? ''})`;
    }
  }

  // Signal 2: live session logged-in marker (best effort).
  let loggedInSignal: boolean | undefined;
  if (opts.sandbox) {
    loggedInSignal =
      (await opts.sandbox.hasSelector("a[href*='logout' i]")) ||
      (await opts.sandbox.hasSelector("a[href*='signout' i]")) ||
      (await opts.sandbox.hasSelector("[data-testid*='profile' i]"));
    if (loggedInSignal) {
      accountExists = true;
      reason = 'live session shows a logged-in / profile marker -> account exists';
    }
  }

  // Decide where to resume. If the account exists, registration is done; resume
  // at the first non-done later stage. Otherwise start at registration.
  const done = { registration: accountExists, ...opts.knownStageDone };
  let resumeStage: StatusKind = 'registration';
  for (const stage of STAGES) {
    if (!done[stage]) {
      resumeStage = stage;
      break;
    }
    resumeStage = stage; // all done -> last stage
  }

  return {
    accountExists,
    ...(probe ? { probe } : {}),
    ...(loggedInSignal !== undefined ? { loggedInSignal } : {}),
    resumeStage,
    reason,
  };
}

/** Index of a stage in the ordered STAGES list. */
export function stageIndex(stage: StatusKind): number {
  return STAGES.indexOf(stage);
}
