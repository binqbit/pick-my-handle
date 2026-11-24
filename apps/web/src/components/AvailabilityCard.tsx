import type { AvailabilityResult, AvailabilityState, ServiceCategory } from '@pmh/core';

const STATE_LABEL: Record<AvailabilityState, string> = {
  available: 'Available',
  taken: 'Taken',
  invalid: 'Invalid',
  unverified: 'Unverified',
};

/** Halloween emoji per state — shared with the filter chips. */
export const STATE_EMOJI: Record<AvailabilityState, string> = {
  available: '🎃', // free pumpkin — yours to carve
  taken: '👻', // a ghost already haunts this handle
  invalid: '🕸️', // tangled in the rules
  unverified: '🔮', // the crystal ball was cloudy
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
      <span className="pmh-avail-emoji" aria-hidden="true">
        {STATE_EMOJI[result.state]}
      </span>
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
