import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useMotion } from '../motion/MotionProvider.js';
import { Badge } from './Badge';
import { Button } from './Button';
import { cx } from './cx';
import './LiveViewFrame.css';

export type LiveViewMode = 'watch' | 'control';

export interface LiveViewFrameProps {
  /** The live view, normally a `SandboxView`. Rendered untouched. */
  children: ReactNode;
  /** `control`: the user is steering the session. `watch` (default): the agent is. */
  mode?: LiveViewMode;
  /** Service name shown in the frame header. */
  title?: string;
  /** Viewport point (px) the iris opens from, e.g. the centre of the View button. */
  origin?: { x: number; y: number };
  /** Shows a Close button in the header. Called after the iris closes. */
  onClose?: () => void;
  className?: string;
}

/** Iris close duration. Matches `--d-slow` (reduced motion: the 120ms fade). */
export const LIVE_VIEW_CLOSE_MS = 480;
export const LIVE_VIEW_CLOSE_REDUCED_MS = 120;

export const LIVE_VIEW_MODE_LABEL: Record<LiveViewMode, string> = {
  control: 'Control mode',
  watch: 'Watch mode',
};

const MODE_HINT: Record<LiveViewMode, string> = {
  control: 'You are steering',
  watch: 'The agent is steering',
};

/**
 * "Scrying glass" frame around the embedded live session.
 *
 * The frame never listens to input: no handlers on the wrapper or the body,
 * so every pointer, wheel, and key event reaches `SandboxView` unchanged.
 * The only control is an optional Close button in the header.
 *
 * Entrance is an iris (`clip-path: circle()`) opening from `origin`. The
 * animation has no forwards fill, so once it ends no clip-path remains and
 * the expanded overlay inside `SandboxView` is never clipped.
 */
export function LiveViewFrame({
  children,
  mode = 'watch',
  title,
  origin,
  onClose,
  className,
}: LiveViewFrameProps) {
  const ref = useRef<HTMLElement>(null);
  const { reduced } = useMotion();
  const [closing, setClosing] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Place the iris centre and radius before the first paint.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = origin ? origin.x - rect.left : rect.width / 2;
    const y = origin ? origin.y - rect.top : rect.height / 2;
    // Radius that reaches the farthest corner from the centre.
    const dx = Math.max(Math.abs(x), Math.abs(rect.width - x));
    const dy = Math.max(Math.abs(y), Math.abs(rect.height - y));
    const r = Math.hypot(dx, dy);
    el.style.setProperty('--iris-x', `${Math.round(x)}px`);
    el.style.setProperty('--iris-y', `${Math.round(y)}px`);
    if (r > 0) el.style.setProperty('--iris-r', `${Math.ceil(r) + 2}px`);
    // Origin is read once, at mount: the iris opens from where the user clicked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(
    () => () => {
      if (closeTimer.current) clearTimeout(closeTimer.current);
    },
    [],
  );

  const close = () => {
    if (!onClose || closing) return;
    setClosing(true);
    closeTimer.current = setTimeout(
      onClose,
      reduced ? LIVE_VIEW_CLOSE_REDUCED_MS : LIVE_VIEW_CLOSE_MS,
    );
  };

  const label = title ? `Live view: ${title}` : 'Live view';

  return (
    <section
      ref={ref}
      className={cx('ui-live-frame', closing && 'is-closing', className)}
      data-mode={mode}
      aria-label={label}
    >
      <span className="ui-live-frame__sigil ui-live-frame__sigil--tl" aria-hidden="true" />
      <span className="ui-live-frame__sigil ui-live-frame__sigil--tr" aria-hidden="true" />
      <span className="ui-live-frame__sigil ui-live-frame__sigil--bl" aria-hidden="true" />
      <span className="ui-live-frame__sigil ui-live-frame__sigil--br" aria-hidden="true" />

      <header className="ui-live-frame__head">
        <Badge kind="live" />
        {title && <span className="ui-live-frame__title">{title}</span>}
        <span className="ui-live-frame__mode" data-mode={mode} role="status">
          <span className="ui-live-frame__mode-pip" aria-hidden="true" />
          <span className="ui-live-frame__mode-label">{LIVE_VIEW_MODE_LABEL[mode]}</span>
          <span className="ui-live-frame__mode-hint">{MODE_HINT[mode]}</span>
        </span>
        {onClose && (
          <Button variant="ghost" size="sm" className="ui-live-frame__close" onClick={close}>
            Close live view
          </Button>
        )}
      </header>

      <div className="ui-live-frame__glass">{children}</div>
    </section>
  );
}
