import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { useMotion } from '../motion/MotionProvider';
import {
  SEAL_CONFIRMED,
  SEAL_HOLD_MS,
  SEAL_IDLE,
  sealStep,
  type SealEvent,
  type SealState,
} from '../stages/plan/sealHold';
import { Button } from './Button';
import { cx } from './cx';
import { Icon } from './icons';
import './SealGate.css';

export interface SealGateProps {
  /** Mirrors `plan.confirmed`. */
  confirmed: boolean;
  /** Called at the moment of activation (before any animation). */
  onConfirm: () => void;
  /** Called by "Break the seal". */
  onUnconfirm: () => void;
  /** Explained-disabled: controls stay focusable but do nothing. */
  disabled?: boolean;
  /** Why the gate is disabled; shown and linked via `aria-describedby`. */
  disabledReason?: ReactNode;
  /** Optional text under the seal (e.g. what confirming locks in). */
  description?: ReactNode;
  className?: string;
}

/** Ring progress falls back to 0 within this window after an early release (< 200 ms). */
export const SEAL_RELEASE_MS = 150;
/** Upper bound for the stamp / crack one-shots; flags clear on `animationend` or after this. */
export const SEAL_FX_MS = 900;

const RING_R = 46;
const RING_C = 2 * Math.PI * RING_R;
const SPLATTER = [0, 1, 2, 3, 4, 5];

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * Plan confirmation gate. A wax seal fills a ring while pressed and confirms
 * after a 600 ms hold; a keyboard click on the seal or the separate
 * "Confirm plan" button confirms in one activation. `onConfirm` runs first,
 * then the stamp plays. Confirmed state shows "Plan sealed" and a ghost
 * "Break the seal" button that calls `onUnconfirm` and plays a crack.
 */
