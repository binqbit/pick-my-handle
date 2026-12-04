import { forwardRef, useCallback, useEffect, useRef, useState } from 'react';
import type { ForwardedRef, HTMLAttributes, ReactNode } from 'react';
import { useMotion } from '../MotionProvider.js';

export type PresenceState = 'enter' | 'exit';

export interface UsePresenceOptions {
  /**
   * Upper bound on the exit animation. If `animationend` has not fired by then
   * (no animation, an interrupted one, or a hidden tab), the node unmounts anyway.
   */
  timeoutMs?: number;
  /** Called once the node has unmounted after an exit. */
  onExited?: () => void;
}

/** Fallback cap under reduced motion: exits are opacity-only and short. */
const REDUCED_TIMEOUT_MS = 150;
const DEFAULT_TIMEOUT_MS = 600;

/** True when the element currently has a running, non-zero-length CSS animation. */
function hasExitAnimation(el: Element): boolean {
  const cs = window.getComputedStyle(el);
  const names = cs.animationName;
  if (!names || names === 'none') return false;
  const durations = (cs.animationDuration || '0s').split(',');
  return durations.some((d) => Number.parseFloat(d) > 0);
}

/**
 * Keeps a node mounted while it plays its exit animation.
 *
 * - `show` true: mounted immediately, `state` is `enter`.
 * - `show` false: `state` becomes `exit`; the node unmounts on its own
 *   `animationend` (events bubbling from children are ignored) or after
 *   `timeoutMs`, whichever comes first. With no exit animation it unmounts at once.
 * - Showing again mid-exit cancels the exit. Unmounting the owner cancels the
 *   listener and timer, so no state is set after unmount.
 */
export function usePresence<T extends Element = HTMLElement>(
  show: boolean,
  options: UsePresenceOptions = {},
) {
  const { reduced } = useMotion();
  const timeoutMs = Math.min(
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    reduced ? REDUCED_TIMEOUT_MS : Infinity,
  );
  const [mounted, setMounted] = useState(show);
  const ref = useRef<T | null>(null);
  const onExitedRef = useRef(options.onExited);
  onExitedRef.current = options.onExited;

  // Mount in the same render that `show` turns on (no flash of nothing).
  if (show && !mounted) setMounted(true);

  useEffect(() => {
    if (show || !mounted) return;
    const el = ref.current;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      setMounted(false);
      onExitedRef.current?.();
    };
    if (!el || !hasExitAnimation(el)) {
      finish();
      return;
    }
    const onEnd = (e: Event) => {
      if (e.target === el) finish();
    };
    el.addEventListener('animationend', onEnd);
    el.addEventListener('animationcancel', onEnd);
    const timer = window.setTimeout(finish, timeoutMs);
    return () => {
      settled = true;
      window.clearTimeout(timer);
      el.removeEventListener('animationend', onEnd);
      el.removeEventListener('animationcancel', onEnd);
    };
  }, [show, mounted, timeoutMs]);

  const state: PresenceState = show ? 'enter' : 'exit';
  return { mounted: mounted || show, state, ref };
}

type PresenceTag = 'div' | 'span' | 'li' | 'section' | 'aside';

export interface PresenceProps extends HTMLAttributes<HTMLElement>, UsePresenceOptions {
  show: boolean;
  as?: PresenceTag;
  children?: ReactNode;
}

function assignRef<T>(ref: ForwardedRef<T>, value: T | null) {
  if (typeof ref === 'function') ref(value);
  else if (ref) ref.current = value;
}

/**
 * Renders its element only while shown or exiting, with
 * `data-presence="enter|exit"` so CSS can pick the entrance or exit animation:
 *
 * ```css
 * .thing[data-presence='enter'] { animation: in var(--d-fast) var(--ease-out); }
 * .thing[data-presence='exit']  { animation: out var(--d-fast) var(--ease-in) forwards; }
 * ```
 */
export const Presence = forwardRef<HTMLElement, PresenceProps>(function Presence(
  { show, as: Tag = 'div', timeoutMs, onExited, children, ...rest },
  forwarded,
) {
  const { mounted, state, ref } = usePresence<HTMLElement>(show, { timeoutMs, onExited });
  const setRef = useCallback(
    (node: HTMLElement | null) => {
      ref.current = node;
      assignRef(forwarded, node);
    },
    [ref, forwarded],
  );
  if (!mounted) return null;
  return (
    <Tag {...rest} ref={setRef as never} data-presence={state}>
      {children}
    </Tag>
  );
});
