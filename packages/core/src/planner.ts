import type {
  AvailabilityResult,
  CoverageMode,
  Handle,
  LaunchPlan,
  PlannedService,
  ServiceId,
  ServiceSelection,
} from "./types.js";
import { SERVICE_CATALOG } from "./catalog/services.js";

/** Remove duplicates while preserving first-seen order. */
function dedupe(ids: ServiceId[]): ServiceId[] {
  const seen = new Set<ServiceId>();
  const out: ServiceId[] = [];
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * Expand a coverage mode into the concrete set of services to check.
 *
 * @precondition `selection.mandatory` and `selection.future` list known service ids.
 * @postcondition
 *   - "mandatoryOnly"       => mandatory
 *   - "mandatoryPlusFuture" => mandatory ∪ future
 *   - "all"                 => every supported service (to protect the brand),
 *                              with mandatory and future ordered first
 *   Result is duplicate-free and preserves order (mandatory, future, then rest).
 */
export function resolveServices(
  mode: CoverageMode,
  selection: ServiceSelection,
  allSupported: ServiceId[] = SERVICE_CATALOG.map((s) => s.id),
): ServiceId[] {
  switch (mode) {
    case "mandatoryOnly":
      return dedupe(selection.mandatory);
    case "mandatoryPlusFuture":
      return dedupe([...selection.mandatory, ...selection.future]);
    case "all":
      return dedupe([...selection.mandatory, ...selection.future, ...allSupported]);
    default: {
      // Exhaustiveness guard: adding a CoverageMode without handling it is a compile error.
      const _exhaustive: never = mode;
      return _exhaustive;
    }
  }
}

/**
 * Build a confirmable launch plan from availability results.
 *
 * @precondition `results` contains an entry per service in `services` (missing
 *   results are treated as "unverified").
 * @postcondition
 *   - plan.confirmed === false initially (the Plan Preview UI flips it).
 *   - PlannedService.willAttempt === false when availability is "taken" or "invalid".
 *   - willAttempt === true otherwise (including "unverified" — the user may retry).
 */
export function buildPlan(
  name: Handle,
  services: ServiceId[],
  results: AvailabilityResult[],
): LaunchPlan {
  const byService = new Map<ServiceId, AvailabilityResult>();
  for (const r of results) byService.set(r.service, r);

  const planned: PlannedService[] = services.map((service) => {
    const availability = byService.get(service)?.state ?? "unverified";
    const willAttempt = availability !== "taken" && availability !== "invalid";
    return { service, availability, willAttempt };
  });

  return { name, services: planned, confirmed: false };
}
