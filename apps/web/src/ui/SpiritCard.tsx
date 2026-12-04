import type { CSSProperties } from 'react';
import type { AvailabilityResult, ServiceCategory } from '@pmh/core';
import { useSpotlight } from '../motion/primitives/useSpotlight';
import { Badge } from './Badge';
import { Card } from './Card';
import { cx } from './cx';
import { Icon } from './icons';
import { EMBER_SPARK_COUNT, SPIRIT_STATES, entranceDelay } from './spiritStates';
import { Tooltip } from './Tooltip';
import './SpiritCard.css';

export interface SpiritCardProps {
  result: AvailabilityResult;
  displayName: string;
  category?: ServiceCategory;
  /** Entrance delay from the card's arrival order (not its list index). */
  delayMs?: number;
  /** `available` only: shows a "Claim" action on hover and focus. */
  onClaim?: () => void;
  className?: string;
}

const SPARKS = Array.from({ length: EMBER_SPARK_COUNT }, (_, i) => i);

/**
 * One availability result as a "spirit". Each state has its own text label,
 * glyph, frame shape, border style, entrance, and idle loop, read from
 * `SPIRIT_STATES`. Only the card's own state is rendered, so an `unverified`
 * card can never pick up the available glyph, glow, or sparks.
 */
export function SpiritCard({
  result,
  displayName,
  category,
  delayMs,
  onClaim,
  className,
}: SpiritCardProps) {
  const spot = useSpotlight<HTMLElement>();
  const state = result.state;
  const cfg = SPIRIT_STATES[state];
  const isTest = result.source.kind === 'test';
  const style = { '--spirit-delay': `${entranceDelay(delayMs)}ms` } as CSSProperties;

  return (
    <Card
      ref={spot}
      as="article"
      surface="raised"
      spotlight
      aria-label={`${displayName}: ${cfg.label}`}
      data-state={state}
      data-frame={cfg.frame}
      data-border={cfg.border}
      data-entrance={cfg.entrance}
      data-idle={cfg.idle}
      className={cx('ui-spirit', `ui-spirit--${state}`, className)}
      style={style}
    >
      {cfg.watermark && (
        <span className="ui-spirit__watermark" aria-hidden="true">
          {cfg.watermark}
        </span>
      )}
      {cfg.cobweb && (
        <svg className="ui-spirit__web" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
          <path pathLength={1} d="M48 0 L12 36 M48 0 L24 42 M48 0 L36 46 M48 0 L6 24 M48 0 L2 12" />
          <path
            pathLength={1}
            d="M40 2 Q42 6 46 8 M30 3 Q36 12 45 18 M20 4 Q30 18 44 28 M10 5 Q24 24 42 38"
          />
        </svg>
      )}
      <span className="ui-spirit__glyph" aria-hidden="true">
        {cfg.emoji}
      </span>
      {cfg.sparks && (
        <span className="ui-spirit__sparks" aria-hidden="true">
          {SPARKS.map((i) => (
            <span key={i} className="ui-spirit__spark" style={{ '--n': i } as CSSProperties} />
          ))}
        </span>
      )}

      <div className="ui-spirit__top">
        <span className="ui-spirit__svc">{displayName}</span>
        {isTest ? (
          <Badge kind="test" />
        ) : category ? (
          <Badge kind="category">{category}</Badge>
        ) : null}
      </div>

      <span className="ui-spirit__state">
        <span className="ui-spirit__mark" aria-hidden="true" />
        {cfg.label}
      </span>

      {result.reason && (
        <div className="ui-spirit__reason-row">
          <p className={cx('ui-spirit__reason', cfg.reasonAlwaysVisible && 'is-full')}>
            {result.reason}
          </p>
          <Tooltip content={result.reason}>
            <button
              type="button"
              className="ui-spirit__why"
              aria-label={`Why ${cfg.label.toLowerCase()}?`}
            >
              <Icon name="warn" size={14} />
            </button>
          </Tooltip>
        </div>
      )}

      {state === 'available' && onClaim && (
        <button type="button" className="ui-spirit__claim" onClick={onClaim}>
          Claim
        </button>
      )}
    </Card>
  );
}
