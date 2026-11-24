import type { AvailabilityResult, ServiceCategory } from '@pmh/core';

const STATE_LABEL: Record<AvailabilityResult['state'], string> = {
  available: 'Available',
  taken: 'Taken',
  invalid: 'Invalid',
  unverified: 'Unverified',
};

interface Props {
  result: AvailabilityResult;
  displayName: string;
  category?: ServiceCategory;
}

/**
 * Renders one of the FOUR availability states as a distinct, animated card.
 * An `unverified` result is visually distinct and NEVER styled as available.
 */
export function AvailabilityCard({ result, displayName, category }: Props) {
  const isTest = result.source.kind === 'test';
  return (
    <div className={`pmh-card pmh-avail ${result.state}`}>
      <div className="top">
        <span className="svc">{displayName}</span>
        {isTest ? (
          <span className="pmh-badge-test">Test</span>
        ) : category ? (
          <span className="pmh-badge-cat">{category}</span>
        ) : null}
      </div>
      <span className="state">
        <span className="dotstate" />
        {STATE_LABEL[result.state]}
      </span>
      {result.reason && <span className="reason">{result.reason}</span>}
    </div>
  );
}

/** Loading placeholder shown before a service's result streams in. */
export function AvailabilitySkeleton({ displayName }: { displayName: string }) {
  return (
    <div className="pmh-card pmh-avail skeleton">
      <div className="top">
        <span className="svc">{displayName}</span>
      </div>
      <div className="pmh-skel-line" style={{ width: '45%' }} />
      <div className="pmh-skel-line" style={{ width: '70%' }} />
    </div>
  );
}
