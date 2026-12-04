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
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Presence } from '../motion/primitives/Presence';
import { cx } from './cx';
import './Popover.css';

export type PopoverPlacement =
  'bottom-start' | 'bottom-end' | 'bottom' | 'top-start' | 'top-end' | 'top';

export interface PopoverProps {
  /** A single button element that toggles the popover. */
  trigger: ReactElement;
  /** Panel content. A function receives `close` (returns focus to the trigger). */
  children: ReactNode | ((close: () => void) => ReactNode);
  /** Accessible name of the dialog. Use `labelledBy` instead when the panel has a visible heading. */
  label?: string;
  labelledBy?: string;
  placement?: PopoverPlacement;
  /** Controlled open state. Omit for uncontrolled use. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  panelClassName?: string;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

type TriggerProps = {
  onClick?: (e: MouseEvent<HTMLElement>) => void;
  'aria-haspopup'?: string;
  'aria-expanded'?: boolean;
  'aria-controls'?: string;
};

/**
 * Non-modal dialog anchored to a trigger button.
 *
 * - Trigger has `aria-haspopup="dialog"`, `aria-expanded`, and `aria-controls`.
 * - Opening moves focus to the first focusable element in the panel (or the panel).
 * - `Esc` and `close()` shut it and return focus to the trigger.
 * - A click outside, or Tab moving focus out, closes it without moving focus.
 */
export function Popover({
  trigger,
  children,
  label,
  labelledBy,
  placement = 'bottom-start',
  open: controlled,
  onOpenChange,
  className,
  panelClassName,
}: PopoverProps) {
  const id = useId();
  const panelId = `pop-${id}`;
  const [uncontrolled, setUncontrolled] = useState(false);
  const open = controlled ?? uncontrolled;
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);

  const setOpen = useCallback(
    (next: boolean) => {
      if (controlled === undefined) setUncontrolled(next);
      onOpenChange?.(next);
    },
    [controlled, onOpenChange],
  );

  const triggerEl = () =>
    rootRef.current?.querySelector<HTMLElement>('[data-popover-trigger]') ?? null;

  const close = useCallback(() => {
    setOpen(false);
    triggerEl()?.focus();
  }, [setOpen]);

  // Move focus into the panel when it opens.
  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (!panel) return;
    const first = panel.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? panel).focus();
  }, [open]);

  // Outside pointer closes (focus stays where the user clicked).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open, setOpen]);

  const onKeyDown = (e: KeyboardEvent<HTMLSpanElement>) => {
    if (e.key === 'Escape' && open) {
      e.stopPropagation();
      close();
    }
  };

  const onBlur = (e: FocusEvent<HTMLSpanElement>) => {
    const next = e.relatedTarget as Node | null;
    if (open && next && rootRef.current && !rootRef.current.contains(next)) setOpen(false);
  };

  if (!isValidElement<TriggerProps>(trigger)) return null;
  const triggerProps = trigger.props;
  const triggerNode = cloneElement(trigger, {
    'aria-haspopup': 'dialog',
    'aria-expanded': open,
    'aria-controls': open ? panelId : undefined,
    'data-popover-trigger': '',
    onClick: (e: MouseEvent<HTMLElement>) => {
      triggerProps.onClick?.(e);
      if (!e.defaultPrevented) setOpen(!open);
    },
  } as TriggerProps);

  return (
    <span
      ref={rootRef}
      className={cx('ui-pop-anchor', className)}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
    >
      {triggerNode}
      <Presence
        show={open}
        ref={panelRef}
        id={panelId}
        role="dialog"
        aria-modal={false}
        aria-label={labelledBy ? undefined : label}
        aria-labelledby={labelledBy}
        tabIndex={-1}
        className={cx('ui-pop', panelClassName)}
        data-placement={placement}
      >
        {typeof children === 'function' ? children(close) : children}
      </Presence>
    </span>
  );
}
