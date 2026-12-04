import { forwardRef, useCallback, useEffect, useRef } from 'react';
import type { HTMLAttributes, ReactNode } from 'react';
import { useMotion } from '../MotionProvider.js';
import { assignRef } from './dom.js';
import './primitives.css';

/** Largest drift in px along each axis. */
export const MAGNETIC_MAX_PX = 6;

/**
 * Drift for a pointer at offset (dx, dy) from the element centre: offset ×
 * strength, clamped to ±`MAGNETIC_MAX_PX` per axis.
 */
export function magneticOffset(dx: number, dy: number, strength: number): { x: number; y: number } {
  const s = Number.isFinite(strength) ? Math.max(0, strength) : 0;
  const clamp = (v: number) => {
    const n = Number.isFinite(v) ? v * s : 0;
    return Math.max(-MAGNETIC_MAX_PX, Math.min(MAGNETIC_MAX_PX, n)) || 0;
  };
  return { x: clamp(dx), y: clamp(dy) };
}

export interface MagneticProps extends HTMLAttributes<HTMLSpanElement> {
  /** Fraction of the pointer offset to follow. */
  strength?: number;
  children?: ReactNode;
}

/**
 * Wraps a primary control so it drifts toward a mouse or pen pointer by up to
 * 6px. Updates are written to `--mag-x` / `--mag-y` at most once per frame,
 * never through React state. Touch pointers and reduced motion get no drift.
 */
export const Magnetic = forwardRef<HTMLSpanElement, MagneticProps>(function Magnetic(
  { strength = 0.25, className, children, ...rest },
  forwarded,
) {
  const { reduced } = useMotion();
  const ref = useRef<HTMLSpanElement | null>(null);
  const setRef = useCallback(
    (node: HTMLSpanElement | null) => {
      ref.current = node;
      assignRef(forwarded, node);
    },
    [forwarded],
  );

  useEffect(() => {
    const el = ref.current;
    if (!el || reduced) return;
    let frame = 0;
    let last: { x: number; y: number } | null = null;

    const reset = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      last = null;
      delete el.dataset.magneticActive;
      el.style.removeProperty('--mag-x');
      el.style.removeProperty('--mag-y');
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      last = { x: e.clientX, y: e.clientY };
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!last) return;
        const r = el.getBoundingClientRect();
        const { x, y } = magneticOffset(
          last.x - (r.left + r.width / 2),
          last.y - (r.top + r.height / 2),
          strength,
        );
        el.dataset.magneticActive = '';
        el.style.setProperty('--mag-x', `${x.toFixed(2)}px`);
        el.style.setProperty('--mag-y', `${y.toFixed(2)}px`);
      });
    };

    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerleave', reset);
    el.addEventListener('pointercancel', reset);
    return () => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerleave', reset);
      el.removeEventListener('pointercancel', reset);
      reset();
    };
  }, [reduced, strength]);

  return (
    <span {...rest} ref={setRef} className={className ? `m-magnetic ${className}` : 'm-magnetic'}>
      {children}
    </span>
  );
});
