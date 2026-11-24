import type {
  AccountStatus,
  ResultSource,
  StatusDetail,
  StatusKind,
  StatusValue,
} from "./types.js";

/** A fresh "notStarted" detail with the given source and timestamp. */
export function initialStatusDetail(
  source: ResultSource = { kind: "test" },
  at: number = Date.now(),
): StatusDetail {
  return { value: "notStarted", source, updatedAt: at };
}

/** A fresh AccountStatus with all three kinds "notStarted". */
export function initialAccountStatus(
  source: ResultSource = { kind: "test" },
  at: number = Date.now(),
): AccountStatus {
  return {
    registration: initialStatusDetail(source, at),
    brandSetup: initialStatusDetail(source, at),
    securitySetup: initialStatusDetail(source, at),
  };
}

/**
 * Return a NEW AccountStatus that changes ONLY the targeted `kind`.
 *
 * @precondition `accountStatus` has all three kinds populated.
 * @postcondition the two non-targeted kinds are returned unchanged (same
 *   reference), and only `kind` carries the new value/source. (Property 4:
 *   status independence; Property 5: source distinction is preserved.)
 */
export function setStatus(
  accountStatus: AccountStatus,
  kind: StatusKind,
  value: StatusValue,
  source: ResultSource,
  at: number = Date.now(),
): AccountStatus {
  const updated: StatusDetail = { value, source, updatedAt: at };
  return { ...accountStatus, [kind]: updated };
}
