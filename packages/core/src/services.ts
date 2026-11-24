import type { Handle, ServiceId } from "./types.js";
import type { ServiceProvider } from "./availability.js";

// The comprehensive catalog is the single source of truth, shared by the agent
// and the web UI.
export {
  SERVICE_CATALOG,
  getService,
  publiclyCheckableServices,
  DEFAULT_SELECTION,
  profileUrl,
} from "./catalog/services.js";

/** Back-compat alias: `SERVICES` now points at the comprehensive catalog. */
export { SERVICE_CATALOG as SERVICES } from "./catalog/services.js";

/**
 * Deterministic in-memory provider for the demo / tests and the OFFLINE
 * fallback when the live agent is unreachable. It never touches the network.
 * The outcome is a stable function of (service, name).
 *
 * Heuristic: names containing "taken" (or a few well-known handles) read taken;
 * "error" throws (exercises the unverified path); "ambig" is ambiguous;
 * everything else is available.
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

    const alwaysTaken = new Set(["admin", "root", "test", "github", "taken"]);
    if (alwaysTaken.has(lowered) || lowered.includes("taken")) {
      return { kind: "taken" };
    }
    return { kind: "available" };
  }
}
