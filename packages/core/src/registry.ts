import type {
  AccountEntry,
  AccountStatus,
  RegistryExport,
  ResultSource,
  StatusDetail,
  StatusKind,
  StatusValue,
} from "./types.js";

/**
 * Export the accounts registry WITHOUT any secrets.
 *
 * @precondition `entries` are validated AccountEntry values.
 * @postcondition the result contains only service/handle/url/login/statuses and
 *   a `passwordRef` (reference name/link, or null if absent). No field contains
 *   a password, code, or any secret. (Property 6)
 */
export function exportRegistry(entries: AccountEntry[]): RegistryExport {
  return {
    version: 1,
    accounts: entries.map((e) => ({
      service: e.service,
      handle: e.handle,
      url: e.url,
      login: e.login,
      statuses: e.statuses,
      passwordRef: e.passwordRef ?? null,
    })),
  };
}

// --- Import validation --------------------------------------------------------

const STATUS_VALUES: readonly StatusValue[] = [
  "notStarted",
  "inProgress",
  "needsHuman",
  "done",
  "failed",
];
const STATUS_KINDS: readonly StatusKind[] = [
  "registration",
  "brandSetup",
  "securitySetup",
];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseSource(v: unknown): ResultSource {
  if (!isRecord(v)) throw new Error("invalid source");
  if (v["kind"] === "platform") {
    const via = v["via"];
    if (via !== "api" && via !== "browser") throw new Error("invalid platform.via");
    return { kind: "platform", via };
  }
  if (v["kind"] === "manual") return { kind: "manual" };
  if (v["kind"] === "test") return { kind: "test" };
  throw new Error("invalid source.kind");
}

function parseStatusDetail(v: unknown): StatusDetail {
  if (!isRecord(v)) throw new Error("invalid status detail");
  const value = v["value"];
  if (typeof value !== "string" || !STATUS_VALUES.includes(value as StatusValue)) {
    throw new Error(`invalid status value: ${String(value)}`);
  }
  const updatedAt = v["updatedAt"];
  if (typeof updatedAt !== "number") throw new Error("invalid updatedAt");
  return {
    value: value as StatusValue,
    source: parseSource(v["source"]),
    updatedAt,
  };
}

function parseStatuses(v: unknown): AccountStatus {
  if (!isRecord(v)) throw new Error("invalid statuses");
  for (const kind of STATUS_KINDS) {
    if (!(kind in v)) throw new Error(`missing status kind: ${kind}`);
  }
  return {
    registration: parseStatusDetail(v["registration"]),
    brandSetup: parseStatusDetail(v["brandSetup"]),
    securitySetup: parseStatusDetail(v["securitySetup"]),
  };
}

function requireString(v: unknown, field: string): string {
  if (typeof v !== "string") throw new Error(`invalid ${field}`);
  return v;
}

/**
 * Validate and parse untrusted registry data back into AccountEntry[].
 *
 * @precondition `data` is an unknown value (e.g. parsed JSON from an upload).
 * @postcondition returns a well-formed AccountEntry[] or throws on any shape
 *   mismatch. `passwordRef` is only ever a string reference or absent; no
 *   secret-shaped fields are read.
 */
export function importRegistry(data: unknown): AccountEntry[] {
  if (!isRecord(data)) throw new Error("registry must be an object");
  if (data["version"] !== 1) throw new Error("unsupported registry version");
  const accounts = data["accounts"];
  if (!Array.isArray(accounts)) throw new Error("registry.accounts must be an array");

  return accounts.map((raw, i) => {
    if (!isRecord(raw)) throw new Error(`account ${i} is not an object`);
    const entry: AccountEntry = {
      service: requireString(raw["service"], `account ${i}.service`),
      handle: requireString(raw["handle"], `account ${i}.handle`),
      url: requireString(raw["url"], `account ${i}.url`),
      login: requireString(raw["login"], `account ${i}.login`),
      statuses: parseStatuses(raw["statuses"]),
    };
    const passwordRef = raw["passwordRef"];
    if (typeof passwordRef === "string") {
      entry.passwordRef = passwordRef;
    } else if (passwordRef !== null && passwordRef !== undefined) {
      throw new Error(`account ${i}.passwordRef must be a string, null, or absent`);
    }
    return entry;
  });
}
