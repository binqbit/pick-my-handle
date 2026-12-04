import {
  cloneElement,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Presence } from '../motion/primitives/Presence';
import { cx } from './cx';
import { useAnchoredPosition } from './useAnchoredPosition';
import './Tooltip.css';

export type TooltipPlacement = 'top' | 'bottom';

export interface TooltipProps {
  /** Tooltip text. Keep it short; it is the trigger's accessible description. */
  content: ReactNode;
  /** A single focusable element (button, link, input). It gets `aria-describedby`. */
  children: ReactElement;
  placement?: TooltipPlacement;
  /** Hover delay before opening, in ms. Focus opens immediately. */
  openDelayMs?: number;
  className?: string;
}

/** Grace period so the pointer can travel from the trigger onto the tooltip (WCAG 1.4.13). */
const CLOSE_DELAY_MS = 100;
/** Space between the trigger and the tooltip (matches --tip-gap). */
const TIP_GAP = 8;

type TriggerProps = {
  'aria-describedby'?: string;
  onFocus?: (e: FocusEvent<HTMLElement>) => void;
  onBlur?: (e: FocusEvent<HTMLElement>) => void;
};

/**
 * Accessible tooltip: opens on hover and on keyboard focus, closes on `Esc`,
 * blur, or pointer leave. The tooltip never takes focus, so focus stays on the
 * trigger. The content is always linked to the trigger with `aria-describedby`
 * (rendered only while open, so AT reads it on focus).
 */
export function Tooltip({
  content,
  children,
  placement = 'top',
  openDelayMs = 200,
  className,
}: TooltipProps) {
  const id = useId();
  const tipId = `tip-${id}`;
  const [open, setOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLElement>(null);
  useAnchoredPosition(open, anchorRef, tipRef, placement, 'center', TIP_GAP);

  const clear = () => window.clearTimeout(timer.current);
  const openNow = useCallback(() => {
    window.clearTimeout(timer.current);
    setOpen(true);
  }, []);
  const closeNow = useCallback(() => {
    window.clearTimeout(timer.current);
    setOpen(false);
  }, []);

  useEffect(() => clear, []);

  // `Esc` closes even when the pointer (not focus) opened the tooltip.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') closeNow();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, closeNow]);

  if (!isValidElement<TriggerProps>(children)) return <>{children}</>;

  const childProps = children.props;
  const describedBy = cx(childProps['aria-describedby'], open && tipId) || undefined;
  const trigger = cloneElement(children, {
    'aria-describedby': describedBy,
    onFocus: (e: FocusEvent<HTMLElement>) => {
      childProps.onFocus?.(e);
      openNow();
    },
    onBlur: (e: FocusEvent<HTMLElement>) => {
      childProps.onBlur?.(e);
      closeNow();
    },
  });

  const onKeyDown = (e: KeyboardEvent<HTMLSpanElement>) => {
    if (e.key === 'Escape' && open) {
      // Keep `Esc` from also closing an enclosing drawer or popover.
      e.stopPropagation();
      closeNow();
    }
  };

  return (
    <span
      ref={anchorRef}
      className={cx('ui-tip-anchor', className)}
      onMouseEnter={() => {
        clear();
        timer.current = window.setTimeout(() => setOpen(true), openDelayMs);
      }}
      onMouseLeave={() => {
        clear();
        timer.current = window.setTimeout(() => setOpen(false), CLOSE_DELAY_MS);
      }}
      onKeyDown={onKeyDown}
    >
      {trigger}
      {/*
        Portalled to <body> (fixed, placed by useAnchoredPosition): triggers live in
        cards with overflow: hidden (SpiritCard) or in animated pills that are their own
        stacking contexts (StatePill), which clipped the tip or stacked it under the
        next item. React still treats it as a child for hover/leave and key events.
      */}
      {createPortal(
        <Presence
          show={open}
          ref={tipRef}
          as="span"
          id={tipId}
          role="tooltip"
          className="ui-tip"
          data-placement={placement}
        >
          {content}
        </Presence>,
        document.body,
      )}
    </span>
  );
}
