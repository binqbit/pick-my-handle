import type { CSSProperties, HTMLAttributes, ReactNode } from 'react';
import { useMotion } from '../MotionProvider.js';
import './primitives.css';

/** Shortest allowed flicker cycle in ms. */
export const FLICKER_MIN_CYCLE_MS = 3000;
const DEFAULT_CYCLE_MS = 3600;

type FlickerTag = 'span' | 'div';

export interface FlickerProps extends HTMLAttributes<HTMLElement> {
  as?: FlickerTag;
  /** Cycle length in ms; values below 3000 are raised to 3000. */
  cycleMs?: number;
  children?: ReactNode;
}

/**
 * Candle-like opacity irregularity for glow elements, using the `m-flicker`
 * keyframes (opacity never drops more than 8%). An ambient loop, so it stops
 * under reduced motion.
 */
export function Flicker({
  as: Tag = 'span',
  cycleMs = DEFAULT_CYCLE_MS,
  className,
  style,
  children,
  ...rest
}: FlickerProps) {
  const { reduced } = useMotion();
  const cycle = Math.max(
    FLICKER_MIN_CYCLE_MS,
    Number.isFinite(cycleMs) ? cycleMs : DEFAULT_CYCLE_MS,
  );
  return (
    <Tag
      {...rest}
      className={className ? `m-flicker ${className}` : 'm-flicker'}
      style={{ ...style, '--flicker-dur': `${cycle}ms` } as CSSProperties}
      data-flicker={reduced ? 'off' : 'on'}
    >
      {children}
    </Tag>
  );
}
