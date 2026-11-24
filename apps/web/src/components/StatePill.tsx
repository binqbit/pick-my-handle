import type { AvailabilityResult } from '@pmh/core';
import { STATE_EMOJI } from './AvailabilityCard.js';

/**
 * Compact oval pill for a lightweight availability target (domain, email).
 * State-colored, with the state emoji and a tooltip carrying the reason.
 */
export function StatePill({ result, label }: { result: AvailabilityResult; label: string }) {
  const title =
    result.reason ?? (result.state === 'available' ? 'available' : result.state);
  return (
    <span className={`pmh-pill-oval ${result.state}`} title={title}>
      <span className="pe" aria-hidden="true">{STATE_EMOJI[result.state]}</span>
      {label}
    </span>
  );
}
