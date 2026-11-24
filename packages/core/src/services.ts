import type { Handle, NamingRule, ServiceDescriptor, ServiceId } from "./types.js";
import type { ServiceProvider } from "./availability.js";

/** Common naming rules reused across services. */
const nonEmpty: NamingRule = {
  id: "non-empty",
  description: "Handle must not be empty.",
  test: (n) => n.trim().length > 0,
};

function minLength(min: number): NamingRule {
  return {
    id: `min-length-${min}`,
    description: `Handle must be at least ${min} characters.`,
    test: (n) => n.trim().length >= min,
  };
}

function maxLength(max: number): NamingRule {
  return {
    id: `max-length-${max}`,
    description: `Handle must be at most ${max} characters.`,
    test: (n) => n.trim().length <= max,
  };
}

const alphanumericDashUnderscore: NamingRule = {
  id: "charset-alnum-dash-underscore",
  description: "Handle may only contain letters, numbers, dashes, and underscores.",
  test: (n) => /^[A-Za-z0-9_-]+$/.test(n.trim()),
};

/**
 * Seed catalog of services for the v1 demo path. All are `mode: "test"` so the
 * demo populates with deterministic mock data and the UI badges them `TEST`.
 */
export const SERVICES: ServiceDescriptor[] = [
  {
    id: "github",
    displayName: "GitHub",
    tier: "mandatory",
    capability: "api",
    mode: "test",
    namingRules: [nonEmpty, maxLength(39), alphanumericDashUnderscore],
  },
  {
    id: "reddit",
    displayName: "Reddit",
    tier: "mandatory",
    capability: "browser",
    mode: "test",
    namingRules: [nonEmpty, minLength(3), maxLength(20), alphanumericDashUnderscore],
  },
  {
    id: "telegram",
    displayName: "Telegram",
    tier: "future",
    capability: "manual-app",
    mode: "test",
    namingRules: [nonEmpty, minLength(5), maxLength(32), alphanumericDashUnderscore],
  },
  {
    id: "npm",
    displayName: "npm",
    tier: "future",
    capability: "api",
    mode: "test",
    namingRules: [nonEmpty, maxLength(214)],
  },
  {
    id: "x",
    displayName: "X (Twitter)",
    tier: "optional",
    capability: "browser",
    mode: "test",
    namingRules: [nonEmpty, maxLength(15), alphanumericDashUnderscore],
  },
];

/** Default mandatory/future selection derived from the seed catalog. */
export const DEFAULT_SELECTION = {
  mandatory: SERVICES.filter((s) => s.tier === "mandatory").map((s) => s.id),
  future: SERVICES.filter((s) => s.tier === "future").map((s) => s.id),
};

export function getService(id: ServiceId): ServiceDescriptor | undefined {
  return SERVICES.find((s) => s.id === id);
}

/**
 * Deterministic in-memory provider for the demo / tests. It does NOT touch the
 * network. The outcome is a stable function of (service, name) so the same
 * query always returns the same four-state result.
 *
 * Simple heuristic: names containing "taken" read as taken; names containing
 * "error" throw (to exercise the unverified path); everything else is available.
 */
export class MockServiceProvider implements ServiceProvider {
  constructor(private readonly serviceId: ServiceId) {}

  async checkAvailability(
    name: Handle,
  ): Promise<{ kind: "available" | "taken" | "invalid" | "unverified"; reason?: string }> {
    const lowered = name.trim().toLowerCase();

    if (lowered.includes("error")) {
      throw new Error(`mock provider error for ${this.serviceId}`);
    }
    if (lowered.includes("ambig")) {
      return { kind: "unverified", reason: "ambiguous mock response" };
    }

    // Deterministic pseudo-taken set: a couple of well-known handles read taken.
    const alwaysTaken = new Set(["admin", "root", "test", "github", "taken"]);
    if (alwaysTaken.has(lowered) || lowered.includes("taken")) {
      return { kind: "taken" };
    }

    return { kind: "available" };
  }
}
