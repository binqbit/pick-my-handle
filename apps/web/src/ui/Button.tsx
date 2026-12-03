import {
  forwardRef,
  useCallback,
  useLayoutEffect,
  useRef,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ForwardedRef,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { cx } from './cx';
import { FlameSpinner } from './FlameSpinner';
import { Icon, type SigilId } from './icons';
import './Button.css';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /**
   * Replaces the label with an inline flame spinner. The button keeps the width
   * it had before loading, stays focusable, sets `aria-busy`, and ignores clicks.
   * The label stays in the accessibility tree as the button's name.
   */
  loading?: boolean;
  /**
   * Explained-disabled mode: the button looks disabled and ignores activation,
   * but stays focusable (`aria-disabled="true"`) so a tooltip or description
   * can tell the user why. Use `disabled` for plain native disabling.
   */
  softDisabled?: boolean;
  /** Sigil rendered before the label. */
  icon?: SigilId;
  /** Sigil rendered after the label. */
  iconEnd?: SigilId;
  children?: ReactNode;
}

/** Legacy `.pmh-btn` modifier matching each variant and size (kept during migration). */
const LEGACY_VARIANT: Record<ButtonVariant, string | undefined> = {
  primary: undefined,
  secondary: 'candy',
  ghost: 'ghost',
  danger: undefined,
};

function assignRef<T>(ref: ForwardedRef<T>, value: T | null) {
  if (typeof ref === 'function') ref(value);
  else if (ref) ref.current = value;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'primary',
    size = 'md',
    loading = false,
    softDisabled = false,
    icon,
    iconEnd,
    type = 'button',
    className,
    style,
    onClick,
    children,
    ...rest
  },
  ref,
) {
  const elRef = useRef<HTMLButtonElement | null>(null);
  // Width measured while idle. Read during the render that switches to loading,
  // so the lock is applied in the same commit and nothing shifts.
  const idleWidth = useRef<number | null>(null);

  useLayoutEffect(() => {
    if (loading || !elRef.current) return;
    const w = elRef.current.getBoundingClientRect().width;
    idleWidth.current = w > 0 ? w : null;
  });

  const setRef = useCallback(
    (node: HTMLButtonElement | null) => {
      elRef.current = node;
      assignRef(ref, node);
    },
    [ref],
  );

  const inert = loading || softDisabled;
  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (inert) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    onClick?.(e);
  };

  const lockedStyle: CSSProperties | undefined =
    loading && idleWidth.current !== null ? { ...style, width: `${idleWidth.current}px` } : style;

  const iconSize = size === 'sm' ? 16 : size === 'lg' ? 22 : 18;

  return (
    <button
      {...rest}
      ref={setRef}
      type={type}
      className={cx(
        'ui-btn',
        `ui-btn--${variant}`,
        `ui-btn--${size}`,
        loading && 'is-loading',
        'pmh-btn',
        LEGACY_VARIANT[variant],
        size === 'sm' && 'sm',
        className,
      )}
      style={lockedStyle}
      aria-busy={loading || undefined}
      aria-disabled={softDisabled || loading || rest['aria-disabled'] || undefined}
      data-variant={variant}
      data-size={size}
      onClick={handleClick}
    >
      <span className="ui-btn__label">
        {icon && <Icon name={icon} size={iconSize} className="ui-btn__icon" />}
        {children}
        {iconEnd && <Icon name={iconEnd} size={iconSize} className="ui-btn__icon" />}
      </span>
      {loading && <FlameSpinner className="ui-btn__spinner" size={iconSize} />}
    </button>
  );
});