export function SealGate({
  confirmed,
  onConfirm,
  onUnconfirm,
  disabled = false,
  disabledReason,
  description,
  className,
}: SealGateProps) {
  const { reduced } = useMotion();
  const machine = useRef<SealState>(confirmed ? SEAL_CONFIRMED : SEAL_IDLE);
  const [progress, setProgress] = useState(0);
  const [stamping, setStamping] = useState(false);
  const [cracking, setCracking] = useState(false);
  const frame = useRef<number | null>(null);
  const fxTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusAfter = useRef<'status' | 'confirm' | null>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const confirmBtnRef = useRef<HTMLButtonElement>(null);
  const reasonId = useId();
  const descId = useId();

  const onConfirmRef = useRef(onConfirm);
  onConfirmRef.current = onConfirm;

  const stopFrame = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);

  const startFx = useCallback((set: (v: boolean) => void) => {
    set(true);
    if (fxTimer.current) clearTimeout(fxTimer.current);
    fxTimer.current = setTimeout(() => set(false), SEAL_FX_MS);
  }, []);

  /** Runs one reducer step; confirms (callback first, then stamp) when it says so. */
  const dispatch = useCallback(
    (event: SealEvent) => {
      const step = sealStep(machine.current, event, SEAL_HOLD_MS);
      machine.current = step.state;
      if (step.confirm) {
        stopFrame();
        // The seal button unmounts once sealed; land focus on the status text.
        focusAfter.current = 'status';
        onConfirmRef.current();
        setProgress(1);
        setCracking(false);
        startFx(setStamping);
      }
      return step;
    },
    [startFx, stopFrame],
  );

  // Keep the machine in sync with the controlled prop (e.g. parent un-confirms).
  useEffect(() => {
    if (confirmed && machine.current.phase !== 'confirmed') machine.current = SEAL_CONFIRMED;
    if (!confirmed && machine.current.phase === 'confirmed') {
      machine.current = SEAL_IDLE;
      setProgress(0);
    }
  }, [confirmed]);

  // Move focus off controls that unmount on toggle.
  useEffect(() => {
    if (focusAfter.current === 'status' && confirmed) statusRef.current?.focus();
    if (focusAfter.current === 'confirm' && !confirmed) confirmBtnRef.current?.focus();
    focusAfter.current = null;
  }, [confirmed]);

  useEffect(
    () => () => {
      stopFrame();
      if (fxTimer.current) clearTimeout(fxTimer.current);
    },
    [stopFrame],
  );

  const tick = useCallback(() => {
    const step = dispatch({ type: 'tick', now: now() });
    if (step.state.phase === 'holding') {
      setProgress(step.state.progress);
      frame.current = requestAnimationFrame(tick);
    } else {
      frame.current = null;
    }
  }, [dispatch]);

  /** After an early release, the ring drains to 0 within SEAL_RELEASE_MS. */
  const drain = useCallback(
    (from: number) => {
      stopFrame();
      if (reduced || from <= 0) {
        setProgress(0);
        return;
      }
      const t0 = now();
      const loop = () => {
        const k = Math.min(1, (now() - t0) / SEAL_RELEASE_MS);
        setProgress(from * (1 - k));
        frame.current = k < 1 ? requestAnimationFrame(loop) : null;
      };
      frame.current = requestAnimationFrame(loop);
    },
    [reduced, stopFrame],
  );

  const release = (event: SealEvent) => {
    const before = machine.current;
    const step = dispatch(event);
    if (before.phase === 'holding' && step.state.phase === 'idle') drain(before.progress);
  };

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    // Primary button only (secondary / middle presses never start a hold).
    if (disabled || e.button > 0) return;
    stopFrame();
    const step = dispatch({ type: 'pointerdown', now: now() });
    if (step.state.phase === 'holding') {
      setProgress(step.state.progress);
      frame.current = requestAnimationFrame(tick);
    }
  };

  const onSealClick = (e: MouseEvent<HTMLButtonElement>) => {
    // Pointer clicks (detail >= 1) are handled by the hold; keyboard / AT clicks have detail 0.
    if (disabled || e.detail !== 0) return;
    focusAfter.current = 'status';
    dispatch({ type: 'keyboardActivate' });
  };

  const onConfirmClick = () => {
    if (disabled) return;
    focusAfter.current = 'status';
    dispatch({ type: 'keyboardActivate' });
  };

  const onBreak = () => {
    stopFrame();
    machine.current = SEAL_IDLE;
    setProgress(0);
    setStamping(false);
    focusAfter.current = 'confirm';
    onUnconfirm();
    startFx(setCracking);
  };

  const describedBy =
    cx(disabled && disabledReason != null && reasonId, description != null && descId) || undefined;
  const ringStyle: CSSProperties = {
    strokeDasharray: RING_C,
    strokeDashoffset: RING_C * (1 - (confirmed ? 1 : progress)),
  };

  return (
    <div
      className={cx(
        'ui-seal',
        confirmed && 'is-sealed',
        stamping && 'is-stamping',
        cracking && 'is-cracking',
        progress > 0 && !confirmed && 'is-holding',
        disabled && 'is-disabled',
        className,
      )}
      data-state={confirmed ? 'confirmed' : 'idle'}
      data-reduced={reduced || undefined}
    >
      <div className="ui-seal__stage">
        <svg className="ui-seal__ring" viewBox="0 0 100 100" aria-hidden="true">
          <circle className="ui-seal__ring-track" cx="50" cy="50" r={RING_R} />
          <circle
            className="ui-seal__ring-fill"
            cx="50"
            cy="50"
            r={RING_R}
            style={ringStyle}
            transform="rotate(-90 50 50)"
          />
        </svg>
        <span className="ui-seal__ripple" aria-hidden="true" />
        <span className="ui-seal__splatter" aria-hidden="true">
          {SPLATTER.map((i) => (
            <span key={i} className="ui-seal__drop" style={{ '--i': i } as CSSProperties} />
          ))}
        </span>

        {confirmed ? (
          <span
            className="ui-seal__wax ui-seal__wax--sealed"
            aria-hidden="true"
            onAnimationEnd={(e) => {
              if (e.target === e.currentTarget) setStamping(false);
            }}
          >
            <Icon name="seal" size={44} strokeWidth={1.6} className="ui-seal__sigil" />
          </span>
        ) : (
          <button
            type="button"
            className="ui-seal__wax ui-seal__button"
            aria-label="Hold to seal the plan"
            aria-disabled={disabled || undefined}
            aria-describedby={describedBy}
            onPointerDown={onPointerDown}
            onPointerUp={() => release({ type: 'pointerup', now: now() })}
            onPointerCancel={() => release({ type: 'pointercancel' })}
            onPointerLeave={() => release({ type: 'pointerleave' })}
            onContextMenu={(e) => e.preventDefault()}
            onClick={onSealClick}
          >
            <Icon name="seal" size={40} strokeWidth={1.4} className="ui-seal__sigil" />
            {cracking && (
              <span className="ui-seal__crack" aria-hidden="true">
                <span className="ui-seal__half ui-seal__half--l" />
                <span className="ui-seal__half ui-seal__half--r" />
              </span>
            )}
          </button>
        )}
      </div>

      <div className="ui-seal__body">
        {/* Persistent live region so the sealed state is announced when it appears. */}
        <div role="status" aria-live="polite" className="ui-seal__status-region">
          {confirmed && (
            <div ref={statusRef} tabIndex={-1} className="ui-seal__status">
              Plan sealed
            </div>
          )}
        </div>
        {confirmed ? (
          <>
            <Button variant="ghost" size="sm" icon="warn" onClick={onBreak}>
              Break the seal
            </Button>
          </>
        ) : (
          <>
            <Button
              ref={confirmBtnRef}
              variant="primary"
              icon="seal"
              softDisabled={disabled}
              aria-describedby={describedBy}
              onClick={onConfirmClick}
            >
              Confirm plan
            </Button>
            <span className="ui-seal__hint">or press and hold the seal</span>
          </>
        )}
        {description != null && (
          <div id={descId} className="ui-seal__desc">
            {description}
          </div>
        )}
        {disabled && disabledReason != null && !confirmed && (
          <div id={reasonId} className="ui-seal__reason">
            {disabledReason}
          </div>
        )}
      </div>
    </div>
  );
}
