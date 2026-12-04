/**
 * Authenticated-state check after a Reconnect or Restore (Req 3.7-3.10).
 *
 * Runs `probeAuthenticated` within AUTH_PROBE_TIMEOUT_MS and writes the
 * outcome to the Diagnostic_Record log. Read-only: it only calls
 * `hasSelector` on the sandbox and never touches the Workspace_Profile or the
 * stored `storageState` snapshot (Req 3.9). Safe to call fire-and-forget: the
 * returned promise always resolves and never rejects.
 */
import {
  AUTH_PROBE_TIMEOUT_MS,
  probeAuthenticated,
  type AuthProbeOutcome,
  type SelectorSource,
} from './authProbe.js';
import { diagField, diagLog, type DiagValue } from './diagLog.js';
import { redactLaunchArgs } from './redactor.js';

export type AuthCheckKind = 'reconnect' | 'restore';

/** A value, or a getter read only when the result is logged. */
type Lazy<T> = T | (() => T);

export interface AuthCheckInfo {
  workspaceId: string;
  /** Step name for the log; defaults to the check kind. */
  step?: string;
  /** Actual Chrome Launch_Args, logged (redacted) when the state is lost. */
  launchArgs?: Lazy<string[] | null | undefined>;
  /** Egress_IP, logged when the state is lost. */
  egressIp?: Lazy<string | null | undefined>;
  /** Override for tests; defaults to AUTH_PROBE_TIMEOUT_MS (10 s). */
  timeoutMs?: number;
}

function read<T>(v: Lazy<T> | undefined): T | undefined {
  try {
    return typeof v === 'function' ? (v as () => T)() : v;
  } catch {
    return undefined;
  }
}

function launchArgsField(args: string[] | null | undefined): DiagValue {
  if (!Array.isArray(args)) return 'unavailable';
  const r = redactLaunchArgs(args);
  // Never log unredacted args.
  return r.ok ? r.value : 'unavailable';
}

/**
 * Verify the authenticated state and log `auth-preserved`, `auth-lost`
 * (with step, Launch_Args, Egress_IP) or `auth-check-timeout`. A timeout is
 * never reported as preserved. Resolves with the outcome, or null if the
 * check itself could not run.
 */
export async function verifyAuthAfter(
  kind: AuthCheckKind,
  sandbox: SelectorSource,
  info: AuthCheckInfo,
): Promise<AuthProbeOutcome | null> {
  try {
    const step = info.step ?? kind;
    const timeoutMs = info.timeoutMs ?? AUTH_PROBE_TIMEOUT_MS;
    const { outcome, checkedAt } = await probeAuthenticated(sandbox, { timeoutMs });
    const base = {
      sessionId: info.workspaceId,
      workspaceId: info.workspaceId,
      kind,
      step,
      checkedAt,
    };
    if (outcome === 'preserved') {
      diagLog({ event: 'auth-preserved', ...base });
    } else if (outcome === 'lost') {
      diagLog({
        event: 'auth-lost',
        level: 'warn',
        ...base,
        launchArgs: launchArgsField(read(info.launchArgs)),
        egressIp: diagField(read(info.egressIp)),
      });
    } else {
      diagLog({ event: 'auth-check-timeout', level: 'warn', ...base, timeoutMs });
    }
    return outcome;
  } catch {
    return null;
  }
}
