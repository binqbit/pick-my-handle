import { cx } from './cx';
import './FlameSpinner.css';

export interface FlameSpinnerProps {
  /** Rendered width and height in px. Defaults to 1em via CSS. */
  size?: number;
  className?: string;
}

/**
 * Inline loading indicator: a flickering candle flame inside a rotating ember
 * ring. Decorative (`aria-hidden`); the owning control announces the busy state.
 */
export function FlameSpinner({ size, className }: FlameSpinnerProps) {
  return (
    <svg
      className={cx('ui-flame-spinner', className)}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <circle className="ui-flame-spinner__track" cx="12" cy="12" r="10" />
      <circle className="ui-flame-spinner__ring" cx="12" cy="12" r="10" pathLength={1} />
      <path
        className="ui-flame-spinner__flame"
        d="M12 5.5c1.9 2.2 3.6 4.1 3.6 6.6a3.6 3.6 0 0 1-7.2 0c0-1.4.7-2.5 1.5-3.4.2 1 .8 1.7 1.5 2 .1-1.9.2-3.4.6-5.2Z"
      />
    </svg>
  );
}
