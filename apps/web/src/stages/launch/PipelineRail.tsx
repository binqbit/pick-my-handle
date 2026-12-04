import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react';

interface Point {
  x: number;
  y: number;
}

export interface PipelineRailProps {
  /** The grid holding the `[data-node-id]` cards, in display order. */
  gridRef: RefObject<HTMLElement | null>;
  /** Node ids joined in display order. Positions are re-measured only when this changes (or the grid resizes). */
  orderKey: string;
  /** Index of the node the agent is on, or -1 when none. */
  activeIndex: number;
}

function measure(grid: HTMLElement): Point[] {
  const box = grid.getBoundingClientRect();
  const cards = grid.querySelectorAll<HTMLElement>(':scope > [data-node-id]');
  return Array.from(cards, (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left - box.left + r.width / 2, y: r.top - box.top + r.height / 2 };
  });
}

function samePoints(a: Point[], b: Point[]): boolean {
  return (
    a.length === b.length &&
    a.every((p, i) => Math.abs(p.x - b[i]!.x) < 0.5 && Math.abs(p.y - b[i]!.y) < 0.5)
  );
}

/**
 * Decorative SVG rail joining the pipeline cards in grid order, lit up to the
 * active node, with an agent wisp sitting on that node. Card centres are read
 * from the DOM only when the node order changes or the grid resizes.
 * Hidden below 720px by `launch.css`; always `aria-hidden`.
 */
export function PipelineRail({ gridRef, orderKey, activeIndex }: PipelineRailProps) {
  const [points, setPoints] = useState<Point[]>([]);

  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const update = () => {
      const next = measure(grid);
      setPoints((prev) => (samePoints(prev, next) ? prev : next));
    };
    update();
    if (typeof ResizeObserver !== 'function') return;
    const ro = new ResizeObserver(update);
    ro.observe(grid);
    return () => ro.disconnect();
  }, [gridRef, orderKey]);

  if (points.length < 2) return null;

  // Cumulative path length at each point, to light the rail up to the active node.
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    lengths.push(lengths[i - 1]! + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const total = lengths[lengths.length - 1]!;
  const lit =
    activeIndex >= 0 && total > 0 ? lengths[Math.min(activeIndex, points.length - 1)]! / total : 0;
  const d = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');
  const wisp = activeIndex >= 0 ? points[Math.min(activeIndex, points.length - 1)] : undefined;

  return (
    <div className="launch-rail" aria-hidden="true">
      <svg className="launch-rail__svg" focusable="false">
        <path className="launch-rail__base" d={d} />
        <path
          className="launch-rail__lit"
          d={d}
          pathLength={1}
          style={{ strokeDashoffset: 1 - lit } as CSSProperties}
        />
      </svg>
      {wisp && (
        <span
          className="launch-rail__wisp"
          style={{ transform: `translate3d(${wisp.x.toFixed(1)}px, ${wisp.y.toFixed(1)}px, 0)` }}
        />
      )}
    </div>
  );
}
