import { useCallback, useEffect, useRef } from 'react';

/**
 * Tracks the pointer over an element and writes its position (px from the
 * element's top-left) to `--mx` / `--my`, at most once per animation frame.
 * No React state is touched, so moving the pointer never re-renders.
 *
 * ```tsx
 * const spot = useSpotlight<HTMLDivElement>();
 * <Card ref={spot} spotlight />
 * ```
 */
export function useSpotlight<T extends HTMLElement = HTMLElement>(): (node: T | null) => void {
  const cleanup = useRef<(() => void) | null>(null);

  const ref = useCallback((node: T | null) => {
    cleanup.current?.();
    cleanup.current = null;
    if (!node) return;

    let frame = 0;
    let x = 0;
    let y = 0;
    const write = () => {
      frame = 0;
      const r = node.getBoundingClientRect();
      node.style.setProperty('--mx', `${Math.round(x - r.left)}px`);
      node.style.setProperty('--my', `${Math.round(y - r.top)}px`);
    };
    const onMove = (e: PointerEvent) => {
      x = e.clientX;
      y = e.clientY;
      if (!frame) frame = requestAnimationFrame(write);
    };

    node.addEventListener('pointermove', onMove, { passive: true });
    cleanup.current = () => {
      node.removeEventListener('pointermove', onMove);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(
    () => () => {
      cleanup.current?.();
      cleanup.current = null;
    },
    [],
  );

  return ref;
}
