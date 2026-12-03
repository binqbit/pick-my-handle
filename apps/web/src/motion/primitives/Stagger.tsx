import { Children, cloneElement, forwardRef, isValidElement, useCallback, useRef } from 'react';
import type { CSSProperties, HTMLAttributes, ReactElement, ReactNode } from 'react';
import { assignRef } from './dom.js';
import { useCancelOnUnmount } from './useCancelOnUnmount.js';
import './primitives.css';

type StaggerTag = 'div' | 'ul' | 'ol' | 'section' | 'span';

export interface StaggerProps extends HTMLAttributes<HTMLElement> {
  as?: StaggerTag;
  /** Per-item delay in ms. Defaults to the `--stagger` token. */
  step?: number;
  /** Delay cap in ms. Defaults to the `--stagger-max` token. */
  max?: number;
  children?: ReactNode;
}

/**
 * Sets `--i` (zero-based) on each element child. Children start their entrance
 * after `min(--i × step, max)`, computed in CSS as `--stagger-delay` so child
 * animations (e.g. `Reveal`) can pick it up. Under reduced motion every delay
 * is 0ms.
 */
export const Stagger = forwardRef<HTMLElement, StaggerProps>(function Stagger(
  { as: Tag = 'div', step, max, className, style, children, ...rest },
  forwarded,
) {
  const ref = useRef<HTMLElement | null>(null);
  useCancelOnUnmount(ref);
  const setRef = useCallback(
    (node: HTMLElement | null) => {
      ref.current = node;
      assignRef(forwarded, node);
    },
    [forwarded],
  );

  const vars: Record<string, string> = {};
  if (step !== undefined) vars['--stagger-step'] = `${Math.max(0, step)}ms`;
  if (max !== undefined) vars['--stagger-cap'] = `${Math.max(0, max)}ms`;

  let i = 0;
  const items = Children.map(children, (child) => {
    if (!isValidElement<{ style?: CSSProperties }>(child)) return child;
    const index = i++;
    return cloneElement(child as ReactElement<{ style?: CSSProperties }>, {
      style: { ...child.props.style, '--i': index } as CSSProperties,
    });
  });

  return (
    <Tag
      {...rest}
      ref={setRef as never}
      className={className ? `m-stagger ${className}` : 'm-stagger'}
      style={{ ...style, ...vars } as CSSProperties}
    >
      {items}
    </Tag>
  );
});
