import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { NavLink, useLocation } from 'react-router-dom';
import { Presence } from '../motion/primitives/Presence';
import { deriveStageStatus, unmetPrerequisite } from '../stages/deriveStageStatus';
import type { StageStatus } from '../stages/deriveStageStatus';
import { STAGES, matchesStage } from '../stages/stages';
import type { StageDef, StageId } from '../stages/stages';
import { useLaunch } from '../state/LaunchContext';
import { usePipelineStatus } from '../state/PipelineStatusContext';
import { cx } from './cx';
import { Icon, sigilFor } from './icons';
import './Journey.css';

export interface JourneyProps {
  /**
   * Called instead of the router's own navigation when a stage is activated.
   * The app shell passes a transition-aware navigate here. Omit it to let the
   * links navigate through react-router.
   */
  onNavigate?: (to: string) => void;
  className?: string;
}

/** Viewports narrower than this collapse the path into the "Step X of 7" indicator. */
export const JOURNEY_COMPACT_QUERY = '(max-width: 719.98px)';
/** How long the locked-stage message stays visible. */
export const LOCKED_MESSAGE_MS = 6000;

const STATUS_LABEL: Record<StageStatus, string> = {
  locked: 'Locked',
  available: 'Available',
  current: 'Current stage',
  complete: 'Complete',
};

interface LockedNotice {
  stageId: StageId;
  text: string;
  /** Bumped on every activation so repeated clicks re-announce. */
  key: number;
}

function useMediaQuery(query: string): boolean {
  const get = () =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(query).matches;
  const [matches, setMatches] = useState(get);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener?.('change', onChange);
    return () => mql.removeEventListener?.('change', onChange);
  }, [query]);
  return matches;
}

/** True for clicks the browser should handle itself (new tab, download, ...). */
function isModifiedClick(e: MouseEvent<HTMLElement>): boolean {
  return e.button !== 0 || e.metaKey || e.altKey || e.ctrlKey || e.shiftKey;
}

/** Decorative candle: wax, drip, wick, and (when lit) a flame with its glow. */
function Candle({ lit }: { lit: boolean }) {
  return (
    <svg className="journey__candle" viewBox="0 0 24 40" aria-hidden="true" focusable="false">
      {lit && (
        <g className="journey__flame">
          <ellipse className="journey__flame-glow" cx="12" cy="10" rx="9" ry="10" />
          <path
            className="journey__flame-outer"
            d="M12 2.5c2.6 3.2 4.6 5.8 4.6 9a4.6 4.6 0 0 1-9.2 0c0-1.9.9-3.4 2-4.6.3 1.3 1 2.2 1.9 2.6.1-2.6.2-4.6.7-7Z"
          />
          <path
            className="journey__flame-core"
            d="M12 9.5c1 1.2 1.8 2.2 1.8 3.4a1.8 1.8 0 0 1-3.6 0c0-1.2.8-2.2 1.8-3.4Z"
          />
        </g>
      )}
      <path className="journey__wick" d="M12 15.5v3.5" />
      <path
        className="journey__wax"
        d="M7 19.5c0-.6.4-1 1-1h8c.6 0 1 .4 1 1v17c0 .8-.7 1.5-1.5 1.5h-7C7.7 38 7 37.3 7 36.5Z"
      />
      <path
        className="journey__drip"
        d="M9 18.5v4.2a1 1 0 0 0 2 0v-2.2a.8.8 0 0 1 1.6 0v.8a.9.9 0 0 0 1.8 0v-2.8"
      />
    </svg>
  );
}

function StatusBadge({ status }: { status: StageStatus }) {
  if (status === 'complete')
    return (
      <Icon
        name="check"
        size={12}
        strokeWidth={2.25}
        className="journey__badge journey__badge--check"
      />
    );
  if (status === 'locked')
    return (
      <Icon name="lock" size={12} strokeWidth={2} className="journey__badge journey__badge--lock" />
    );
  return null;
}

