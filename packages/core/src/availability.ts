import type {
  AvailabilityResult,
  AvailabilityState,
  Handle,
  NamingRule,
  ResultSource,
  ServiceDescriptor,
} from "./types.js";

/** Default per-check timeout (ms). A slow provider must never stall the report. */
export const DEFAULT_TIMEOUT = 8000;

/**
 * Uniform provider abstraction over a single service. A provider reports a raw
 * outcome; `resolveAvailability` normalizes it into the four-state result and
 * guarantees errors/timeouts/ambiguity never become "available".
 */
export interface ServiceProvider {
  checkAvailability(name: Handle): Promise<{
    kind: "available" | "taken" | "invalid" | "unverified";
    reason?: string;
  }>;
}

/**
 * Reject with a timeout error if `promise` does not settle within `ms`.
 *
 * @precondition ms > 0
 * @postcondition resolves with the promise's value, or rejects (timeout/underlying error)
 */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`timed out after ${ms}ms`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function describe(e: unknown): string {
  if (e instanceof Error) return e.message;
  return typeof e === "string" ? e : "unknown error";
}

/** First naming rule the name violates, or undefined if all pass. */
function firstFailingRule(
  name: Handle,
  rules: NamingRule[],
): string | undefined {
  for (const rule of rules) {
    if (!rule.test(name)) return rule.description;
  }
  return undefined;
}

function sourceFor(svc: ServiceDescriptor): ResultSource {
  if (svc.mode === "test") return { kind: "test" };
  return { kind: "platform", via: svc.capability === "api" ? "api" : "browser" };
}

function mk(
  svc: ServiceDescriptor,
  name: Handle,
  state: AvailabilityState,
  reason: string | undefined,
  source: ResultSource,
): AvailabilityResult {
  const result: AvailabilityResult = {
    service: svc.id,
    name,
    state,
    source,
    checkedAt: Date.now(),
  };
  if (reason !== undefined) result.reason = reason;
  return result;
}

/**
 * Resolve a single service to a four-state availability result.
 *
 * @precondition `name` is non-empty; `provider` corresponds to `svc`.
 * @postcondition state ∈ {available, taken, invalid, unverified}; a thrown
 *   error, timeout, or ambiguous response ALWAYS yields "unverified" (never
 *   "available"); a naming-rule violation yields "invalid" with a reason;
 *   "invalid" and "unverified" always carry a reason. (Properties 1 & 7)
 */
export async function resolveAvailability(
  name: Handle,
  svc: ServiceDescriptor,
  provider: ServiceProvider,
  timeoutMs: number = DEFAULT_TIMEOUT,
): Promise<AvailabilityResult> {
  const source = sourceFor(svc);

  const ruleError = firstFailingRule(name, svc.namingRules ?? []);
  if (ruleError) {
    return mk(svc, name, "invalid", ruleError, source);
  }

  try {
    const raw = await withTimeout(provider.checkAvailability(name), timeoutMs);
    switch (raw.kind) {
      case "available":
        return mk(svc, name, "available", undefined, source);
      case "taken":
        return mk(svc, name, "taken", undefined, source);
      case "invalid":
        return mk(svc, name, "invalid", raw.reason ?? "invalid name", source);
      case "unverified":
        return mk(svc, name, "unverified", raw.reason ?? "unverified", source);
      default:
        // Defensive: any shape outside the contract is ambiguous, not available.
        return mk(svc, name, "unverified", "ambiguous response", source);
    }
  } catch (e) {
    // Timeout or thrown error => unverified, NEVER available.
    return mk(svc, name, "unverified", describe(e), source);
  }
}
