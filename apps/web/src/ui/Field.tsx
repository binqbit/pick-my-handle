import {
  forwardRef,
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from 'react';
import { cx } from './cx';
import './Field.css';

export type FieldStatus = 'none' | 'valid' | 'invalid' | 'pending';

interface FieldOwnProps {
  /** Visible label. Floats above the value when focused or filled. */
  label: ReactNode;
  /** Set handles, logins, and secrets in the mono face. */
  mono?: boolean;
  /** Tints the field; `invalid` also sets `aria-invalid`. */
  status?: FieldStatus;
  /** Status icon slot, shown at the end of the field (decorative; describe status in `hint`). */
  statusIcon?: ReactNode;
  /** Helper or error text under the field, linked with `aria-describedby`. */
  hint?: ReactNode;
  /** Character counter slot (e.g. `12 / 40`), shown at the bottom end. */
  counter?: ReactNode;
  /** Class for the wrapper element. */
  wrapperClassName?: string;
}

export type InputProps = FieldOwnProps &
  Omit<InputHTMLAttributes<HTMLInputElement>, 'placeholder'> & {
    /** Shown only while the label is floated, so it never collides with the label. */
    placeholder?: string;
  };

export type TextareaProps = FieldOwnProps &
  Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'placeholder'> & {
    placeholder?: string;
  };

interface ShellProps extends FieldOwnProps {
  id: string;
  hintId?: string;
  multiline?: boolean;
  disabled?: boolean;
  children: ReactNode;
}

function FieldShell({
  id,
  hintId,
  label,
  mono,
  status = 'none',
  statusIcon,
  hint,
  counter,
  wrapperClassName,
  multiline,
  disabled,
  children,
}: ShellProps) {
  return (
    <div
      className={cx(
        'ui-field',
        multiline && 'ui-field--multiline',
        mono && 'ui-field--mono',
        statusIcon != null && 'has-status-icon',
        disabled && 'is-disabled',
        wrapperClassName,
      )}
      data-status={status}
    >
      <div className="ui-field__box">
        {children}
        <label className="ui-field__label" htmlFor={id}>
          {label}
        </label>
        {statusIcon != null && (
          <span className="ui-field__status" aria-hidden="true">
            {statusIcon}
          </span>
        )}
      </div>
      {(hint != null || counter != null) && (
        <div className="ui-field__foot">
          {hint != null && (
            <span className="ui-field__hint" id={hintId}>
              {hint}
            </span>
          )}
          {counter != null && <span className="ui-field__counter">{counter}</span>}
        </div>
      )}
    </div>
  );
}

function describedBy(own: string | undefined, hintId: string | undefined): string | undefined {
  const ids = [own, hintId].filter(Boolean).join(' ');
  return ids || undefined;
}

/**
 * Text input with a floating label. The `placeholder` attribute is always set
 * (to a space when none is given) so CSS can float the label on
 * `:placeholder-shown`, without JS.
 */
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    label,
    mono,
    status,
    statusIcon,
    hint,
    counter,
    wrapperClassName,
    id,
    className,
    placeholder,
    ...rest
  },
  ref,
) {
  const autoId = useId();
  const fieldId = id ?? `f${autoId}`;
  const hintId = hint != null ? `${fieldId}-hint` : undefined;
  return (
    <FieldShell
      id={fieldId}
      hintId={hintId}
      label={label}
      mono={mono}
      status={status}
      statusIcon={statusIcon}
      hint={hint}
      counter={counter}
      wrapperClassName={wrapperClassName}
      disabled={rest.disabled}
    >
      <input
        {...rest}
        ref={ref}
        id={fieldId}
        placeholder={placeholder ?? ' '}
        className={cx('ui-field__control', 'pmh-input', className)}
        aria-invalid={status === 'invalid' || rest['aria-invalid'] || undefined}
        aria-describedby={describedBy(rest['aria-describedby'], hintId)}
      />
    </FieldShell>
  );
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  {
    label,
    mono,
    status,
    statusIcon,
    hint,
    counter,
    wrapperClassName,
    id,
    className,
    placeholder,
    rows = 4,
    ...rest
  },
  ref,
) {
  const autoId = useId();
  const fieldId = id ?? `f${autoId}`;
  const hintId = hint != null ? `${fieldId}-hint` : undefined;
  return (
    <FieldShell
      id={fieldId}
      hintId={hintId}
      label={label}
      mono={mono}
      status={status}
      statusIcon={statusIcon}
      hint={hint}
      counter={counter}
      wrapperClassName={wrapperClassName}
      multiline
      disabled={rest.disabled}
    >
      <textarea
        {...rest}
        ref={ref}
        id={fieldId}
        rows={rows}
        placeholder={placeholder ?? ' '}
        className={cx('ui-field__control', 'pmh-input', className)}
        aria-invalid={status === 'invalid' || rest['aria-invalid'] || undefined}
        aria-describedby={describedBy(rest['aria-describedby'], hintId)}
      />
    </FieldShell>
  );
});
