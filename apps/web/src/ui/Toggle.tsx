import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cx } from './cx';
import './Toggle.css';

export interface ToggleProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'onChange' | 'role' | 'aria-checked' | 'children'
> {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Visible label; it is the switch's accessible name. */
  label: ReactNode;
  /** Put the label before the track (default) or after it. */
  labelPosition?: 'start' | 'end';
  /** Visually hide the label (still announced). Prefer a visible label. */
  hideLabel?: boolean;
}

/**
 * Switch (`role="switch"`). The whole row (label + track) is one button, so
 * the hit area meets the target-size rule. A flame lights on the thumb when on.
 */
export const Toggle = forwardRef<HTMLButtonElement, ToggleProps>(function Toggle(
  {
    checked,
    onChange,
    label,
    labelPosition = 'start',
    hideLabel = false,
    className,
    onClick,
    type = 'button',
    ...rest
  },
  ref,
) {
  const labelNode = (
    <span className={cx('ui-toggle__label', hideLabel && 'ui-visually-hidden')}>{label}</span>
  );
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      role="switch"
      aria-checked={checked}
      className={cx('ui-toggle', checked && 'is-on', className)}
      onClick={(e) => {
        onClick?.(e);
        if (!e.defaultPrevented) onChange(!checked);
      }}
    >
      {labelPosition === 'start' && labelNode}
      <span className="ui-toggle__track" aria-hidden="true">
        <span className="ui-toggle__thumb">
          <svg className="ui-toggle__flame" viewBox="0 0 12 12" focusable="false">
            <path d="M6 1.2c1.3 1.5 2.6 2.9 2.6 4.7a2.6 2.6 0 0 1-5.2 0c0-1 .5-1.8 1.1-2.5.1.7.5 1.2 1 1.4.1-1.3.2-2.4.5-3.6Z" />
          </svg>
        </span>
      </span>
      {labelPosition === 'end' && labelNode}
    </button>
  );
});
