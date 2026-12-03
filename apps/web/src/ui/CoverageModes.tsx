import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { CountUp } from '../motion/primitives/CountUp.js';
import { cx } from './cx';
import './CoverageModes.css';

export interface CoverageModeOption<T extends string = string> {
  id: T;
  label: ReactNode;
  description: ReactNode;
  /** Number of services the mode covers. */
  count: number;
}

export interface CoverageModesProps<T extends string = string> {
  modes: readonly CoverageModeOption<T>[];
  value: T;
  onChange: (id: T) => void;
  /** Accessible name of the group. */
  label?: string;
  className?: string;
}

/** Index reached from `index` by a radiogroup navigation key, or null. */
export function radioKeyTarget(key: string, index: number, length: number): number | null {
  if (length === 0) return null;
  const last = length - 1;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return index >= last ? 0 : index + 1;
    case 'ArrowLeft':
    case 'ArrowUp':
      return index <= 0 ? last : index - 1;
    case 'Home':
      return 0;
    case 'End':
      return last;
    default:
      return null;
  }
}

/**
 * Coverage mode selector: a `radiogroup` of mode cards. Exactly one card is
 * checked; arrow keys / Home / End move the selection (and focus) with a
 * roving tabindex, so only the checked card is in the tab order.
 */
export function CoverageModes<T extends string>({
  modes,
  value,
  onChange,
  label = 'Coverage mode',
  className,
}: CoverageModesProps<T>) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const found = modes.findIndex((m) => m.id === value);
  const checkedIndex = found >= 0 ? found : 0;

  const onKey = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      onChange(modes[index]!.id);
      return;
    }
    const next = radioKeyTarget(e.key, index, modes.length);
    if (next === null) return;
    e.preventDefault();
    onChange(modes[next]!.id);
    refs.current[next]?.focus();
  };

  return (
    <div className={cx('ui-modes', className)} role="radiogroup" aria-label={label}>
      {modes.map((m, i) => {
        const checked = i === checkedIndex;
        return (
          <button
            key={m.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className={cx('ui-mode', checked && 'is-checked')}
            data-mode={m.id}
            onClick={() => onChange(m.id)}
            onKeyDown={(e) => onKey(e, i)}
          >
            <span className="ui-mode__top">
              <span className="ui-mode__name">{m.label}</span>
              <span className="ui-mode__radio" aria-hidden="true" />
            </span>
            <span className="ui-mode__desc">{m.description}</span>
            <span className="ui-mode__count">
              <CountUp to={m.count} /> {m.count === 1 ? 'service' : 'services'}
            </span>
          </button>
        );
      })}
    </div>
  );
}
