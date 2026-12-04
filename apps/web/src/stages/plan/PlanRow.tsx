import type { CSSProperties } from 'react';
import type { PlannedService } from '@pmh/core';
import { Toggle } from '../../ui/Toggle.js';
import { SPIRIT_STATES } from '../../ui/spiritStates.js';
import { cx } from '../../ui/cx.js';

export interface PlanRowProps {
  p: PlannedService;
  /** Human label (service display name, or handle.tld for domains). */
  label: string;
  onToggle: () => void;
  /** Note shown when a taken row is skipped. */
  takenNote?: string;
  /** Stagger index for the entrance slide. */
  index?: number;
  /** The plan is sealed: rows get a sealed tint. */
  sealed?: boolean;
}

/**
 * One row in the plan (service or domain): include/skip toggle, state glyph
 * and label, name, and a skip note. Skipped rows dim and a strike line draws
 * across the name. Rows slide in when they enter the plan (mount).
 */
export function PlanRow({
  p,
  label,
  onToggle,
  takenNote = 'already taken',
  index = 0,
  sealed = false,
}: PlanRowProps) {
  const state = SPIRIT_STATES[p.availability];
  const skippable = p.availability === 'taken' || p.availability === 'invalid';
  const skipped = !p.willAttempt;
  return (
    <li
      className={cx('plan-row', skipped && 'is-skipped', sealed && 'is-sealed')}
      data-state={p.availability}
      data-service={p.service}
      style={{ '--i': Math.min(index, 12) } as CSSProperties}
    >
      <span className="plan-row__glyph" aria-hidden="true">
        {state.emoji}
      </span>
      <span className="plan-row__name">
        <span className="plan-row__name-text">{label}</span>
        <span className="plan-row__strike" aria-hidden="true" />
      </span>
      <span className={'plan-row__state'}>{state.label}</span>
      <span className="plan-row__spacer" />
      {skippable && skipped && (
        <span className="plan-row__note">
          {p.availability === 'taken' ? takenNote : 'invalid'} — skipped
        </span>
      )}
      <Toggle
        className="plan-row__toggle"
        checked={p.willAttempt}
        onChange={onToggle}
        label={`Include ${label}`}
        hideLabel
        title={p.willAttempt ? 'Will attempt' : 'Skipped'}
      />
    </li>
  );
}
