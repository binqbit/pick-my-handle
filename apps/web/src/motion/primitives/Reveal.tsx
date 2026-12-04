import { forwardRef, useCallback, useEffect, useRef, useState } from 'react';
import type { AnimationEvent, CSSProperties, HTMLAttributes, ReactNode } from 'react';
import { useMotion } from '../MotionProvider.js';
import { assignRef } from './dom.js';
import { observeInView } from './inView.js';
import { useCancelOnUnmount } from './useCancelOnUnmount.js';
import './primitives.css';

export type RevealFrom = 'up' | 'fade' | 'scale' | 'blur';
export type RevealState = 'pending' | 'in' | 'done';

type RevealTag = 'div' | 'span' | 'section' | 'article' | 'li' | 'p' | 'header' | 'aside';

export interface RevealProps extends HTMLAttributes<HTMLElement> {
  as?: RevealTag;
  /** Entrance style. Under reduced motion every style becomes an opacity fade. */
  from?: RevealFrom;
  /** Extra delay in ms (ignored under reduced motion). Adds to any `Stagger` delay. */
  delay?: number;
  /** Wait until the element first scrolls into view instead of entering on mount. */
  inView?: boolean;
  children?: ReactNode;
}

/**
 * Entrance wrapper. Plays one of the `m-*` entrance keyframes on mount, or the
 * first time it scrolls into view when `inView` is set (one shared
 * IntersectionObserver for every Reveal). Animates only opacity, transform,
 * and filter; once the entrance ends the animation is removed, and unmounting
 * mid-flight cancels it.
 */
export const Reveal = forwardRef<HTMLElement, RevealProps>(function Reveal(
  {
    as: Tag = 'div',
    from = 'up',
    delay = 0,
    inView = false,
    className,
    style,
    onAnimationEnd,
    children,
    ...rest
  },
  forwarded,
) {
  const { reduced } = useMotion();
  const [state, setState] = useState<RevealState>(inView ? 'pending' : 'in');
  const ref = useRef<HTMLElement | null>(null);
  useCancelOnUnmount(ref);

  const setRef = useCallback(
    (node: HTMLElement | null) => {
      ref.current = node;
      assignRef(forwarded, node);
    },
    [forwarded],
  );

  useEffect(() => {
    if (state !== 'pending') return;
    const el = ref.current;
    if (!el) return;
    return observeInView(el, () => setState('in'));
  }, [state]);

  const handleAnimationEnd = (e: AnimationEvent<HTMLElement>) => {
    onAnimationEnd?.(e);
    if (e.target === e.currentTarget && state === 'in') setState('done');
  };

  const effectiveDelay = reduced ? 0 : Math.max(0, delay);
  const mergedStyle = effectiveDelay
    ? ({ ...style, '--reveal-delay': `${effectiveDelay}ms` } as CSSProperties)
    : style;

  return (
    <Tag
      {...rest}
      ref={setRef as never}
      className={className ? `m-reveal ${className}` : 'm-reveal'}
      style={mergedStyle}
      data-reveal={from}
      data-reveal-state={state}
      onAnimationEnd={handleAnimationEnd}
    >
      {children}
    </Tag>
  );
});
