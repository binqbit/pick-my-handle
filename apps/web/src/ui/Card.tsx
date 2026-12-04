import { forwardRef, type HTMLAttributes, type ReactNode } from 'react';
import { cx } from './cx';
import './Card.css';

export type CardSurface = 'flat' | 'raised' | 'glass' | 'parchment';

export interface CardProps extends HTMLAttributes<HTMLElement> {
  surface?: CardSurface;
  /** Hover lift (3px) and stronger edge. Use for cards that are clickable or contain a primary action. */
  interactive?: boolean;
  /**
   * Glow edge that follows the pointer. Reads `--mx` / `--my` from the element;
   * pair with `useSpotlight` (writes them once per frame, no React state).
   * Without them the highlight rests at the top centre.
   */
  spotlight?: boolean;
  as?: 'div' | 'section' | 'article' | 'li' | 'aside';
  children?: ReactNode;
}

/** Surface container. Keeps the legacy `.pmh-card` alias for flat/raised cards. */
export const Card = forwardRef<HTMLElement, CardProps>(function Card(
  {
    surface = 'raised',
    interactive = false,
    spotlight = false,
    as: Tag = 'div',
    className,
    children,
    ...rest
  },
  ref,
) {
  return (
    <Tag
      {...rest}
      // The union of intrinsic element refs is not expressible for a dynamic tag.
      ref={ref as never}
      data-surface={surface}
      className={cx(
        'ui-card',
        `ui-card--${surface}`,
        interactive && 'is-interactive',
        spotlight && 'has-spotlight',
        (surface === 'flat' || surface === 'raised') && 'pmh-card',
        className,
      )}
    >
      {children}
    </Tag>
  );
});
