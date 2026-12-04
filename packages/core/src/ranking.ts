import type { CoverageMode, ServiceDescriptor, ServiceId } from './types.js';
import { SERVICE_CATALOG } from './catalog/services.js';

/**
 * A brand-aware ranking of services: an ordered list (most important first)
 * plus how many of the leading services are "mandatory" vs. "mandatory+future".
 * The agent (LLM) produces this from a brand description; `rankServicesDeterministic`
 * is the offline fallback.
 */
export interface ServiceRanking {
  /** Service ids, best-fit first. */
  order: ServiceId[];
  /** Count of leading services considered mandatory (top priority). */
  mandatoryCount: number;
  /** Count for "mandatory + future" (>= mandatoryCount). */
  futureCount: number;
}

/**
 * Deterministic ranking used when no LLM is available: order by general
 * popularity (desc), tie-broken by display name. Mandatory = top 10 (capped to
 * list size); future = top 20.
 *
 * @postcondition order contains every input service exactly once;
 *   0 <= mandatoryCount <= futureCount <= order.length.
 */
export function rankServicesDeterministic(
  services: ServiceDescriptor[] = SERVICE_CATALOG,
): ServiceRanking {
  const order = [...services]
    .sort(
      (a, b) =>
        (b.popularity ?? 0) - (a.popularity ?? 0) || a.displayName.localeCompare(b.displayName),
    )
    .map((s) => s.id);
  const mandatoryCount = Math.min(10, order.length);
  const futureCount = Math.min(20, order.length);
  return { order, mandatoryCount, futureCount };
}

/**
 * Slice a ranking into the concrete service ids for a coverage mode.
 *   - mandatoryOnly       => first `mandatoryCount`
 *   - mandatoryPlusFuture => first `futureCount`
 *   - all                 => the whole ordered list
 */
export function servicesForMode(ranking: ServiceRanking, mode: CoverageMode): ServiceId[] {
  switch (mode) {
    case 'mandatoryOnly':
      return ranking.order.slice(0, ranking.mandatoryCount);
    case 'mandatoryPlusFuture':
      return ranking.order.slice(0, ranking.futureCount);
    case 'all':
      return [...ranking.order];
  }
}
