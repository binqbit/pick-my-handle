import type { ForwardedRef } from 'react';

/** Writes a node into a forwarded ref (callback or object). */
export function assignRef<T>(ref: ForwardedRef<T>, value: T | null): void {
  if (typeof ref === 'function') ref(value);
  else if (ref) ref.current = value;
}

/**
 * Cancels every running Web Animation (CSS animations and transitions
 * included) on `el` and its subtree. A cancelled animation stops applying its
 * effect, so the element shows its resting style: opacity 1, no transform,
 * filter, clip-path, or mask left over from the animation.
 */
export function cancelAnimations(el: Element | null | undefined): void {
  if (!el || typeof el.getAnimations !== 'function') return;
  for (const animation of el.getAnimations({ subtree: true })) animation.cancel();
}