/**
 * The persistent, navigable map of the seven launch stages: a candle path on
 * wide screens, a "Step X of 7" indicator with a bottom-sheet menu below 720px.
 *
 * Status comes from `deriveStageStatus` (no new state). Locked stages stay
 * focusable and still navigate (the page's own gate applies); activating one
 * shows a polite message naming the missing prerequisite.
 */
export function Journey({ onNavigate, className }: JourneyProps) {
  const { pathname } = useLocation();
  const launch = useLaunch();
  const { nodes } = usePipelineStatus();
  const currentIx = STAGES.findIndex((s) => matchesStage(s, pathname));
  const current: StageDef | undefined = STAGES[currentIx];
  const status = deriveStageStatus(launch, nodes, currentIx);
  const compact = useMediaQuery(JOURNEY_COMPACT_QUERY);

  const [notice, setNotice] = useState<LockedNotice | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const noticeTimer = useRef<number | undefined>(undefined);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const sheetRef = useRef<HTMLElement | null>(null);
  const uid = useId();
  const sheetId = `journey-sheet-${uid}`;
  const sheetTitleId = `journey-sheet-title-${uid}`;

  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);

  // Leaving the locked stage for another one drops its message.
  const currentId = current?.id;
  useEffect(() => {
    setNotice((n) => (n && n.stageId !== currentId ? null : n));
  }, [currentId]);

  // The sheet only exists in compact mode.
  useEffect(() => {
    if (!compact) setSheetOpen(false);
  }, [compact]);

  const activate = useCallback(
    (e: MouseEvent<HTMLAnchorElement>, stage: StageDef) => {
      if (status[stage.id] === 'locked') {
        const text = unmetPrerequisite(stage.id, launch, nodes);
        if (text) {
          window.clearTimeout(noticeTimer.current);
          setNotice((n) => ({
            stageId: stage.id,
            text: `${stage.label} is locked. ${text}`,
            key: (n?.key ?? 0) + 1,
          }));
          noticeTimer.current = window.setTimeout(() => setNotice(null), LOCKED_MESSAGE_MS);
        }
      }
      if (onNavigate && !e.defaultPrevented && !isModifiedClick(e)) {
        e.preventDefault();
        onNavigate(stage.to);
      }
    },
    [status, launch, nodes, onNavigate],
  );

  const dismissSheet = useCallback(() => {
    setSheetOpen(false);
    triggerRef.current?.focus();
  }, []);

  // Focus the current (or first) stage when the sheet opens.
  useEffect(() => {
    if (!sheetOpen) return;
    const sheet = sheetRef.current;
    const target =
      sheet?.querySelector<HTMLElement>('[aria-current="step"]') ??
      sheet?.querySelector<HTMLElement>('a[href]');
    (target ?? sheet)?.focus();
  }, [sheetOpen]);

  const onSheetKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      dismissSheet();
      return;
    }
    if (e.key !== 'Tab') return;
    const focusables = Array.from(
      sheetRef.current?.querySelectorAll<HTMLElement>('a[href], button') ?? [],
    );
    if (focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const progressIx = Math.max(currentIx, 0);
  const style = {
    '--journey-ix': progressIx,
    '--journey-fill': currentIx > 0 ? currentIx / (STAGES.length - 1) : 0,
    '--journey-step': (progressIx + 1) / STAGES.length,
  } as CSSProperties;

  // Keep the last text on screen while the notice plays its exit.
  const lastNotice = useRef<LockedNotice | null>(null);
  if (notice) lastNotice.current = notice;
  const shownNotice = notice ?? lastNotice.current;

  const noticeRegion = (
    <div className="journey__notice-region" role="status" aria-live="polite" aria-atomic="true">
      <Presence show={notice !== null} className="journey__notice">
        {shownNotice && (
          <span key={shownNotice.key} className="journey__notice-body">
            <Icon name="lock" size={16} className="journey__notice-icon" />
            <span>{shownNotice.text}</span>
          </span>
        )}
      </Presence>
    </div>
  );

  if (compact) {
    const label = current ?? STAGES[0]!;
    return (
      <nav
        aria-label="Launch stages"
        className={cx('journey', 'journey--compact', className)}
        style={style}
      >
        <button
          ref={triggerRef}
          type="button"
          className="journey__indicator"
          aria-haspopup="dialog"
          aria-expanded={sheetOpen}
          aria-controls={sheetOpen ? sheetId : undefined}
          onClick={() => setSheetOpen((o) => !o)}
        >
          <span className="journey__indicator-row">
            <Icon name={sigilFor(label.id)} size={18} className="journey__indicator-sigil" />
            <span className="journey__indicator-text">
              Step {progressIx + 1} of {STAGES.length}: <strong>{label.label}</strong>
            </span>
            <svg
              className="journey__chevron"
              viewBox="0 0 24 24"
              aria-hidden="true"
              focusable="false"
            >
              <path d="M6 15l6-6 6 6" />
            </svg>
          </span>
          <span className="journey__bar" aria-hidden="true">
            <span className="journey__bar-fill" />
          </span>
        </button>
        {noticeRegion}
        {typeof document !== 'undefined' &&
          createPortal(
            <>
              <Presence
                show={sheetOpen}
                className="journey-sheet__scrim"
                aria-hidden="true"
                onClick={dismissSheet}
              />
              <Presence
                show={sheetOpen}
                as="section"
                ref={sheetRef}
                id={sheetId}
                role="dialog"
                aria-modal="true"
                aria-labelledby={sheetTitleId}
                tabIndex={-1}
                className="journey-sheet"
                onKeyDown={onSheetKeyDown}
              >
                <span className="journey-sheet__grip" aria-hidden="true" />
                <header className="journey-sheet__head">
                  <h2 id={sheetTitleId} className="journey-sheet__title">
                    Launch stages
                  </h2>
                  <button type="button" className="journey-sheet__close" onClick={dismissSheet}>
                    Close
                  </button>
                </header>
                <ol className="journey-sheet__list">
                  {STAGES.map((s) => {
                    const st = status[s.id];
                    return (
                      <li key={s.id}>
                        <NavLink
                          to={s.to}
                          end={s.end}
                          className="journey-sheet__item"
                          data-status={st}
                          aria-current={st === 'current' ? 'step' : undefined}
                          onClick={(e) => {
                            activate(e, s);
                            setSheetOpen(false);
                          }}
                        >
                          <span className="journey-sheet__num" aria-hidden="true">
                            {s.index + 1}
                          </span>
                          <Icon name={sigilFor(s.id)} size={20} className="journey-sheet__sigil" />
                          <span className="journey-sheet__label">{s.label}</span>
                          <span className="journey-sheet__status">
                            <StatusBadge status={st} />
                            {STATUS_LABEL[st]}
                          </span>
                        </NavLink>
                      </li>
                    );
                  })}
                </ol>
              </Presence>
            </>,
            document.body,
          )}
      </nav>
    );
  }

  return (
    <nav aria-label="Launch stages" className={cx('journey', className)} style={style}>
      <div className="journey__path">
        <span className="journey__track" aria-hidden="true">
          <span className="journey__fill" />
        </span>
        <span
          className="journey__marker"
          aria-hidden="true"
          data-hidden={currentIx < 0 || undefined}
        >
          <span className="journey__marker-glow" />
        </span>
        <ol className="journey__list">
          {STAGES.map((s) => {
            const st = status[s.id];
            return (
              <li key={s.id} className="journey__item">
                <NavLink
                  to={s.to}
                  end={s.end}
                  className="journey__node"
                  data-status={st}
                  aria-current={st === 'current' ? 'step' : undefined}
                  onClick={(e) => activate(e, s)}
                >
                  <span className="journey__socket">
                    <Candle lit={st === 'current' || st === 'complete'} />
                    <StatusBadge status={st} />
                  </span>
                  <span className="journey__label">
                    <Icon name={sigilFor(s.id)} size={14} className="journey__sigil" />
                    {s.label}
                  </span>
                  {st !== 'current' && <span className="journey__sr">, {STATUS_LABEL[st]}</span>}
                </NavLink>
              </li>
            );
          })}
        </ol>
      </div>
      {noticeRegion}
    </nav>
  );
}
