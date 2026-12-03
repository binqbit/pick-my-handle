import { useCallback, useMemo, useState, type CSSProperties } from 'react';

/** Visually hidden but still exposed to assistive technology. */
export const visuallyHiddenStyle: CSSProperties = {
  position: 'absolute',
  width: 1,
  height: 1,
  margin: -1,
  padding: 0,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
  border: 0,
};

const ZERO_WIDTH_SPACE = '\u200B';

export interface LiveRegionProps {
  role: 'status';
  'aria-live': 'polite';
  'aria-atomic': true;
  style: CSSProperties;
  children: string;
}

export interface LiveRegion {
  /** The text as passed to `announce` (without the re-announce suffix). */
  message: string;
  /** Announce text politely. Repeating identical text is still re-announced. */
  announce: (text: string) => void;
  /** Spread onto an element, e.g. `<div {...regionProps} />`. */
  regionProps: LiveRegionProps;
}

/**
 * Polite, atomic live region. Identical consecutive messages are re-announced
 * by alternating a zero-width suffix so the DOM text actually changes.
 */
export function useLiveRegion(): LiveRegion {
  const [state, setState] = useState({ message: '', toggle: false });

  const announce = useCallback((text: string) => {
    setState((prev) => ({ message: text, toggle: !prev.toggle }));
  }, []);

  const regionProps = useMemo<LiveRegionProps>(
    () => ({
      role: 'status',
      'aria-live': 'polite',
      'aria-atomic': true,
      style: visuallyHiddenStyle,
      children: state.message === '' ? '' : state.message + (state.toggle ? ZERO_WIDTH_SPACE : ''),
    }),
    [state],
  );

  return { message: state.message, announce, regionProps };
}
