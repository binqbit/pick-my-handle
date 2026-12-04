import type { CSSProperties } from 'react';
import { cx } from './cx';
import './CoverageDial.css';

export interface CoverageDialProps<T extends string = string> {
  /** Mode ids ordered from the innermost ring to the outermost. */
  modes: readonly T[];
  /** The selected mode. Its ring and every ring inside it light up. */
  value: T;
  className?: string;
}

/** Ring state for each mode: lit when at or inside the selected ring. */
export function dialRings<T extends string>(modes: readonly T[], value: T) {
  const selected = modes.indexOf(value);
  return modes.map((id, i) => ({
    id,
    lit: selected >= 0 && i <= selected,
    selected: i === selected,
  }));
}

const SIZE = 200;
const C = SIZE / 2;
const INNER_R = 34;
const RING_GAP = 26;
const RUNES = [
  'ᚠ',
  'ᚢ',
  'ᚦ',
  'ᚨ',
  'ᚱ',
  'ᚲ',
  'ᚷ',
  'ᚹ',
  'ᚺ',
  'ᚾ',
  'ᛁ',
  'ᛃ',
  'ᛇ',
  'ᛈ',
  'ᛉ',
  'ᛊ',
  'ᛏ',
  'ᛒ',
];

/**
 * Decorative ritual circle for the Plan coverage modes. Each mode is a
 * concentric ring (inner → outer); the selected ring and all inner rings
 * glow in the stage hue, outer rings stay dashed and dim. It only mirrors
 * the selection, so it is hidden from assistive tech: the accessible
 * control is `CoverageModes`.
 */
export function CoverageDial<T extends string>({ modes, value, className }: CoverageDialProps<T>) {
  const rings = dialRings(modes, value);
  return (
    <div className={cx('ui-dial', className)} aria-hidden="true" data-testid="coverage-dial">
      <svg className="ui-dial__svg" viewBox={`0 0 ${SIZE} ${SIZE}`} focusable="false">
        <circle className="ui-dial__core" cx={C} cy={C} r={INNER_R - 16} />
        {rings.map((ring, i) => {
          const r = INNER_R + i * RING_GAP;
          const runeCount = 6 + i * 4;
          return (
            <g
              key={ring.id}
              className="ui-dial__ring"
              data-ring={ring.id}
              data-lit={ring.lit || undefined}
              data-selected={ring.selected || undefined}
              style={{ '--i': i } as CSSProperties}
            >
              <circle className="ui-dial__base" cx={C} cy={C} r={r} />
              <circle className="ui-dial__glow" cx={C} cy={C} r={r} pathLength={100} />
              <g className="ui-dial__runes">
                {Array.from({ length: runeCount }, (_, k) => {
                  const a = (k / runeCount) * Math.PI * 2 + i * 0.4;
                  const x = C + Math.cos(a) * (r - 9);
                  const y = C + Math.sin(a) * (r - 9);
                  return (
                    <text key={k} x={x} y={y} className="ui-dial__rune">
                      {RUNES[(k + i * 5) % RUNES.length]}
                    </text>
                  );
                })}
              </g>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
