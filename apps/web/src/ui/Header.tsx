import { useId } from 'react';
import type { AgentStatus } from '../agent/AgentProvider';
import { useMotion } from '../motion/MotionProvider';
import { FX_QUALITIES, MOTION_OVERRIDES } from '../motion/prefs';
import type { FxQuality, MotionOverride } from '../motion/prefs';
import { AgentPresence } from './AgentPresence';
import { Button } from './Button';
import { cx } from './cx';
import { Popover } from './Popover';
import './Header.css';

export interface HeaderProps {
  agentStatus: AgentStatus;
  /** Launch progress, 0..1. Values outside the range (or NaN) are clamped. */
  progress?: number;
  /** Clears the launch and returns to the start. Called after the user confirms. */
  onRestart: () => void;
  className?: string;
}

export const MOTION_OVERRIDE_LABEL: Readonly<Record<MotionOverride, string>> = {
  system: 'System',
  reduce: 'Reduce',
  full: 'Full',
};

const MOTION_OVERRIDE_HINT: Readonly<Record<MotionOverride, string>> = {
  system: 'Follow the OS setting',
  reduce: 'Fades only, no loops',
  full: 'All animation on',
};

export const FX_QUALITY_LABEL: Readonly<Record<FxQuality, string>> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  off: 'Off',
};

export function clampProgress(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** Hanging lantern: hook, cap, glass cage, and a flame that flickers. */
function Lantern() {
  return (
    <svg
      className="ui-header__lantern"
      viewBox="0 0 32 40"
      width="28"
      height="35"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <radialGradient id="ui-lantern-glow" cx="50%" cy="62%" r="50%">
          <stop offset="0" stopColor="#ffd08a" stopOpacity="0.95" />
          <stop offset="0.45" stopColor="#ff7a1a" stopOpacity="0.55" />
          <stop offset="1" stopColor="#ff7a1a" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="ui-lantern-flame" x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#c2410c" />
          <stop offset="0.5" stopColor="#ff9d45" />
          <stop offset="1" stopColor="#fff1c9" />
        </linearGradient>
      </defs>
      <g className="ui-header__lantern-body">
        <path
          d="M16 1.5a3 3 0 0 1 3 3"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
        <path
          d="M16 1.5a3 3 0 0 0-3 3V6"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
        <path d="M9 9.5 12 6h8l3 3.5Z" fill="currentColor" opacity="0.9" />
        <circle
          className="ui-header__lantern-glow"
          cx="16"
          cy="23"
          r="12"
          fill="url(#ui-lantern-glow)"
        />
        <path
          d="M10 10h12l-1 18H11Z"
          fill="rgb(255 157 69 / 0.08)"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
        <path
          d="M16 10v18M13 10l-.6 18M19 10l.6 18"
          stroke="currentColor"
          strokeWidth="0.7"
          opacity="0.45"
        />
        <path
          className="ui-header__flame"
          d="M16 15.5c2.4 2.8 3 4.6 3 6.2A3 3 0 0 1 16 25a3 3 0 0 1-3-3.3c0-1.6.8-2.8 1.8-3.8.2 1 .7 1.6 1.4 1.8-.5-1.6-.3-2.8-.2-4.2Z"
          fill="url(#ui-lantern-flame)"
        />
        <path d="M9.5 28h13l-1.5 3h-10Z" fill="currentColor" opacity="0.9" />
        <path
          d="M14 31v2.5M18 31v2.5"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      </g>
    </svg>
  );
}

function RestartGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4 12a8 8 0 1 0 2.4-5.7" />
      <path d="M4 4v4.5h4.5" />
    </svg>
  );
}

function MotionGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M3 12c2.5-5 5.5-5 8 0s5.5 5 8 0" />
      <path d="M3 17.5c2.5-3 5.5-3 8 0" opacity="0.55" />
      <path d="M13 6.5c2.5-3 5.5-3 8 0" opacity="0.55" />
    </svg>
  );
}

