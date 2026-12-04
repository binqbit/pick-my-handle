import { useLayoutEffect, type RefObject } from 'react';

export type AnchorSide = 'top' | 'bottom';
export type AnchorAlign = 'start' | 'center' | 'end';

export interface AnchorRect {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface AnchoredPosition {
  top: number;
  left: number;
  /** The side actually used (flips when the preferred side has no room). */
  side: AnchorSide;
}

/** Minimum distance kept between a panel and the viewport edge. */
export const VIEWPORT_MARGIN = 8;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/**
 * Viewport (position: fixed) coordinates for a panel anchored to `anchor`.
 * Prefers `side`, flips to the other side when the panel does not fit and the
 * other side has more room, and keeps the panel inside the viewport.
 */
export function computeAnchoredPosition(
  anchor: AnchorRect,
  panel: { width: number; height: number },
  viewport: { width: number; height: number },
  side: AnchorSide,
  align: AnchorAlign,
  gap: number,
  margin = VIEWPORT_MARGIN,
): AnchoredPosition {
  const below = viewport.height - anchor.bottom - gap - margin;
  const above = anchor.top - gap - margin;
  let used = side;
  if (side === 'bottom' && panel.height > below && above > below) used = 'top';
  else if (side === 'top' && panel.height > above && below > above) used = 'bottom';

  const rawTop = used === 'bottom' ? anchor.bottom + gap : anchor.top - gap - panel.height;
  const rawLeft =
    align === 'start'
      ? anchor.left
      : align === 'end'
        ? anchor.right - panel.width
        : anchor.left + anchor.width / 2 - panel.width / 2;

  return {
    top: Math.round(clamp(rawTop, margin, viewport.height - panel.height - margin)),
    left: Math.round(clamp(rawLeft, margin, viewport.width - panel.width - margin)),
    side: used,
  };
}

/**
 * Keeps a portalled, `position: fixed` panel next to its anchor while `open`.
 * Writes `top`/`left`, `data-side`, and `--anchor-x` (anchor centre relative
 * to the panel's left edge, for arrows) straight onto the panel element, and
 * follows scrolling (any scroll container), resizes, and panel size changes.
 */
export function useAnchoredPosition(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  panelRef: RefObject<HTMLElement | null>,
  side: AnchorSide,
  align: AnchorAlign,
  gap: number,
) {
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const anchor = anchorRef.current;
      const panel = panelRef.current;
      if (!anchor || !panel) return;
      const a = anchor.getBoundingClientRect();
      const pos = computeAnchoredPosition(
        a,
        { width: panel.offsetWidth, height: panel.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        side,
        align,
        gap,
      );
      panel.style.top = `${pos.top}px`;
      panel.style.left = `${pos.left}px`;
      panel.dataset.side = pos.side;
      panel.style.setProperty('--anchor-x', `${Math.round(a.left + a.width / 2 - pos.left)}px`);
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    if (ro && panelRef.current) ro.observe(panelRef.current);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      ro?.disconnect();
    };
  }, [open, anchorRef, panelRef, side, align, gap]);
}
