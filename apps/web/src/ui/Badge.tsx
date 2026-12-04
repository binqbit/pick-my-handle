import type { HTMLAttributes, ReactNode } from 'react';
import { cx } from './cx';
import './Badge.css';

export type BadgeKind = 'test' | 'ai' | 'category' | 'live';

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  kind: BadgeKind;
  children?: ReactNode;
}

const DEFAULT_TEXT: Record<BadgeKind, string> = {
  test: 'TEST',
  ai: 'AI',
  category: '',
  live: 'LIVE',
};

const LEGACY: Record<BadgeKind, string | undefined> = {
  test: 'pmh-badge-test',
  ai: 'pmh-badge-ai',
  category: 'pmh-badge-cat',
  live: undefined,
};

/** Small label. `live` adds a pulsing dot (the only looping badge, allowed for live indicators). */
export function Badge({ kind, className, children, ...rest }: BadgeProps) {
  return (
    <span
      {...rest}
      data-kind={kind}
      className={cx('ui-badge', `ui-badge--${kind}`, LEGACY[kind], className)}
    >
      {kind === 'live' && <span className="ui-badge__dot" aria-hidden="true" />}
      {children ?? DEFAULT_TEXT[kind]}
    </span>
  );
}
