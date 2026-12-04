import { useId, type CSSProperties } from 'react';
import { useMotion } from '../../motion/MotionProvider';
import { CountUp } from '../../motion/primitives';
import { cx } from '../../ui/cx';

export interface CauldronProgressProps {
  /** Completed required fields. */
  completed: number;
  /** Total required fields. */
  total: number;
  /** `completed / total`, in [0, 1]. */
  ratio: number;
  className?: string;
}

/** Bubbles rising through the brew. `x` in viewBox units, `d` = delay fraction of a cycle. */
const BUBBLES = [
  { x: 40, r: 2.6, d: 0 },
  { x: 52, r: 1.8, d: 0.45 },
  { x: 61, r: 3, d: 0.2 },
  { x: 70, r: 2, d: 0.7 },
  { x: 80, r: 2.4, d: 0.32 },
];

/** Bowl interior: liquid is clipped to this shape. */
const BOWL = 'M22 46 H98 C98 76 86 94 60 94 C34 94 22 76 22 46 Z';
/** Liquid band in viewBox units (top of bowl to bottom). */
const LIQUID_TOP = 46;
const LIQUID_H = 48;

/** Seconds per bubble cycle: slow when nearly empty, fast when nearly full. */
export function bubbleSeconds(ratio: number): number {
  const r = Math.min(1, Math.max(0, ratio));
  return Number((3.2 - 2.2 * r).toFixed(2));
}

/**
 * Prepare's completion indicator: a cauldron whose brew rises (`scaleY` on
 * the liquid) as required fields validate. Bubbles rise faster as it fills,
 * and it glows once every required field is complete. Under reduced motion
 * the fill is static and there are no bubbles.
 */
export function CauldronProgress({ completed, total, ratio, className }: CauldronProgressProps) {
  const { reduced } = useMotion();
  const clipId = `cauldron-${useId().replace(/:/g, '')}`;
  const clamped = Math.min(1, Math.max(0, ratio));
  const percent = Math.round(clamped * 100);
  const complete = total > 0 && completed >= total;
  const showBubbles = !reduced && clamped > 0;

  const style = {
    '--fill': clamped,
    '--bubble-dur': `${bubbleSeconds(clamped)}s`,
    // Bubbles rise from the bowl floor to the surface of the brew.
    '--rise': `${-(LIQUID_H * clamped - 4)}px`,
  } as CSSProperties;

  return (
    <div
      className={cx('prep-cauldron', complete && 'is-complete', className)}
      style={style}
      role="progressbar"
      aria-label="Required fields complete"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={`${completed} of ${total} required fields complete`}
      data-complete={complete || undefined}
    >
      <svg
        className="prep-cauldron__art"
        viewBox="0 0 120 110"
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          <clipPath id={clipId}>
            <path d={BOWL} />
          </clipPath>
        </defs>
        <ellipse className="prep-cauldron__glow" cx="60" cy="70" rx="52" ry="34" />
        <g clipPath={`url(#${clipId})`}>
          <rect
            className="prep-cauldron__liquid"
            x="18"
            y={LIQUID_TOP}
            width="84"
            height={LIQUID_H}
          />
          <rect className="prep-cauldron__surface" x="18" y={LIQUID_TOP} width="84" height="3" />
          {showBubbles &&
            BUBBLES.map((b, i) => (
              <circle
                key={i}
                className="prep-cauldron__bubble"
                cx={b.x}
                cy={LIQUID_TOP + LIQUID_H - 2}
                r={b.r}
                style={{ animationDelay: `calc(var(--bubble-dur) * ${-b.d})` }}
              />
            ))}
        </g>
        <path className="prep-cauldron__bowl" d={BOWL} />
        <rect className="prep-cauldron__rim" x="16" y="40" width="88" height="8" rx="4" />
        <path className="prep-cauldron__legs" d="M36 92 L30 104 M84 92 L90 104" />
      </svg>
      <p className="prep-cauldron__percent">
        <CountUp to={percent} ms={400} />
        <span aria-hidden="true">%</span>
      </p>
      <p className="prep-cauldron__caption">
        {complete ? 'All ingredients gathered' : `${completed} of ${total} required ingredients`}
      </p>
    </div>
  );
}
