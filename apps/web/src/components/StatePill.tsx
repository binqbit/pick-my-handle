import type { AvailabilityResult } from '@pmh/core';
import { Tooltip } from '../ui/Tooltip';
import { SPIRIT_STATES } from '../ui/spiritStates';
import './StatePill.css';

/**
 * Compact pill for a lightweight availability target (domain, email). Shows
 * the state as text, glyph, and a per-state shape. The reason is in a
 * `Tooltip` on a focusable trigger, so keyboard users can reach it (a `title`
 * attribute would be mouse-only).
 */
export function StatePill({ result, label }: { result: AvailabilityResult; label: string }) {
  const cfg = SPIRIT_STATES[result.state];
  const reason = result.reason ?? cfg.label;
  return (
    <Tooltip content={reason}>
      <button type="button" className="ui-pill" data-state={result.state}>
        <span className="pe" aria-hidden="true">
          {cfg.emoji}
        </span>
        <span className="ui-pill__text">
          <span className="ui-pill__name">{label}</span>
          <span className="ui-pill__state">{cfg.label}</span>
        </span>
      </button>
    </Tooltip>
  );
}