function MotionMenu() {
  const { userOverride, fxQuality, effectiveFx, reduced, setOverride, setFxQuality } = useMotion();
  const titleId = useId();
  const name = useId();
  const capped = effectiveFx !== fxQuality;

  return (
    <Popover
      placement="bottom-end"
      labelledBy={titleId}
      panelClassName="ui-header__pop ui-header__motion"
      trigger={
        <button type="button" className="ui-header__menu-btn">
          <MotionGlyph />
          <span>Motion</span>
        </button>
      }
    >
      <p id={titleId} className="ui-header__pop-title">
        Motion and effects
      </p>

      <fieldset className="ui-header__group">
        <legend className="ui-header__legend">Motion</legend>
        <div className="ui-header__seg" data-count={MOTION_OVERRIDES.length}>
          {MOTION_OVERRIDES.map((o) => (
            <label key={o} className={cx('ui-header__opt', userOverride === o && 'is-on')}>
              <input
                type="radio"
                name={`${name}-motion`}
                value={o}
                checked={userOverride === o}
                onChange={() => setOverride(o)}
              />
              <span className="ui-header__opt-label">{MOTION_OVERRIDE_LABEL[o]}</span>
            </label>
          ))}
        </div>
        <p className="ui-header__hint">
          {MOTION_OVERRIDE_HINT[userOverride]}
          {userOverride === 'system' && ` (now ${reduced ? 'reduced' : 'full'})`}.
        </p>
      </fieldset>

      <fieldset className="ui-header__group">
        <legend className="ui-header__legend">Effects quality</legend>
        <div className="ui-header__seg" data-count={FX_QUALITIES.length}>
          {FX_QUALITIES.map((q) => (
            <label key={q} className={cx('ui-header__opt', fxQuality === q && 'is-on')}>
              <input
                type="radio"
                name={`${name}-fx`}
                value={q}
                checked={fxQuality === q}
                onChange={() => setFxQuality(q)}
              />
              <span className="ui-header__opt-label">{FX_QUALITY_LABEL[q]}</span>
            </label>
          ))}
        </div>
        {capped && (
          <p className="ui-header__hint">
            Reduced motion caps effects at {FX_QUALITY_LABEL[effectiveFx]}.
          </p>
        )}
      </fieldset>
    </Popover>
  );
}

function RestartMenu({ onRestart }: { onRestart: () => void }) {
  const titleId = useId();
  return (
    <Popover
      placement="bottom-end"
      labelledBy={titleId}
      panelClassName="ui-header__pop ui-header__restart"
      trigger={
        <button type="button" className="ui-header__menu-btn">
          <RestartGlyph />
          <span>Restart</span>
        </button>
      }
    >
      {(close) => (
        <>
          <p id={titleId} className="ui-header__pop-title">
            Start a new launch?
          </p>
          <p className="ui-header__hint">
            This clears the handle, search results, plan, and preparation, then returns to Search.
          </p>
          <div className="ui-header__actions">
            <Button variant="ghost" size="sm" onClick={close}>
              Keep going
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => {
                close();
                onRestart();
              }}
            >
              Restart
            </Button>
          </div>
        </>
      )}
    </Popover>
  );
}

/**
 * Sticky glass top bar: lantern logotype, Restart and Motion menus, agent
 * presence, and a launch progress filament on the bottom edge. It holds no
 * stage links; the Journey is the only stage navigation.
 */
export function Header({ agentStatus, progress, onRestart, className }: HeaderProps) {
  const p = clampProgress(progress);
  const pct = Math.round(p * 100);

  return (
    <header className={cx('ui-header', className)}>
      <div className="ui-header__inner">
        <span className="ui-header__brand">
          <Lantern />
          <span className="ui-header__word">
            PickMy<span className="ui-header__accent">Handle</span>
          </span>
        </span>

        <div className="ui-header__tools">
          <RestartMenu onRestart={onRestart} />
          <MotionMenu />
          <AgentPresence status={agentStatus} />
        </div>
      </div>

      <div
        className="ui-header__filament"
        role="progressbar"
        aria-label="Launch progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        data-complete={p === 1 || undefined}
      >
        <span className="ui-header__filament-fill" style={{ transform: `scaleX(${p})` }} />
        {/* The track spans the bar, so a percentage translate moves the spark to the fill's edge. */}
        <span
          className="ui-header__filament-track"
          style={{ transform: `translateX(${p * 100}%)` }}
        >
          <span className="ui-header__filament-spark" />
        </span>
      </div>
    </header>
  );
}
