import type { AvailabilityResult } from '@pmh/core';

const STATE_LABEL: Record<AvailabilityResult['state'], string> = {
  available: 'Available',
  taken: 'Taken',
  invalid: 'Invalid name',
  unverified: 'Unverified',
};

/**
 * Renders one of the FOUR availability states as a distinct card. An
 * `unverified` result is visually distinct and never styled as available.
 */
export function AvailabilityCard({ result, displayName }: { result: AvailabilityResult; displayName: string }) {
  const isTest = result.source.kind === 'test';
  return (
    <div className={`pmh-card pmh-avail ${result.state}`}>
      {isTest && <span className="pmh-badge-test">Test</span>}
      <span className="svc">{displayName}</span>
      <span className="state">{STATE_LABEL[result.state]}</span>
      {result.reason && <span className="reason">{result.reason}</span>}
    </div>
  );
}
