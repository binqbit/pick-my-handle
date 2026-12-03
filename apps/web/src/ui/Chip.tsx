import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cx } from './cx';
import { Icon, type SigilId } from './icons';
import './Chip.css';

export type ChipTone = 'default' | 'available' | 'taken' | 'invalid' | 'unverified';

export interface ChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** Selected filter. Rendered as `aria-pressed` (toggle-button semantics). */
  active?: boolean;
  /** State tint for summary chips. */
  tone?: ChipTone;
  /** Count shown after the label (tabular figures). Pass a node to animate it (e.g. `CountUp`). */
  count?: ReactNode;
  icon?: SigilId;
  children: ReactNode;
}

/** Filter chip. Keeps the legacy `.pmh-chip` / `.active` / `.state-*` aliases. */
export const Chip = forwardRef<HTMLButtonElement, ChipProps>(function Chip(
  { active = false, tone = 'default', count, icon, type = 'button', className, children, ...rest },
  ref,
) {
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      aria-pressed={active}
      data-tone={tone}
      className={cx(
        'ui-chip',
        active && 'is-active',
        'pmh-chip',
        active && 'active',
        tone !== 'default' && `state-${tone}`,
        className,
      )}
    >
      {icon && <Icon name={icon} size={16} className="ui-chip__icon" />}
      <span className="ui-chip__label">{children}</span>
      {count != null && <span className="ui-chip__count count">{count}</span>}
    </button>
  );
});
