import { useLayoutEffect } from 'react';
import type { RefObject } from 'react';
import { cancelAnimations } from './dom.js';

/**
 * Cancels the element's running animations (and its subtree's) when the
 * owning component unmounts, so nothing is left mid-flight.
 */
export function useCancelOnUnmount(ref: RefObject<Element | null>): void {
  useLayoutEffect(() => {
    const el = ref.current;
    return () => cancelAnimations(el);
  }, [ref]);
}
