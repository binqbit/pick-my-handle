import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from 'react';
import { cx } from './cx';
import './Checkbox.css';

export interface CheckboxProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'type' | 'children'
> {
  label: ReactNode;
  /** Secondary line under the label, linked with `aria-describedby`. */
  description?: ReactNode;
  wrapperClassName?: string;
}

/**
 * Native checkbox (visually replaced) with a check mark that draws on with a
 * stroke animation. The input stays in the DOM, so keyboard and forms work.
 */
export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { label, description, wrapperClassName, className, id, ...rest },
  ref,
) {
  const autoId = useId();
  const inputId = id ?? `cb${autoId}`;
  const descId = description != null ? `${inputId}-desc` : undefined;
  // The wrapping <label> would also include the description in the name.
  const labelId = `${inputId}-label`;
  return (
    <label
      className={cx('ui-check', rest.disabled && 'is-disabled', wrapperClassName)}
      htmlFor={inputId}
    >
      <input
        {...rest}
        ref={ref}
        id={inputId}
        type="checkbox"
        aria-labelledby={rest['aria-labelledby'] ?? labelId}
        className={cx('ui-check__input', className)}
        aria-describedby={[rest['aria-describedby'], descId].filter(Boolean).join(' ') || undefined}
      />
      <span className="ui-check__box" aria-hidden="true">
        <svg viewBox="0 0 24 24" focusable="false">
          <path className="ui-check__mark" d="M5 12.5l4.5 4.5L19 7.5" pathLength={1} />
        </svg>
      </span>
      <span className="ui-check__text">
        <span className="ui-check__label" id={labelId}>
          {label}
        </span>
        {description != null && (
          <span className="ui-check__desc" id={descId}>
            {description}
          </span>
        )}
      </span>
    </label>
  );
});
