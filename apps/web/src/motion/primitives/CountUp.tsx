import { useEffect, useRef, useState } from 'react';
import type { HTMLAttributes } from 'react';
import { useMotion } from '../MotionProvider.js';
import './primitives.css';

/** easeOutCubic: fast start, gentle settle. */
function easeOut(t: number): number {
  return 1 - (1 - t) ** 3;
}

/**
 * Value at elapsed time `t` ms of a `ms`-long count from `from` to `to`,
 * rounded to an integer. Starts at `from`, ends exactly at `to`.
 */
export function countUpValue(from: number, to: number, t: number, ms: number): number {
  if (!(ms > 0) || t >= ms) return to;
  if (t <= 0) return from;
  return Math.round(from + (to - from) * easeOut(t / ms));
}

export interface CountUpProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  to: number;
  /** Duration in ms. */
  ms?: number;
  /** Format the shown value (e.g. locale grouping). */
  format?: (value: number) => string;
}

/**
 * Counts from the previously shown value to `to` (from 0 on first mount) in
 * tabular figures so the width does not jitter. Under reduced motion the
 * final value shows immediately. Assistive tech is given only the final value.
 */
export function CountUp({ to, ms = 600, format = String, className, ...rest }: CountUpProps) {
  const { reduced } = useMotion();
  const [shown, setShown] = useState(() => (reduced ? to : 0));
  const shownRef = useRef(shown);
  shownRef.current = shown;

  useEffect(() => {
    if (reduced || !(ms > 0)) {
      setShown(to);
      return;
    }
    const from = shownRef.current;
    if (from === to) return;
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const value = countUpValue(from, to, now - start, ms);
      setShown(value);
      if (now - start < ms) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [to, ms, reduced]);

  const value = reduced ? to : shown;
  return (
    <span {...rest} className={className ? `m-countup ${className}` : 'm-countup'}>
      <span aria-hidden="true">{format(value)}</span>
      <span className="m-countup-sr">{format(to)}</span>
    </span>
  );
}
