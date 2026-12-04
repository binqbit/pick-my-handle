import type { CSSProperties, HTMLAttributes } from 'react';
import { cx } from './cx';
import './Skeleton.css';

export interface SkeletonProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  /** Fixed width (number = px). Defaults to 100% of the container. */
  width?: number | string;
  /** Fixed height (number = px). Defaults to one line of body text. */
  height?: number | string;
  /** `text` = rounded line, `block` = card-like rectangle, `circle` = avatar. */
  shape?: 'text' | 'block' | 'circle';
}

const px = (v: number | string | undefined) => (typeof v === 'number' ? `${v}px` : v);

/**
 * Placeholder with fixed dimensions, so swapping it for content does not shift
 * layout. A warm highlight travels across it (opacity + transform only).
 * Decorative: the region that owns it should set `aria-busy`.
 */
export function Skeleton({
  width,
  height,
  shape = 'text',
  className,
  style,
  ...rest
}: SkeletonProps) {
  const dims: CSSProperties = { ...style };
  if (width !== undefined) dims.inlineSize = px(width);
  if (height !== undefined) dims.blockSize = px(height);
  else if (shape === 'circle' && width !== undefined) dims.blockSize = px(width);
  return (
    <span
      {...rest}
      aria-hidden="true"
      data-shape={shape}
      className={cx('ui-skeleton', `ui-skeleton--${shape}`, className)}
      style={dims}
    />
  );
}
